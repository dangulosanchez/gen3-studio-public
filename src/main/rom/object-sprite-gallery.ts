import {
  FACINGS,
  readObjectEventSprite,
  type Facing,
  type MapProfileDefinition
} from '@gen3/rom-maps'
import type { ObjectSpritePayload } from '@gen3/contracts'
import { speciesGraphicsName, type ObjectSpriteFrame } from '@gen3/expansion'
import type { RomImage } from '@gen3/rom-core'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { emeraldOverworldLabel } from './overworld-labels'

/**
 * Sprites for choosing who stands somewhere, from either kind of document.
 *
 * Two questions: "what does every graphics id look like" (the browser beside
 * the Graphics field) and "what does this one look like from all four sides"
 * (the canvas, once a draft picks somebody not already on the map). The second
 * used to be ROM-only — on a project the handler refused the session, so a
 * person given a new sprite stood on the map as an unknown-sprite marker until
 * the edit was applied and the map re-read. Both now dispatch here.
 */

/** Ids past this are dynamic slots on a ROM (`VAR_OBJ_GFX_ID_0..F`). */
const ROM_GRAPHICS_IDS = 256

export function romSpriteGallery(
  rom: RomImage,
  profile: MapProfileDefinition
): ObjectSpritePayload[] {
  const count = profile.roots.objectEventGraphics.entryCount || ROM_GRAPHICS_IDS
  const sprites: ObjectSpritePayload[] = []
  for (let id = 0; id < count; id++) {
    const sprite = readObjectEventSprite(rom, profile, id, 'south')
    if (!sprite) continue
    const label = emeraldOverworldLabel(id)
    sprites.push({
      // Past vanilla's table the label is only "Graphics N"; leave it unnamed.
      ...(label.startsWith('Graphics ') ? {} : { label }),
      graphicsId: id,
      facing: sprite.facing ?? 'south',
      width: sprite.width,
      height: sprite.height,
      tilesBase64: base64(sprite.tiles),
      paletteBase64: base64(sprite.palette),
      hFlip: sprite.hFlip
    })
  }
  return sprites
}

export function projectSpriteGallery(session: ExpansionDocumentSession): ObjectSpritePayload[] {
  const reader = session.sprites
  // The first constant declared for each id, the way every picker names one.
  const names = new Map<number, string>()
  for (const [name, value] of session.symbols.values) {
    if (name.startsWith('OBJ_EVENT_GFX_') && !names.has(value)) names.set(value, name)
  }
  const sprites: ObjectSpritePayload[] = []
  // Declared ids can repeat when two names share a value; one picture each.
  for (const id of new Set(reader.declaredIds())) {
    if (reader.isRuntimeId(id)) continue
    const frame = reader.frame(id, 'south')
    const label = names.get(id)
    if (frame) sprites.push({ ...payload(frame), ...(label ? { label } : {}) })
  }
  // Every Pokémon with an overworld sprite can stand on a map too, worn as
  // OBJ_EVENT_GFX_SPECIES(NAME); this hack's followers make that all of them.
  for (const id of reader.speciesIds()) {
    const frame = reader.frame(id, 'south')
    const label = speciesGraphicsName(session.symbols, id)
    if (frame && label) sprites.push({ ...payload(frame), label })
  }
  return sprites
}

export function projectFacingSprites(
  session: ExpansionDocumentSession,
  graphicsId: number
): ObjectSpritePayload[] {
  if (session.sprites.isRuntimeId(graphicsId)) return []
  return FACINGS.flatMap((facing: Facing) => {
    const frame = session.sprites.frame(graphicsId, facing)
    return frame ? [payload(frame)] : []
  })
}

function payload(frame: ObjectSpriteFrame): ObjectSpritePayload {
  return {
    graphicsId: frame.graphicsId,
    facing: frame.facing,
    width: frame.width,
    height: frame.height,
    tilesBase64: base64(frame.tiles),
    paletteBase64: base64(frame.palette),
    hFlip: frame.hFlip
  }
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64')
}
