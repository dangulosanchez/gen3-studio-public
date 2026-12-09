/* eslint-disable @typescript-eslint/explicit-function-return-type -- standalone Node QA harness */
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const electronPath = require('electron')
const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const injectFailure = process.argv.includes('--inject-renderer-failure')
const expectFailure = process.argv.includes('--expect-failure')
const readyPrefix = 'GEN3_STUDIO_DESKTOP_SMOKE_READY '
const failurePrefix = 'GEN3_STUDIO_DESKTOP_SMOKE_FAILURE '
const timeoutMs = 25_000

const environment = { ...process.env, GEN3_STUDIO_DESKTOP_SMOKE: '1' }
delete environment.ELECTRON_RUN_AS_NODE
delete environment.GEN3_STUDIO_DESKTOP_SMOKE_ROM
delete environment.GEN3_STUDIO_SMOKE_FAILURE

const scratch = await mkdtemp(resolve(tmpdir(), 'gen3-studio-desktop-smoke-'))
environment.GEN3_STUDIO_DESKTOP_SMOKE_PROFILE = scratch
if (injectFailure) environment.GEN3_STUDIO_SMOKE_FAILURE = 'renderer'

try {
  const fixturePath = process.env['GEN3_EMERALD_ROM']
  if (fixturePath && !injectFailure) {
    const bytes = await readFile(fixturePath)
    if (bytes.byteLength <= 0xbd)
      throw new Error('GEN3_EMERALD_ROM is too small to contain a GBA header')
    bytes[0xbd] = (bytes[0xbd] + 1) & 0xff
    const smokeRomPath = resolve(scratch, 'desktop-smoke.gba')
    await writeFile(smokeRomPath, bytes, { flag: 'wx' })
    environment.GEN3_STUDIO_DESKTOP_SMOKE_ROM = smokeRomPath
  }

  const result = await launch(environment)
  const ready = readMarker(result.output, readyPrefix)
  const failure = readMarker(result.output, failurePrefix)

  if (expectFailure) {
    if (result.code === 0 || !failure) {
      throw new Error(`Expected a detected startup failure.\n${result.output}`)
    }
    console.log(JSON.stringify({ detectedFailure: failure }))
  } else {
    if (result.code !== 0 || !ready) {
      throw new Error(`Production desktop smoke failed.\n${result.output}`)
    }
    console.log(JSON.stringify(ready))
  }
} finally {
  await rm(scratch, { recursive: true, force: true })
}

function launch(env) {
  return new Promise((resolveLaunch, rejectLaunch) => {
    const child = spawn(electronPath, [projectRoot], {
      cwd: projectRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk) => (output += chunk))
    child.stderr.on('data', (chunk) => (output += chunk))
    child.on('error', rejectLaunch)

    const timeout = setTimeout(() => {
      child.kill('SIGTERM')
      rejectLaunch(
        new Error(`Production desktop smoke timed out after ${timeoutMs} ms.\n${output}`)
      )
    }, timeoutMs)

    child.on('exit', (code, signal) => {
      clearTimeout(timeout)
      resolveLaunch({ code: code ?? (signal ? 1 : 0), output })
    })
  })
}

function readMarker(output, prefix) {
  const line = output.split(/\r?\n/u).find((candidate) => candidate.startsWith(prefix))
  return line ? JSON.parse(line.slice(prefix.length)) : null
}
