import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The poryscript compiler, as installed in a project.
 *
 * Poryscript ships as a Go binary, not a library, and this tool deliberately
 * does not reimplement it: the binary is the one definition of what a `.pory`
 * file means, and the project's own Makefile is what runs it. What this module
 * adds is two things a studio needs and a Makefile does not give it —
 * **knowing whether the tool is installed** and **compiling a draft without
 * writing it**, so an editor can show the compiler's error on the line it
 * belongs to before anything touches the tree.
 *
 * The install shape is the README's, measured on this project on 2026-09-07:
 *
 * ```
 * tools/poryscript/poryscript             the release binary (gitignored)
 * tools/poryscript/command_config.json    AutoVar command table (tracked)
 * tools/poryscript/font_config.json       format() widths (tracked)
 * Makefile:  SCRIPT := $(TOOLS_DIR)/poryscript/poryscript$(EXE)
 *            AUTO_GEN_TARGETS += $(patsubst %.pory,%.inc,$(shell find data/ -type f -name '*.pory'))
 *            %.pory: ;
 *            data/%.inc: data/%.pory ; $(SCRIPT) -i $< -o $@ -fc ... -cc ...
 * ```
 *
 * With that in place every `data/**\/*.pory` compiles to its sibling `.inc`
 * before assembly, which makes the `.inc` a build artefact. The one thing the
 * Makefile does *not* do is delete a stale `.inc` whose `.pory` was removed,
 * so a conversion is one-way by convention: once a map has a `.pory`, the
 * `.pory` is the source.
 */

export const PORYSCRIPT_DIR = 'tools/poryscript'
export const PORYSCRIPT_BINARY = `${PORYSCRIPT_DIR}/poryscript`
export const PORYSCRIPT_COMMAND_CONFIG = `${PORYSCRIPT_DIR}/command_config.json`
export const PORYSCRIPT_FONT_CONFIG = `${PORYSCRIPT_DIR}/font_config.json`

/** The pattern rule the Makefile must carry for `.pory` files to be built. */
export const PORYSCRIPT_MAKE_RULE = 'data/%.inc: data/%.pory'
/** The line that registers every `.pory` as a generated target. */
export const PORYSCRIPT_MAKE_TARGETS =
  "$(patsubst %.pory,%.inc,$(shell find data/ -type f -name '*.pory'))"

export interface PoryscriptInstall {
  readonly binary: boolean
  readonly commandConfig: boolean
  readonly fontConfig: boolean
  readonly makefileRule: boolean
  readonly makefileTargets: boolean
  /** From `poryscript -v`, when the binary runs. */
  readonly version: string | null
  readonly complete: boolean
  /** What is absent, in words a user can act on. */
  readonly missing: readonly string[]
}

export function describePoryscriptInstall(rootPath: string): PoryscriptInstall {
  const binary = existsSync(join(rootPath, PORYSCRIPT_BINARY))
  const commandConfig = existsSync(join(rootPath, PORYSCRIPT_COMMAND_CONFIG))
  const fontConfig = existsSync(join(rootPath, PORYSCRIPT_FONT_CONFIG))

  let makefile = ''
  try {
    makefile = readFileSync(join(rootPath, 'Makefile'), 'utf8')
  } catch {
    makefile = ''
  }
  const makefileRule = makefile.includes(PORYSCRIPT_MAKE_RULE)
  const makefileTargets = makefile.includes(PORYSCRIPT_MAKE_TARGETS)

  let version: string | null = null
  if (binary) {
    try {
      version = execFileSync(join(rootPath, PORYSCRIPT_BINARY), ['-v'], {
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: 10_000
      }).trim()
    } catch {
      version = null
    }
  }

  const missing: string[] = []
  if (!binary) missing.push(`${PORYSCRIPT_BINARY} is not present`)
  else if (version === null) missing.push(`${PORYSCRIPT_BINARY} is present but does not run`)
  if (!commandConfig) missing.push(`${PORYSCRIPT_COMMAND_CONFIG} is not present`)
  if (!fontConfig) missing.push(`${PORYSCRIPT_FONT_CONFIG} is not present`)
  if (!makefileRule) missing.push(`Makefile has no '${PORYSCRIPT_MAKE_RULE}' rule`)
  if (!makefileTargets) missing.push('Makefile does not add .pory files to AUTO_GEN_TARGETS')

  return {
    binary,
    commandConfig,
    fontConfig,
    makefileRule,
    makefileTargets,
    version,
    complete: missing.length === 0,
    missing
  }
}

export type PoryCompileResult =
  | { readonly ok: true; readonly output: string }
  | {
      readonly ok: false
      /** 1-based line in the input, when the compiler named one. */
      readonly line: number | null
      readonly message: string
    }

export interface PoryCompileOptions {
  /**
   * Emit `# <line> "<file>"` markers so assembler errors point back into the
   * `.pory`. The build turns them on; a preview usually wants them off, since
   * they double the line count of what is shown.
   */
  readonly lineMarkers?: boolean
  /** Project-relative path the markers should name, when they are on. */
  readonly inputPath?: string
}

const ERROR_LINE = /PORYSCRIPT ERROR: line (\d+): (.*)/u
const ERROR_ANY = /PORYSCRIPT ERROR: (.*)/u

/**
 * Compiles poryscript text through the project's own binary and configs.
 *
 * Source goes in on stdin, so nothing is written. The binary reports exactly
 * one error, as `PORYSCRIPT ERROR: line N: message`, and exits non-zero; that
 * is parsed into a line so a caller can point at it.
 */
export function compilePory(
  rootPath: string,
  source: string,
  options: PoryCompileOptions = {}
): PoryCompileResult {
  const install = describePoryscriptInstall(rootPath)
  if (!install.binary || install.version === null) {
    return { ok: false, line: null, message: install.missing[0] ?? 'poryscript is not installed' }
  }

  const args = [
    '-cc',
    join(rootPath, PORYSCRIPT_COMMAND_CONFIG),
    '-fc',
    join(rootPath, PORYSCRIPT_FONT_CONFIG),
    `-lm=${options.lineMarkers === true ? 'true' : 'false'}`
  ]
  // The binary reads stdin when no `-i` is given, but a marker needs a name;
  // feeding it a real path would make it read the file instead of the draft.
  // So markers on a draft name whatever the caller asked for by post-editing.
  try {
    const output = execFileSync(join(rootPath, PORYSCRIPT_BINARY), args, {
      encoding: 'utf8',
      input: source,
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: 30_000,
      maxBuffer: 16 * 1024 * 1024
    })
    return {
      ok: true,
      output:
        options.lineMarkers === true && options.inputPath !== undefined
          ? output.replace(/^# (\d+) ""$/gmu, `# $1 "${options.inputPath}"`)
          : output
    }
  } catch (cause) {
    const failure = cause as { stdout?: string; stderr?: string; message: string }
    const text = `${failure.stdout ?? ''}\n${failure.stderr ?? ''}`
    const located = ERROR_LINE.exec(text)
    if (located !== null) return { ok: false, line: Number(located[1]), message: located[2].trim() }
    const any = ERROR_ANY.exec(text)
    return { ok: false, line: null, message: any === null ? failure.message : any[1].trim() }
  }
}
