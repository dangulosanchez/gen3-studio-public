import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { inside } from './source-state'
import type { BuildProfile } from './profile'

const variables = [
  'ROM',
  'ELF',
  'MAP',
  'OBJ_DIR',
  'ASSETS_DIR_NAME',
  'LEARNSET_HELPERS_BUILD_DIR',
  'AUTO_GEN_TARGETS'
] as const

/** Run only under the build lease and process supervisor. Make can execute parse-time
 * expressions even with -n; this is part of an explicit build, never UI inspection. */
export async function createMakeProbe(
  directory: string
): Promise<{ args: string[]; marker: string }> {
  const marker = `STUDIO_${randomUUID().replaceAll('-', '')}_`
  const target = `__${marker}profile`
  const path = join(directory, 'profile.mk')
  await writeFile(
    path,
    [
      ...variables.map((name) => `$(info ${marker}${name}=$(${name}))`),
      `.PHONY: ${target}`,
      `${target}: ;`,
      ''
    ].join('\n'),
    { flag: 'wx' }
  )
  return {
    marker,
    args: [
      '-f',
      'Makefile',
      '-f',
      path,
      '-n',
      '-j1',
      'NODEP=1',
      'MAKECMDGOALS=rom',
      'TEST=0',
      'MODERN=1',
      'SETUP_PREREQS=0',
      target
    ]
  }
}

/** Read make's expanded variables, not a second, incomplete Makefile interpreter. */
export function applyMakeProbe(
  profile: BuildProfile,
  root: string,
  output: string,
  marker: string
): void {
  const values = new Map<string, string>()
  for (const line of output.split(/\r?\n/)) {
    if (!line.startsWith(marker)) continue
    const split = line.indexOf('=', marker.length)
    if (split < 0) continue
    const name = line.slice(marker.length, split)
    if (values.has(name)) throw new Error(`Ambiguous make profile value: ${name}`)
    values.set(name, line.slice(split + 1).trim())
  }
  const projectPath = (value: string): string => {
    const absolute = isAbsolute(value) ? resolve(value) : resolve(root, value)
    if (!value || /[\r\n\0$]/.test(value) || !inside(root, absolute))
      throw new Error(`Build output must stay inside the project: ${value || '(missing)'}`)
    return relative(root, absolute).split('\\').join('/')
  }
  const rom = projectPath(values.get('ROM') ?? '')
  if (!rom.endsWith('.gba')) throw new Error(`Make's ROM output is not a .gba file: ${rom}`)
  // Changing an output name must never cause an old pokeemerald.gba to be retained.
  profile.output = rom
  const generated = new Set(profile.sourcePolicy.generatedFiles)
  for (const name of ['ROM', 'ELF', 'MAP']) {
    const value = values.get(name)
    if (value) generated.add(projectPath(value))
  }
  for (const value of (values.get('AUTO_GEN_TARGETS') ?? '').split(/\s+/).filter(Boolean))
    generated.add(projectPath(value))
  const directories = new Set(profile.sourcePolicy.excludedDirectories)
  for (const name of ['OBJ_DIR', 'ASSETS_DIR_NAME', 'LEARNSET_HELPERS_BUILD_DIR']) {
    const value = values.get(name)
    if (!value) continue
    const path = projectPath(value)
    if (['src', 'data', 'include', 'tools', 'graphics', 'sound'].includes(path))
      throw new Error(`Build output directory overlaps a source directory: ${path}`)
    directories.add(path)
  }
  profile.sourcePolicy.generatedFiles = [...generated].sort()
  profile.sourcePolicy.excludedDirectories = [...directories].sort()
}
