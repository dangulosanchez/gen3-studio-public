import { closeSync, openSync, writeSync } from 'node:fs'
import { lstat, realpath } from 'node:fs/promises'
import { resolve } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import type { BuildDiagnostic, BuildRecord } from '../../../packages/contracts/src/project-build'
import { inside } from './source-state'

export function parseDiagnostic(
  raw: string,
  stream: 'stdout' | 'stderr',
  offset: number
): BuildDiagnostic | undefined {
  const located = raw.match(
    /^(.+?):(\d+)(?::(\d+))?:\s*(fatal error|error|warning|note|Error):\s*(.*)$/
  )
  if (located)
    return {
      severity: /error/i.test(located[4]) ? 'error' : (located[4] as 'warning' | 'note'),
      family: located[4] === 'Error' ? 'assembler' : 'compiler',
      file: located[1],
      line: Number(located[2]) || undefined,
      column: Number(located[3]) || undefined,
      message: located[5],
      raw,
      stream,
      offset
    }
  const pory = raw.match(/PORYSCRIPT ERROR:\s*(?:line (\d+):\s*)?(.*)/)
  if (pory)
    return {
      severity: 'error',
      family: 'poryscript',
      line: Number(pory[1]) || undefined,
      message: pory[2],
      raw,
      stream,
      offset
    }
  const linker = raw.match(/undefined reference to [`'‘](.+?)['’]/)
  if (linker)
    return {
      severity: 'error',
      family: 'linker',
      symbol: linker[1],
      message: raw.trim(),
      raw,
      stream,
      offset
    }
  if (/invalid PNG|not a PNG|PNG signature/i.test(raw))
    return { severity: 'error', family: 'graphics', message: raw.trim(), raw, stream, offset }
  if (/\b(?:fatal error|error:|Error:|expected value, got|\*\*\*)/.test(raw))
    return { severity: 'error', family: 'unknown', message: raw.trim(), raw, stream, offset }
  return undefined
}

/** Raw paths are evidence; link only a regular project file, never a guessed entity. */
export async function validateDiagnosticPaths(
  root: string,
  diagnostics: BuildDiagnostic[]
): Promise<void> {
  for (const diagnostic of diagnostics) {
    if (!diagnostic.file) continue
    const path = resolve(root, diagnostic.file)
    try {
      if (
        !inside(root, path) ||
        !(await lstat(path)).isFile() ||
        !inside(root, await realpath(path))
      )
        delete diagnostic.file
      else diagnostic.file = path
    } catch {
      delete diagnostic.file
    }
  }
}

export class BuildLog {
  private descriptors: Record<'stdout' | 'stderr', number>
  private decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') }
  private pending = { stdout: '', stderr: '' }
  private offsets = { stdout: 0, stderr: 0 }
  private tailBytes = Buffer.alloc(0)
  private totalBytes = 0
  private closed = false
  readonly state: BuildRecord['log']
  readonly diagnostics: BuildDiagnostic[] = []
  diagnosticsTruncated = false
  errorCount = 0

  constructor(
    stdoutPath: string,
    stderrPath: string,
    private rawLimit = 64 * 1024 * 1024,
    private tailLimit = 1024 * 1024
  ) {
    const stdout = openSync(stdoutPath, 'wx', 0o600)
    try {
      this.descriptors = { stdout, stderr: openSync(stderrPath, 'wx', 0o600) }
    } catch (error) {
      closeSync(stdout)
      throw error
    }
    this.state = { stdoutPath, stderrPath, retainedBytes: 0, truncated: false }
  }

  append(stream: 'stdout' | 'stderr', bytes: Buffer): void {
    if (this.closed) return
    this.totalBytes += bytes.length
    const tail = Buffer.concat([this.tailBytes, bytes])
    this.tailBytes = Buffer.from(tail.subarray(Math.max(0, tail.length - this.tailLimit)))
    const retain = bytes.subarray(0, Math.max(0, this.rawLimit - this.state.retainedBytes))
    try {
      let written = 0
      while (written < retain.length)
        written += writeSync(this.descriptors[stream], retain, written, retain.length - written)
      this.state.retainedBytes += written
    } catch (error) {
      this.state.error = String(error)
    }
    this.state.truncated ||= retain.length !== bytes.length
    // Parsing keeps draining after the raw cap; offsets refer to the observed stream.
    this.pending[stream] += this.decoders[stream].write(bytes)
    let end: number
    while ((end = this.pending[stream].indexOf('\n')) !== -1) {
      const raw = this.pending[stream].slice(0, end + 1)
      this.line(raw, stream)
      this.pending[stream] = this.pending[stream].slice(end + 1)
    }
    if (this.pending[stream].length > 64 * 1024) {
      this.line(this.pending[stream], stream)
      this.pending[stream] = ''
    }
  }

  private line(raw: string, stream: 'stdout' | 'stderr'): void {
    const diagnostic = parseDiagnostic(raw.trimEnd(), stream, this.offsets[stream])
    this.offsets[stream] += Buffer.byteLength(raw)
    if (diagnostic) {
      if (diagnostic.severity === 'error') this.errorCount++
      if (this.diagnostics.length < 1000) this.diagnostics.push(diagnostic)
      else this.diagnosticsTruncated = true
    }
  }

  phaseBoundary(): void {
    for (const stream of ['stdout', 'stderr'] as const) {
      const raw = this.pending[stream] + this.decoders[stream].end()
      if (raw) this.line(raw, stream)
      this.pending[stream] = ''
      this.decoders[stream] = new StringDecoder('utf8')
    }
  }

  tail(): { tail: string; tailTruncated: boolean } {
    return {
      tail: this.tailBytes.toString('utf8'),
      tailTruncated: this.totalBytes > this.tailLimit
    }
  }

  close(): void {
    if (this.closed) return
    this.phaseBoundary()
    this.closed = true
    closeSync(this.descriptors.stdout)
    closeSync(this.descriptors.stderr)
  }
}
