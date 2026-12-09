import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'

/** Apple's SDK supplies zlib, but not the pkg-config metadata libpng requests.
 * Describe that verified system library in app storage; never patch a project or
 * Homebrew installation. Clang already searches this SDK, so no flags are needed. */
export function nativePkgConfigPath(storage: string, configured?: string): string | undefined {
  if (process.platform !== 'darwin') return configured
  try {
    const sdk = execFileSync('/usr/bin/xcrun', ['--show-sdk-path'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'pipe']
    }).trim()
    const header = readFileSync(join(sdk, 'usr/include/zlib.h'), 'utf8')
    const version = header.match(/^#define ZLIB_VERSION "([0-9.]+)"/m)?.[1]
    if (!version || !existsSync(join(sdk, 'usr/lib/libz.tbd'))) return configured
    mkdirSync(storage, { recursive: true, mode: 0o700 })
    writeFileSync(
      join(storage, 'zlib.pc'),
      [
        '# System library verified in the active Apple SDK.',
        'Name: zlib',
        'Description: Apple SDK zlib',
        `Version: ${version}`,
        'Libs: -lz',
        'Cflags:',
        ''
      ].join('\n')
    )
    return [configured, storage].filter(Boolean).join(delimiter)
  } catch {
    // Tool diagnostics will explain a missing SDK; discovery must still open.
    return configured
  }
}

/** GUI launches do not source .zshrc. Make hooks still need a real installed Node. */
export function nativeRuntimePaths(home: string): string[] {
  const versions = join(home, '.nvm', 'versions', 'node')
  let nvm: string[] = []
  try {
    nvm = readdirSync(versions)
      .filter((name) => /^v\d+\.\d+\.\d+$/.test(name))
      .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))
      .map((name) => join(versions, name, 'bin'))
      .filter((path) => existsSync(join(path, 'node')))
      .slice(0, 1)
  } catch {
    /* NVM is optional. */
  }
  return [join(home, '.volta', 'bin'), ...nvm].filter((path) => existsSync(join(path, 'node')))
}

export function isDevkitArmRoot(root: string): boolean {
  return (
    existsSync(join(root, 'bin', 'arm-none-eabi-gcc')) ||
    existsSync(join(root, 'bin', 'arm-none-eabi-gcc.exe'))
  )
}

/** A stale picker choice must not hide a valid standard installation. */
export function resolveDevkitArm(configured: string | undefined, fallback: string): string {
  const candidates = [configured, fallback].filter((value): value is string => Boolean(value))
  for (const candidate of candidates) {
    if (isDevkitArmRoot(candidate)) return candidate
    const nested = join(candidate, 'devkitARM')
    if (isDevkitArmRoot(nested)) return nested
  }
  return configured ?? fallback
}
