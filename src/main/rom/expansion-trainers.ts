import {
  PARTY_FILES,
  readPartyFile,
  TRAINERPROC_DEFAULT_IV,
  TRAINERPROC_DEFAULT_LEVEL,
  type PartyDocument,
  type PartyFileKey,
  type PartyPokemon,
  type PartyTrainer
} from '@gen3/expansion'
import type { ExpansionDocumentSession } from './expansion-sessions'

/**
 * A project's trainers, as the panel reads them.
 *
 * `party-reader.ts` already models the format completely, including the lines
 * it only half understands; this is the narrower shape a read-only panel needs,
 * flattened so one IPC call answers "what trainers are there" and "what is in
 * this one's party" together. The whole read is 25ms and the payload a couple
 * of megabytes, which is cheaper than a second channel and a selection
 * round-trip for every trainer somebody clicks.
 *
 * **Every trainer is keyed by its file as well as its id.** `TRAINER_NONE` is
 * declared in both `trainers.party` and `trainers_frlg.party`, so an index on
 * the id alone silently answers Hoenn's zero entry with FireRed's. `key` is
 * `<file>:<id>` and is the only identifier anything downstream should use.
 *
 * **Three sentinels are carried through rather than corrected.** A trainer with
 * no Pokémon is the table's zero entry and not a failed read; `IVs: 0` across
 * the board is what retail gave its trainers, and 1,545 of this project's 3,451
 * Pokémon have it; a Pokémon that lists no moves is not missing them, it is
 * asking the engine for its level-up set, which is true of 2,592 of them. All
 * three are the normal case for large parts of these files, so a reader that
 * reported any of them as a problem would be reporting most of the game.
 */

/** Which of the four files a trainer came from, and what that file is for. */
export type ProjectTrainerFileKind = 'trainers' | 'partners' | 'debug'

export interface ProjectTrainerPokemon {
  readonly species: string
  readonly nickname: string | null
  readonly gender: string | null
  /** Null when the line does not say, which means the file's default level. */
  readonly level: number | null
  readonly heldItem: string | null
  readonly ability: string | null
  readonly nature: string | null
  readonly ball: string | null
  readonly teraType: string | null
  readonly shiny: boolean | null
  /** Empty when the Pokémon is to be given its level-up moveset instead. */
  readonly moves: readonly string[]
  /** As written, because the order of the stats is the author's and not ours. */
  readonly ivs: string | null
  readonly evs: string | null
  /** Party-pool tags, for the trainers that draw a party rather than fix one. */
  readonly tags: readonly string[]
}

export interface ProjectTrainerSummary {
  /** `<file>:<id>`, because an id alone is not unique across the four files. */
  readonly key: string
  readonly id: string
  readonly file: PartyFileKey
  readonly line: number
  /** Empty string and null are different answers; see `PartyTrainer.name`. */
  readonly name: string | null
  readonly trainerClass: string | null
  readonly pic: string | null
  readonly gender: string | null
  readonly music: string | null
  readonly mugshot: string | null
  readonly battleType: string | null
  readonly doubleBattle: boolean | null
  /** The trainer's own bag — Full Restores and the like, not held items. */
  readonly items: readonly string[]
  readonly aiFlags: readonly string[]
  /** How many Pokémon the file lists. Zero is a real and deliberate answer. */
  readonly partySize: number
  /** `Party Size:`, which is how many a pool trainer draws, not how many exist. */
  readonly declaredPartySize: number | null
  readonly copyPool: string | null
  readonly poolRules: string | null
  /** True for the `*_NONE` entries every one of these tables opens with. */
  readonly isZeroEntry: boolean
  readonly party: readonly ProjectTrainerPokemon[]
}

export interface ProjectTrainerFileSummary {
  readonly key: PartyFileKey
  readonly label: string
  /** Relative to the project root, which is what a person recognises. */
  readonly path: string
  readonly kind: ProjectTrainerFileKind
  readonly trainerCount: number
  readonly pokemonCount: number
  /**
   * What a Pokémon in this file gets when it does not say, after its pragmas.
   *
   * `#pragma trainerproc level 5` makes every level-less Pokémon in the file a
   * level five, so a panel that showed `trainerproc`'s own 100 would be wrong
   * about the whole file rather than about one line of it.
   */
  readonly defaultLevel: number
  readonly defaultIv: number
  /** How many Pokémon here take their level-up moveset rather than list moves. */
  readonly pokemonWithoutMoves: number
  /** Set when the file could not be read at all; the counts are then zero. */
  readonly problem: string | null
}

