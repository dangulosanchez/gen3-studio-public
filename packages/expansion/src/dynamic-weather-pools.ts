/**
 * The dynamic weather pools: which weathers `WEATHER_DYNAMIC` may roll, by
 * default and per region section.
 *
 * They live in `src/data/dynamic_weather_pools.h`, a file this writer owns the
 * shape of: the C arrays `GetDynamicWeatherPool` reads, and nothing else. A
 * file that has been hand-edited into some other shape is still read for
 * display, but `canonical` comes back false and nothing rewrites it — this
 * regenerates the whole file, and regenerating a shape it did not write would
 * throw away whatever the person added.
 *
 * Entries are kept as source tokens (`WEATHER_WIND`, `MAPSEC_ROUTE_101`, or a
 * bare number): resolving them is the caller's business, through the project's
 * own registry.
 */

export const DYNAMIC_WEATHER_POOLS_PATH = 'src/data/dynamic_weather_pools.h'

export interface DynamicWeatherPools {
  readonly defaultPool: readonly string[]
  readonly regionalPools: readonly {
    readonly regionMapSection: string
    readonly weathers: readonly string[]
  }[]
}

export interface ParsedDynamicWeatherPools {
  readonly pools: DynamicWeatherPools
  /** True when this writer would produce the file byte for byte. */
  readonly canonical: boolean
}

const PREAMBLE = `// Dynamic weather pools. Written by Gen III Studio (Maps > Weather); hand
// edits are fine, but the Studio only rewrites this file while it keeps
// exactly this shape.
//
// A town, city, route or ocean-route map whose header weather is
// WEATHER_NONE, WEATHER_SUNNY or WEATHER_DYNAMIC rolls one of these each day,
// unless VAR_WEATHER_OVERRIDE holds a weather or FLAG_DYNAMIC_WEATHER_OFF is
// set (WEATHER_DYNAMIC headers roll even then). The roll hashes the daily seed
// with the map's group, number, layout and region section, so maps in one
// region section usually differ on the same day. A region section's own pool
// replaces the default for every map in it. Pools hold concrete weathers only.
`

const TOKEN = /^(?:[A-Z_][A-Z0-9_]*|0[xX][0-9A-Fa-f]+|[0-9]+)$/

function tokens(body: string): string[] {
  return body
    .split(',')
    .map((token) => token.trim())
    .filter((token) => token.length > 0)
}

function arrayName(regionMapSection: string): string {
  return `sDynamicWeathers_${regionMapSection.replace(/\W/g, '_')}`
}

function block(name: string, weathers: readonly string[]): string {
  return `static const u8 ${name}[] =\n{\n${weathers.map((w) => `    ${w},\n`).join('')}};\n`
}

export function formatDynamicWeatherPools(pools: DynamicWeatherPools): string {
  const regional = pools.regionalPools
    .map((pool) => `\n${block(arrayName(pool.regionMapSection), pool.weathers)}`)
    .join('')
  const table = pools.regionalPools
    .map(
      (pool) =>
        `    { ${pool.regionMapSection}, DYNAMIC_WEATHER_POOL(${arrayName(pool.regionMapSection)}) },\n`
    )
    .join('')
  return (
    `${PREAMBLE}\n${block('sDefaultDynamicWeathers', pools.defaultPool)}${regional}\n` +
    `static const struct DynamicWeatherPool sDynamicWeatherPools[] =\n{\n${table}};\n`
  )
}

/** Null when the file does not declare the default pool at all. */
export function parseDynamicWeatherPools(text: string): ParsedDynamicWeatherPools | null {
  const defaults = /static const u8 sDefaultDynamicWeathers\[\]\s*=\s*\{([^}]*)\};/.exec(text)
  if (!defaults) return null

  const arrays = new Map<string, string[]>()
  for (const match of text.matchAll(/static const u8 (\w+)\[\]\s*=\s*\{([^}]*)\};/g)) {
    arrays.set(match[1], tokens(match[2]))
  }
  const table = /sDynamicWeatherPools\[\]\s*=\s*\{([\s\S]*?)\n\};/.exec(text)
  const regionalPools = [
    ...(table?.[1] ?? '').matchAll(/\{\s*(\w+)\s*,\s*DYNAMIC_WEATHER_POOL\((\w+)\)\s*\}/g)
  ].map((entry) => ({ regionMapSection: entry[1], weathers: arrays.get(entry[2]) ?? [] }))

  const pools = { defaultPool: tokens(defaults[1]), regionalPools }
  const wellFormed = [pools.defaultPool, ...regionalPools.map((pool) => pool.weathers)].every(
    (list) => list.every((token) => TOKEN.test(token))
  )
  return { pools, canonical: wellFormed && formatDynamicWeatherPools(pools) === text }
}
