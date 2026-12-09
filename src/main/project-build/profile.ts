import { access, lstat, readdir, readFile, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { delimiter, join, resolve } from 'node:path'
import { sha256, type SourcePolicy } from './source-state'

export interface BuildProfile {
  id: string
  make: string
  environment: Record<string, string>
  output: string
  sourcePolicy: SourcePolicy
  toolchainFiles: string[]
  discoverOutputs?: boolean
  auditedBuildFiles?: { path: string; sha256: string }[]
}

const environmentKeys = [
  'PATH',
  'HOME',
  'TMPDIR',
  'DEVKITARM',
  'DEVKITPRO',
  'PKG_CONFIG_PATH'
] as const

/** Never inherit MAKEFLAGS, MAKEFILES, compiler overrides, CI flags or credentials. */
export function buildEnvironment(
  configured: Record<string, string | undefined>
): Record<string, string> {
  const result: Record<string, string> = {
    TEST: '0',
    MODERN: '1',
    LC_ALL: 'C',
    GIT_OPTIONAL_LOCKS: '0'
  }
  for (const key of environmentKeys) if (configured[key]) result[key] = configured[key]!
  if (!result.PATH || !result.HOME) throw new Error('Configure build PATH and HOME explicitly')
  return result
}

export async function resolveExecutable(name: string, path: string): Promise<string> {
  const candidates = name.includes('/')
    ? [resolve(name)]
    : path
        .split(delimiter)
        .filter(Boolean)
        .map((dir) => join(dir, name))
  for (const candidate of candidates) {
    try {
      await access(candidate, constants.X_OK)
      const canonical = await realpath(candidate)
      if ((await lstat(canonical)).isFile()) return canonical
    } catch {
      /* next configured location */
    }
  }
  throw new Error(`Executable unavailable: ${name}`)
}

/** The measured Emerald profile. Explicit destinations, never a global *.bin ignore. */
export async function emeraldProfile(
  root: string,
  environment: Record<string, string | undefined>
): Promise<BuildProfile> {
  const env = buildEnvironment(environment)
  // These are per-request evidence, not a whitelist of one historical checkout.
  // The owned make probe resolves this project's actual output before compilation.
  const auditedBuildFiles = await Promise.all(
    [
      'Makefile',
      'make_tools.mk',
      'config.mk',
      'graphics_file_rules.mk',
      'map_data_rules.mk',
      'spritesheet_rules.mk',
      'json_data_rules.mk',
      'audio_rules.mk',
      'trainer_rules.mk'
    ].map(async (name) => {
      const path = join(root, name)
      return { path, sha256: sha256(await readFile(path)) }
    })
  )
  const generated = new Set([
    'pokeemerald.gba',
    'pokeemerald.elf',
    'pokeemerald.map',
    'src/data/map_group_count.h',
    'include/constants/heal_locations.h',
    'include/constants/script_commands.h',
    'src/data/battle_partners.h',
    'src/data/pokemon/teachable_learnsets.h',
    'src/data/trainers.h',
    'src/data/trainers_frlg.h',
    'src/data/debug_trainers.h',
    'src/data/tutor_moves.h',
    'src/data/wild_encounters.h',
    'test/battle/trainer_control.h',
    'test/battle/partner_control.h',
    'data/layouts/layouts.inc',
    'data/layouts/layouts_table.inc',
    'data/maps/connections.inc',
    'data/maps/events.inc',
    'data/maps/groups.inc',
    'data/maps/headers.inc',
    'libagbsyscall/libagbsyscall.a'
  ])
  const dirs = ['.git', 'build', 'tools/learnset_helpers/build', '__pycache__', 'playtest_archive']
  async function scan(path: string): Promise<void> {
    if (dirs.includes(path) || path.split('/').includes('__pycache__')) return
    let entries
    try {
      entries = await readdir(join(root, path), { withFileTypes: true })
    } catch {
      return
    }
    // Subdirectories in parallel: two sequential walks of the tree were a
    // second or more of every build and playtest before make even started.
    const subdirectories: Promise<void>[] = []
    for (const entry of entries) {
      const p = path ? `${path}/${entry.name}` : entry.name
      if (entry.isDirectory()) {
        subdirectories.push(scan(p))
        continue
      }
      if (p.startsWith('tools/') && /\.(o|d)$/.test(p)) generated.add(p)
      if (p.endsWith('.pory')) generated.add(p.slice(0, -5) + '.inc')
      if (p.endsWith('.png')) {
        for (const suffix of [
          '.1bpp',
          '.4bpp',
          '.8bpp',
          '.gbapal',
          '.latfont',
          '.hwjpnfont',
          '.fwjpnfont'
        ])
          generated.add(p.slice(0, -4) + suffix)
      }
      if (p.endsWith('.pal')) generated.add(p.slice(0, -4) + '.gbapal')
      if (p.startsWith('sound/') && /\.(aif|aiff|wav)$/.test(p))
        generated.add(p.replace(/\.[^.]+$/, '.bin'))
      if (p.startsWith('sound/songs/midi/') && p.endsWith('.mid'))
        generated.add(p.slice(0, -4) + '.s')
      if (/^data\/maps\/[^/]+\/map\.json$/.test(p)) {
        for (const file of ['connections.inc', 'events.inc', 'header.inc'])
          generated.add(`${path}/${file}`)
      }
      if (/^tools\/([^/]+)\/Makefile$/.test(p)) {
        const tool = path.split('/').at(-1)!
        generated.add(`${path}/${tool}`)
        if (tool === 'compresSmol') generated.add(`${path}/compresSmolTilemap`)
      }
      if (p.endsWith('.py')) dirs.push(`${path}/__pycache__`)
      if (p.startsWith('libagbsyscall/') && /\.[csS]$/.test(p))
        generated.add(p.replace(/\.[^.]+$/, '.o'))
    }
    await Promise.all(subdirectories)
  }
  await scan('')
  const toolWrites = await declaredToolWrites(root)
  // Compression is generated only when its input is known, including graphics output.
  const inputs = new Set(generated)
  async function compression(path: string): Promise<void> {
    if (dirs.includes(path)) return
    const subdirectories: Promise<void>[] = []
    for (const entry of await readdir(join(root, path), { withFileTypes: true })) {
      const p = path ? `${path}/${entry.name}` : entry.name
      if (entry.isDirectory()) subdirectories.push(compression(p))
      else if (!entry.isSymbolicLink()) inputs.add(p)
    }
    await Promise.all(subdirectories)
  }
  await compression('')
  for (const input of inputs)
    for (const ext of ['lz', 'smol', 'fastSmol', 'smolTM', 'rl']) generated.add(`${input}.${ext}`)
  const make = await resolveExecutable('make', env.PATH)
  const toolchainFiles = await Promise.all(
    ['arm-none-eabi-gcc', 'arm-none-eabi-as', 'arm-none-eabi-ld', 'arm-none-eabi-objcopy'].map(
      (name) => resolveExecutable(name, env.PATH)
    )
  )
  return {
    id: 'emerald-modern-test0-v1',
    discoverOutputs: true,
    make,
    environment: env,
    output: 'pokeemerald.gba',
    toolchainFiles,
    auditedBuildFiles,
    sourcePolicy: {
      excludedDirectories: [...new Set(dirs)].sort(),
      generatedFiles: [...generated].sort(),
      ...toolWrites,
      coverage:
        'Project regular files including ignored/untracked inputs, excluding enumerated Emerald generated destinations; external compiler executables fingerprinted separately.'
    }
  }
}

/**
 * What the project's own tools write into its source tree while it builds,
 * read from the project rather than listed here: every literal path a tool's
 * source hands `write_text_file` (expansion's mapjson writes
 * `src/data/heal_locations.json` back on every `mapjson groups`), and every
 * top-level directory whose Makefile runs `$(AR)`, where ar makes and removes
 * a `stXXXXXX` temporary beside the archive. The build's source check forgives
 * an identical rewrite of exactly these, inside a compiler phase, and nothing
 * else.
 */
export async function declaredToolWrites(
  root: string
): Promise<{ toolRewrittenFiles: string[]; toolTemporaryDirectories: string[] }> {
  const files = new Set<string>()
  const directories = new Set<string>()
  const read = (path: string): Promise<string> => readFile(join(root, path), 'utf8').catch(() => '')
  const list = (path: string): Promise<string[]> =>
    readdir(join(root, path)).catch(() => [] as string[])
  for (const tool of await list('tools'))
    for (const name of await list(`tools/${tool}`)) {
      if (!/\.(c|cc|cpp)$/.test(name)) continue
      for (const [, path] of (await read(`tools/${tool}/${name}`)).matchAll(
        /write_text_file\(\s*"([^"]+)"/g
      ))
        if (!path.startsWith('/') && !path.split('/').includes('..')) files.add(path)
    }
  for (const directory of await list('')) {
    if (directory === 'tools' || directory.startsWith('.')) continue
    if (/\$\(AR\)/.test(await read(`${directory}/Makefile`))) directories.add(directory)
  }
  return {
    toolRewrittenFiles: [...files].sort(),
    toolTemporaryDirectories: [...directories].sort()
  }
}