/** Something true about a file that reads like a fault and is not one. */
export interface ProjectTrainerNote {
  readonly scope: string
  readonly detail: string
}

export interface ProjectTrainersView {
  readonly files: readonly ProjectTrainerFileSummary[]
  readonly trainers: readonly ProjectTrainerSummary[]
  readonly notes: readonly ProjectTrainerNote[]
  /** Things a person would want to fix, kept apart from the notes above. */
  readonly issues: readonly ProjectTrainerNote[]
}

const FILE_LABELS: Record<PartyFileKey, string> = {
  trainers: 'Trainers',
  trainersFrlg: 'FireRed & LeafGreen',
  battlePartners: 'Battle Partners',
  debugTrainers: 'Debug'
}

const FILE_KINDS: Record<PartyFileKey, ProjectTrainerFileKind> = {
  trainers: 'trainers',
  trainersFrlg: 'trainers',
  battlePartners: 'partners',
  debugTrainers: 'debug'
}

/**
 * Partners first, then Hoenn, FireRed and the debug menu.
 *
 * Not the order the files are declared in. `battle_partners.party` holds two
 * entries against the other files' 1,479, so in declaration order it is a pair
 * of rows nobody scrolls to, and it is the file behind every partner battle in
 * the game.
 */
const FILE_ORDER: readonly PartyFileKey[] = [
  'battlePartners',
  'trainers',
  'trainersFrlg',
  'debugTrainers'
]

/** How many malformed lines of one kind are named before they are counted. */
const ISSUE_SAMPLE = 5

export function readProjectTrainers(session: ExpansionDocumentSession): ProjectTrainersView {
  const documents = new Map<PartyFileKey, PartyDocument>()
  const failures = new Map<PartyFileKey, string>()

  for (const key of FILE_ORDER) {
    try {
      documents.set(key, readPartyFile(session.rootPath, PARTY_FILES[key]))
    } catch (cause: unknown) {
      // A missing file is a version difference, not a broken project — party
      // pools and the debug parties arrived at different releases. The other
      // three files are still worth showing.
      failures.set(key, cause instanceof Error ? cause.message : 'could not be read')
    }
  }

  return buildProjectTrainersView(documents, failures)
}

/**
 * The payload, from documents that are already parsed.
 *
 * Split out because everything below this line is a judgement about how to
 * present the format, and those judgements are worth testing against a document
 * built by hand — the real project has no unreadable line, no unknown key and
 * no unresolved `Copy Pool`, so tests over it alone would grade none of them.
 */
