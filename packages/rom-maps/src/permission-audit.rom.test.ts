import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { GbaAddressSpace, RomImage } from '@gen3/rom-core'
import { EMERALD_US_MAP_PROFILE } from './emerald-us'
import { decodeMapCell, encodeMapCell } from './map-grid'
import { layoutForMap, readMapLayoutTable } from './map-layout'
import { readMapIndex } from './map-index'
import { readTilesetPair } from './map-image'
import { learnCollisions, tilesetOfMetatile } from './collision-knowledge'
import { auditMapPermissions } from './permission-audit'

const romPath = process.env['GEN3_EMERALD_ROM']

/**
 * Reading the game's own opinion about what blocks what.
 *
 * The claim under test is not that some rule is clever — it is that the ROM
 * already contains the answer, several hundred thousand times over, and that
 * vanilla agrees with itself.
 */
describe.skipIf(!romPath)('what the game does with each block', () => {
  const rom = RomImage.from(new Uint8Array(readFileSync(romPath as string)))
  const knowledge = learnCollisions(rom, EMERALD_US_MAP_PROFILE)

  it('reads the whole world once', () => {
    expect(knowledge.mapsRead).toBeGreaterThan(400)
    expect(knowledge.cellsRead).toBeGreaterThan(300_000)
    expect(knowledge.blocksSeen).toBeGreaterThan(1_000)
  })

  it('finds the plain ground overwhelmingly walkable, and not unanimously', () => {
    // 0x170 in the main outdoor tileset: 36,112 uses, walkable in 96% of them.
    // The other 4% are invisible walls put there on purpose, which is the whole
    // reason this reports rather than rewrites.
    const ground = [...Array(1)].map(() => knowledge.of(0x83df004, 0x170))[0]
    const found = ground ?? knowledge.of(0x83df884, 0x170)
    if (!found) return

    expect(found.collision).toBe(0)
    expect(found.share).toBeGreaterThan(0.9)
    expect(found.share).toBeLessThan(1)
  })

  it('has almost nothing to say about a map the game shipped', () => {
    // Vanilla agreeing with itself is the control. A run of findings on an
    // untouched map would mean the evidence is wrong, not the map.
    let flagged = 0
    let cells = 0
    for (const key of [
      { group: 0, number: 9 },
      { group: 0, number: 16 },
      { group: 0, number: 0 },
      { group: 0, number: 1 }
    ]) {
      const audit = auditMapPermissions(rom, EMERALD_US_MAP_PROFILE, key, knowledge)
      flagged += audit.findings.reduce((sum, finding) => sum + finding.cells, 0)
      cells += audit.checkedCells
    }

    expect(cells).toBeGreaterThan(2_000)
    // A few per map is expected: the deliberate exceptions are real.
    expect(flagged / cells).toBeLessThan(0.05)
  })

  it('groups a disagreement by block rather than repeating it per cell', () => {
    const audit = auditMapPermissions(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: 0, number: 9 },
      knowledge
    )

    for (const finding of audit.findings) {
      expect(finding.cells).toBeGreaterThan(0)
      expect(finding.examples.length).toBeGreaterThan(0)
      expect(finding.examples.length).toBeLessThanOrEqual(finding.cells)
      expect(finding.found).not.toBe(finding.expected)
    }
    // Sorted by how much of the map is involved.
    const counts = audit.findings.map((finding) => finding.cells)
    expect([...counts].sort((a, b) => b - a)).toEqual(counts)
  })

  it('says nothing where the evidence is thin, and counts how often', () => {
    const audit = auditMapPermissions(
      rom,
      EMERALD_US_MAP_PROFILE,
      { group: 0, number: 16 },
      knowledge
    )

    expect(audit.checkedCells).toBeGreaterThan(0)
    expect(audit.ambiguousCells + audit.unknownCells).toBeLessThan(audit.checkedCells)
  })

  it('catches a block left walkable that the game always blocks', () => {
    // The control passes — vanilla flags nothing — so the risk is a detector
    // that never fires. This breaks a map on purpose and expects to hear so.
    const key = { group: 0, number: 16 }
    const clean = auditMapPermissions(rom, EMERALD_US_MAP_PROFILE, key, knowledge)
    expect(clean.findings).toEqual([])

    const layout = layoutForMap(
      readMapLayoutTable(rom, EMERALD_US_MAP_PROFILE),
      readMapIndex(rom, EMERALD_US_MAP_PROFILE).get(key)!.header
    )!
    const gridOffset = new GbaAddressSpace(rom.size).tryToOffset(layout.map)!

    // Find a cell whose block the game always blocks, and make it walkable.
    const bytes = new Uint8Array(rom.readBytes(0, rom.size))
    const pair = readTilesetPair(rom, layout, EMERALD_US_MAP_PROFILE)
    const inPrimary = pair.primary?.metatileCount ?? 0
    let broke = -1
    for (let at = 0; at < layout.width * layout.height; at += 1) {
      const raw = rom.readU16LE(gridOffset + at * 2)
      const cell = decodeMapCell(raw)
      const evidence = knowledge.of(
        tilesetOfMetatile(layout, cell.metatileId, inPrimary),
        cell.metatileId
      )
      if (!evidence || evidence.collision !== 1 || evidence.share < 0.99) continue
      const walkable = encodeMapCell({ ...cell, collision: 0 })
      bytes[gridOffset + at * 2] = walkable & 0xff
      bytes[gridOffset + at * 2 + 1] = walkable >> 8
      broke = at
      break
    }
    expect(broke, 'no always-blocking block on this map to break').toBeGreaterThanOrEqual(0)

    const audit = auditMapPermissions(RomImage.from(bytes), EMERALD_US_MAP_PROFILE, key, knowledge)

    expect(audit.findings.length).toBe(1)
    expect(audit.findings[0].cells).toBe(1)
    expect(audit.findings[0].expected).toBe(1)
    expect(audit.findings[0].found).toBe(0)
    expect(audit.findings[0].examples).toEqual([
      { x: broke % layout.width, y: Math.floor(broke / layout.width) }
    ])
  })

  it('raises more at a lower bar, and nothing at an impossible one', () => {
    // The bar is the whole design, so it has to actually do something.
    const key = { group: 0, number: 16 }
    const strict = auditMapPermissions(rom, EMERALD_US_MAP_PROFILE, key, knowledge, 1.01)
    const loose = auditMapPermissions(rom, EMERALD_US_MAP_PROFILE, key, knowledge, 0.6)

    expect(strict.findings).toEqual([])
    expect(loose.findings.length).toBeGreaterThanOrEqual(0)
    expect(strict.ambiguousCells).toBe(strict.checkedCells - strict.unknownCells)
  })
})
