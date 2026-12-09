import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DYNAMIC_WEATHER_POOLS_PATH,
  formatDynamicWeatherPools,
  loadSymbolRegistry,
  parseDynamicWeatherPools
} from '@gen3/expansion'
import type { ChangeSetPreview, DynamicWeatherPoolsEdit, MapWeatherView } from '@gen3/contracts'
import type { ExpansionDocumentSession } from './expansion-sessions'
import { projectRootForRom, VANILLA_WEATHER, weatherCatalogue } from './weather-catalogue'

/**
 * A map's weather beyond its header: the selectors, the dynamic system, and
 * its pools — all read from the project behind the document.
 *
 * The header value is only what a map *asks* for. On this hack, a town or
 * route whose header says Sunny rolls a daily weather like any Dynamic one,
 * and each map rolls for itself (the hash includes its group, number and
 * layout), so neither "Sunny means clear" nor "one region, one roll" is true.
 * The renderer explains a map from this view; the pools are written back as
 * source and take effect on the next build.
 */

/** `IsDynamicWeatherEligible` in `src/field_weather_effect.c`, by name. */
const ELIGIBLE_HEADERS = ['WEATHER_NONE', 'WEATHER_SUNNY', 'WEATHER_DYNAMIC']
const ELIGIBLE_MAP_TYPES = [
  'MAP_TYPE_TOWN',
  'MAP_TYPE_CITY',
  'MAP_TYPE_ROUTE',
  'MAP_TYPE_OCEAN_ROUTE'
]
const ROM_HEADERS = ['weather.h', 'map_types.h', 'region_map_sections.h']

type Values = ReadonlyMap<string, number>

function resolveToken(values: Values, token: string): number | null {
  if (/^(0[xX][0-9A-Fa-f]+|[0-9]+)$/.test(token)) return Number(token)
  return values.get(token) ?? null
}

function view(root: string | null, values: Values, writable: boolean): MapWeatherView {
  const catalogue = root === null ? VANILLA_WEATHER : weatherCatalogue(values)
  const selectors = catalogue.header.filter((c) => c.kind === 'selector').map((c) => c.value)
  const effects = catalogue.header
    .filter((c) => c.kind === 'effect')
    .map(({ value, label }) => ({ value, label }))
  const dynamic = values.get('WEATHER_DYNAMIC')
  if (root === null || dynamic === undefined) return { selectors, effects, dynamic: null }

  const named = (names: readonly string[]): number[] =>
    names.flatMap((name) => (values.has(name) ? [values.get(name) as number] : []))
  const base = {
    value: dynamic,
    eligibleHeaderWeathers: named(ELIGIBLE_HEADERS),
    eligibleMapTypes: named(ELIGIBLE_MAP_TYPES)
  }

  let text: string
  try {
    text = readFileSync(join(root, DYNAMIC_WEATHER_POOLS_PATH), 'utf8')
  } catch {
    return {
      selectors,
      effects,
      dynamic: {
        ...base,
        pools: null,
        editable: false,
        note: `This project keeps no ${DYNAMIC_WEATHER_POOLS_PATH}, so its pools are not readable here.`
      }
    }
  }

  const parsed = parseDynamicWeatherPools(text)
  const unresolved: string[] = []
  const resolve = (token: string): number => {
    const value = resolveToken(values, token)
    if (value === null) unresolved.push(token)
    return value ?? -1
  }
  const pools =
    parsed === null
      ? null
      : {
          defaultPool: parsed.pools.defaultPool.map(resolve),
          regionalPools: parsed.pools.regionalPools.map((pool) => ({
            regionMapSectionId: resolve(pool.regionMapSection),
            weathers: pool.weathers.map(resolve)
          }))
        }
  const editable = writable && parsed !== null && parsed.canonical && unresolved.length === 0
  const note = !writable
    ? `Read from ${DYNAMIC_WEATHER_POOLS_PATH} in the project this ROM was built in; open that project to edit them. A ROM older than the source may still hold the previous pools.`
    : parsed === null
      ? `${DYNAMIC_WEATHER_POOLS_PATH} does not declare sDefaultDynamicWeathers.`
      : unresolved.length > 0
        ? `${unresolved.join(', ')} ${unresolved.length === 1 ? 'is' : 'are'} not defined by this project's headers; edit ${DYNAMIC_WEATHER_POOLS_PATH} by hand.`
        : !parsed.canonical
          ? `${DYNAMIC_WEATHER_POOLS_PATH} has been edited into a shape the Studio did not write, so it is shown but not rewritten.`
          : `Saved to ${DYNAMIC_WEATHER_POOLS_PATH}; a build puts the change in the game.`
  return { selectors, effects, dynamic: { ...base, pools, editable, note } }
}

export function readProjectMapWeather(session: ExpansionDocumentSession): MapWeatherView {
  return view(session.rootPath, session.symbols.values, true)
}

export function readRomMapWeather(romPath: string): MapWeatherView {
  const root = projectRootForRom(romPath)
  if (root === null) return view(null, new Map(), false)
  return view(root, loadSymbolRegistry(root, { headers: ROM_HEADERS }).values, false)
}

/** First constant with `prefix` holding `value`, or the number itself. */
function token(values: Values, prefix: string, value: number): string {
  for (const [name, held] of values) {
    if (held === value && name.startsWith(prefix) && name !== `${prefix}COUNT`) return name
  }
  return String(value)
}

export function previewDynamicWeatherPoolsEdit(
  session: ExpansionDocumentSession,
  request: DynamicWeatherPoolsEdit
): ChangeSetPreview {
  const current = readProjectMapWeather(session)
  if (!current.dynamic?.editable) {
    throw new Error(current.dynamic?.note ?? 'This project has no dynamic weather.')
  }
  // A pool hands its pick to the field unresolved, so a selector in one would
  // be drawn by an effect that does not exist.
  const effects = new Set(current.effects.map((effect) => effect.value))
  const lists = [request.defaultPool, ...request.regionalPools.map((pool) => pool.weathers)]
  const stray = lists.flat().find((value) => !effects.has(value))
  if (stray !== undefined) throw new Error(`Weather ${stray} is not one the field draws by itself`)
  const sections = request.regionalPools.map((pool) => pool.regionMapSectionId)
  if (new Set(sections).size !== sections.length) {
    throw new Error('A region section can only have one pool')
  }

  const values = session.symbols.values
  const path = join(session.rootPath, DYNAMIC_WEATHER_POOLS_PATH)
  const before = readFileSync(path, 'utf8')
  const after = formatDynamicWeatherPools({
    defaultPool: request.defaultPool.map((value) => token(values, 'WEATHER_', value)),
    regionalPools: request.regionalPools.map((pool) => ({
      regionMapSection: token(values, 'MAPSEC_', pool.regionMapSectionId),
      weathers: pool.weathers.map((value) => token(values, 'WEATHER_', value))
    }))
  })
  // The same plan shape as Engine Config's, so the session's generic text
  // writer applies it and Apply/undo/redo behave like every other edit.
  const plan = {
    path,
    before,
    after,
    reason: 'Edit dynamic weather pools',
    unchanged: after === before,
    wasCanonical: true
  }
  const id = randomUUID()
  session.stage(id, plan)
  return {
    id,
    title: plan.reason,
    changedByteCount: Math.abs(after.length - before.length),
    canApply: !plan.unchanged,
    blockedReason: plan.unchanged ? 'The pools already read that way' : null,
    patches: [],
    files: [
      {
        path: DYNAMIC_WEATHER_POOLS_PATH,
        summary: plan.reason,
        byteDelta: after.length - before.length
      }
    ]
  }
}
