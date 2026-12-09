import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * What Gen3 Studio is pointed at.
 *
 * Two kinds, named for the two things that exist. There is deliberately no
 * `DecompProject` supertype and no engine discriminator: supporting vanilla
 * pokeemerald or pokefirered is not a goal, and inventing the abstraction now
 * would have every reader coding around variation we do not have. If a third
 * kind ever earns its place it can be added here, and the compiler will list
 * every site that has to care.
 *
 * The binary arm is not a peer. It reads the historical game, extracts content
 * and inspects any Emerald image — a legacy reader, kept indefinitely, but not
 * a thing new design stays symmetrical with.
 */
export type Gen3Project =
  | { readonly kind: 'binary'; readonly romPath: string }
  | { readonly kind: 'expansion'; readonly rootPath: string; readonly version: ExpansionVersion }

export interface ExpansionVersion {
  readonly major: number
  readonly minor: number
  readonly patch: number
  /** False when the checkout carries unreleased changes past its last tag. */
  readonly taggedRelease: boolean
}

export class ProjectOpenError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'ProjectOpenError'
  }
}

/**
 * Files whose presence together mean "this is pokeemerald-expansion".
 *
 * `expansion.h` alone would be enough to identify the engine, but a directory
 * holding only that is not a project we can read. Each of these is load-bearing
 * for some reader, so checking them at open time turns a confusing failure
 * deep inside a map read into one clear message at the point of choosing.
 */
const REQUIRED_PATHS = [
  'include/constants/expansion.h',
  'data/maps/map_groups.json',
  'data/layouts/layouts.json',
  'data/tilesets',
  'src/data/wild_encounters.json',
  'Makefile'
] as const

export function isExpansionProject(rootPath: string): boolean {
  return REQUIRED_PATHS.every((relative) => existsSync(join(rootPath, relative)))
}

export function openExpansionProject(rootPath: string): Gen3Project {
  const missing = REQUIRED_PATHS.filter((relative) => !existsSync(join(rootPath, relative)))
  if (missing.length > 0) {
    throw new ProjectOpenError(
      `${rootPath} is not a pokeemerald-expansion project; missing ${missing.join(', ')}`
    )
  }

  return { kind: 'expansion', rootPath, version: readExpansionVersion(rootPath) }
}

/**
 * The engine version, read from the header the expansion maintains for it.
 *
 * Worth having early because the format profile is true of a version, not of
 * "expansion" — see `format-profile.ts`. A reader that meets an unexpected
 * schema can say which version it was built against and which it found, rather
 * than failing with a parse error that blames the file.
 */
export function readExpansionVersion(rootPath: string): ExpansionVersion {
  const header = join(rootPath, 'include/constants/expansion.h')
  let source: string
  try {
    source = readFileSync(header, 'utf8')
  } catch {
    throw new ProjectOpenError(`Could not read ${header}`)
  }

  const number = (name: string): number => {
    const match = source.match(new RegExp(`#define\\s+EXPANSION_VERSION_${name}\\s+(\\d+)`))
    if (!match) throw new ProjectOpenError(`${header} has no EXPANSION_VERSION_${name}`)
    return Number.parseInt(match[1], 10)
  }

  return {
    major: number('MAJOR'),
    minor: number('MINOR'),
    patch: number('PATCH'),
    taggedRelease: /#define\s+EXPANSION_TAGGED_RELEASE\s+TRUE/.test(source)
  }
}

export function formatExpansionVersion(version: ExpansionVersion): string {
  const base = `${version.major}.${version.minor}.${version.patch}`
  return version.taggedRelease ? base : `${base}+`
}