export async function profileEvidence(
  profile: BuildProfile
): Promise<{ fingerprint: string; executableSha256: string }> {
  await verifyAuditedFiles(profile.auditedBuildFiles ?? [])
  const executableSha256 = sha256(await readFile(profile.make))
  const tools = await Promise.all(
    profile.toolchainFiles.map(async (path) => ({ path, sha256: sha256(await readFile(path)) }))
  )
  // Source-derived generated destinations change as editors add assets. They are
  // coverage metadata, not a compiler configuration change invalidating caches.
  return {
    executableSha256,
    fingerprint: sha256(
      JSON.stringify({
        id: profile.id,
        make: profile.make,
        environment: profile.environment,
        output: profile.output,
        tools,
        auditedBuildFiles: profile.auditedBuildFiles,
        executableSha256
      })
    )
  }
}

/** Refresh the per-build rule snapshot after acquiring the project lease. */
export async function refreshAuditedBuildFiles(profile: BuildProfile): Promise<void> {
  if (!profile.auditedBuildFiles?.length) return
  profile.auditedBuildFiles = await Promise.all(
    profile.auditedBuildFiles.map(async ({ path }) => ({
      path,
      sha256: sha256(await readFile(path))
    }))
  )
}

async function verifyAuditedFiles(files: { path: string; sha256: string }[]): Promise<void> {
  for (const file of files) {
    if (sha256(await readFile(file.path)) !== file.sha256)
      throw new Error(
        `Build rules changed after this build was prepared: ${file.path}. Start a new build to use the current files.`
      )
  }
}
