import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { ScriptView, ScriptTrainerReference } from '@gen3/contracts'
import { loadSymbolRegistry, readMapScriptFile } from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * Which trainers an NPC's script battles — the question this workspace is built
 * on, asked so that both documents can answer it.
 *
 * The Trainer Workspace's whole promise is "follow their actual trainerbattle
 * reference into identity, portrait, music, AI, inventory, and party". It kept
 * that promise by decoding a ROM address, so on a project it kept none of it:
 * no identity, no party, and no way to know the person was already a trainer.
 * The editors underneath were never the problem — they read a trainer record
 * and both documents have those. Only *this* step was ROM-shaped.
 *
 * A ROM names a trainer with a number inside compiled bytes, so the answer
 * comes from decoding them. A project names one with a constant inside text, so
 * the answer comes from reading the script's own block and resolving the
 * constant through `opponents.h`. Same question, same answer shape, two ways of
 * looking — which is what every other handler in this file already does.
 */

/** The `TRAINER_*` mentions inside one named script block. */
export function readProjectScriptTrainers(
  session: ExpansionDocumentSession,
  mapName: string,
  scriptLabel: string
): ScriptTrainerReference[] {
  const file = readMapScriptFile(session.rootPath, mapName)
  const relative = file.source === 'pory' ? file.poryPath : file.incPath
  if (!relative) return []

  let source: string
  try {
    source = readFileSync(join(session.rootPath, relative), 'utf8')
  } catch {
    return []
  }

  const block = scriptBlock(source, scriptLabel)
  if (block === null) return []

  const registry = loadSymbolRegistry(session.rootPath, { headers: ['opponents.h'] })
  const seen = new Map<string, ScriptTrainerReference>()
  // Only a `trainerbattle*` argument counts. A bare mention is a reference, not
  // a battle — a `checkflag` on a trainer's flag would otherwise read as though
  // this person were that trainer.
  for (const match of block.matchAll(/trainerbattle\w*[\s(]+(TRAINER_[A-Z0-9_]+)/gu)) {
    const constant = match[1] as string
    if (seen.has(constant)) continue
    seen.set(constant, { id: registry.values.get(constant) ?? null, constant })
  }
  return [...seen.values()]
}

/**
 * One script's text, from its label to the start of the next top-level thing.
 *
 * Both spellings, because a project holds either: poryscript writes
 * `script Name {` … `}` and the assembly it compiles to writes `Name::` until
 * the next label. Reading the whole file instead would attribute every trainer
 * on the map to every NPC on it.
 */
function scriptBlock(source: string, label: string): string | null {
  const pory = new RegExp(`(?:^|\\n)\\s*script\\s+${label}\\s*\\{`, 'u').exec(source)
  if (pory) {
    const open = pory.index + pory[0].length
    let depth = 1
    for (let at = open; at < source.length; at += 1) {
      const character = source[at]
      if (character === '{') depth += 1
      else if (character === '}') {
        depth -= 1
        if (depth === 0) return source.slice(open, at)
      }
    }
    return source.slice(open)
  }

  const asm = new RegExp(`(?:^|\\n)${label}::?[ \\t]*\\n`, 'u').exec(source)
  if (!asm) return null
  const open = asm.index + asm[0].length
  const next = /\n[A-Za-z_][A-Za-z0-9_]*::?[ \t]*\n/u.exec(source.slice(open))
  return next ? source.slice(open, open + next.index) : source.slice(open)
}

/** The same answer from a decoded ROM script. */
export function romScriptTrainers(view: ScriptView): ScriptTrainerReference[] {
  if (view.status !== 'ready') return []
  const ids = new Set<number>()
  for (const block of view.blocks) {
    for (const statement of block.statements) {
      for (const value of statement.args) if (value.domain === 'trainer') ids.add(value.value)
    }
  }
  return [...ids].map((id) => ({ id, constant: null }))
}