export function buildProjectTrainersView(
  documents: ReadonlyMap<PartyFileKey, PartyDocument>,
  failures: ReadonlyMap<PartyFileKey, string> = new Map()
): ProjectTrainersView {
  const files: ProjectTrainerFileSummary[] = []
  const trainers: ProjectTrainerSummary[] = []
  const notes: ProjectTrainerNote[] = []
  const issues: ProjectTrainerNote[] = []

  for (const key of FILE_ORDER) {
    const path = PARTY_FILES[key]
    const document = documents.get(key)

    if (!document) {
      const problem = failures.get(key) ?? 'was not read'
      files.push({
        key,
        label: FILE_LABELS[key],
        path,
        kind: FILE_KINDS[key],
        trainerCount: 0,
        pokemonCount: 0,
        defaultLevel: TRAINERPROC_DEFAULT_LEVEL,
        defaultIv: TRAINERPROC_DEFAULT_IV,
        pokemonWithoutMoves: 0,
        problem
      })
      continue
    }

    const pragmaLevel = pragmaNumber(document, 'level')
    const pragmaIv = pragmaNumber(document, 'ivs')
    let pokemonCount = 0
    let pokemonWithoutMoves = 0

    for (const trainer of document.trainers) {
      trainers.push(summarize(trainer, key))
      pokemonCount += trainer.party.length
      for (const pokemon of trainer.party) {
        if (pokemon.moves.length === 0) pokemonWithoutMoves += 1
      }

      if (trainer.copyPool !== null && !document.trainers.some((o) => o.id === trainer.copyPool)) {
        // `Copy Pool` is resolved by trainerproc within the file it appears in,
        // so a name that is real in another file is still a build failure here.
        issues.push({
          scope: `${path}:${trainer.line}`,
          detail: `${trainer.id} copies the pool of ${trainer.copyPool}, which this file does not declare`
        })
      }

      if (trainer.partySize !== null && trainer.partySize > trainer.party.length) {
        issues.push({
          scope: `${path}:${trainer.line}`,
          detail: `${trainer.id} draws a party of ${trainer.partySize} from ${trainer.party.length} Pokémon`
        })
      }
    }

    for (const issue of sample(
      document.unrecognised.map((line) => ({
        scope: `${path}:${line.number}`,
        detail: `this line has a shape the reader does not understand: ${line.text.trim()}`
      })),
      path,
      'unreadable lines'
    )) {
      issues.push(issue)
    }

    for (const issue of sample(
      document.unknownKeys.map((unknown) => ({
        scope: `${path}:${unknown.line}`,
        detail: `${unknown.key} is not a ${unknown.scope} attribute trainerproc knows, so the build will stop here`
      })),
      path,
      'unknown attributes'
    )) {
      issues.push(issue)
    }

    files.push({
      key,
      label: FILE_LABELS[key],
      path,
      kind: FILE_KINDS[key],
      trainerCount: document.trainers.length,
      pokemonCount,
      defaultLevel: pragmaLevel ?? TRAINERPROC_DEFAULT_LEVEL,
      defaultIv: pragmaIv ?? TRAINERPROC_DEFAULT_IV,
      pokemonWithoutMoves,
      problem: null
    })
  }

  // Shared ids are the format working as intended — each file's table opens
  // with its own zero entry — and they are also the thing that makes an index
  // keyed on the id alone wrong. Saying so beats leaving it to be rediscovered.
  const byId = new Map<string, PartyFileKey[]>()
  for (const trainer of trainers) {
    byId.set(trainer.id, [...(byId.get(trainer.id) ?? []), trainer.file])
  }
  for (const [id, shared] of byId) {
    if (shared.length < 2) continue
    notes.push({
      scope: id,
      detail: `declared in ${shared.map((key) => PARTY_FILES[key]).join(' and ')}; each file has its own`
    })
  }

  return { files, trainers, notes, issues }
}

function summarize(trainer: PartyTrainer, file: PartyFileKey): ProjectTrainerSummary {
  return {
    key: `${file}:${trainer.id}`,
    id: trainer.id,
    file,
    line: trainer.line,
    name: trainer.name,
    trainerClass: trainer.trainerClass,
    pic: trainer.pic,
    gender: trainer.gender,
    music: trainer.music,
    mugshot: trainer.mugshot,
    battleType: trainer.battleType,
    doubleBattle: trainer.doubleBattle,
    items: trainer.items,
    aiFlags: trainer.aiFlags,
    partySize: trainer.party.length,
    declaredPartySize: trainer.partySize,
    copyPool: trainer.copyPool,
    poolRules: trainer.poolRules,
    isZeroEntry: /_NONE$/.test(trainer.id),
    party: trainer.party.map(summarizePokemon)
  }
}

function summarizePokemon(pokemon: PartyPokemon): ProjectTrainerPokemon {
  return {
    species: pokemon.species,
    nickname: pokemon.nickname,
    gender: pokemon.gender,
    level: pokemon.level,
    heldItem: pokemon.heldItem,
    ability: pokemon.ability,
    nature: pokemon.nature,
    ball: pokemon.ball,
    teraType: pokemon.teraType,
    shiny: pokemon.shiny,
    moves: pokemon.moves,
    ivs: pokemon.ivs?.text ?? null,
    evs: pokemon.evs?.text ?? null,
    tags: pokemon.tags
  }
}

function pragmaNumber(document: PartyDocument, name: string): number | null {
  const pragma = document.pragmas.find((entry) => entry.name === name)
  if (!pragma) return null
  const value = Number.parseInt(pragma.value, 10)
  return Number.isNaN(value) ? null : value
}

/**
 * The first few, then a count.
 *
 * A file that has gone wrong at line one has usually gone wrong at every line
 * after it, and a thousand issues that all say the same thing crowd out the one
 * that does not — as well as putting a megabyte of them through the bridge.
 */
function sample(
  found: readonly ProjectTrainerNote[],
  path: string,
  what: string
): readonly ProjectTrainerNote[] {
  if (found.length <= ISSUE_SAMPLE) return found
  return [
    ...found.slice(0, ISSUE_SAMPLE),
    { scope: path, detail: `and ${found.length - ISSUE_SAMPLE} more ${what}` }
  ]
}
