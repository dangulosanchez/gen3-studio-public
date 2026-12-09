import { spawn } from 'node:child_process'
import { StringDecoder } from 'node:string_decoder'
import type { ProcessOutcome } from '../../../packages/contracts/src/project-build'

export interface Command {
  executable: string
  args: string[]
  cwd: string
  environment: Record<string, string>
}
export interface ProcessResult {
  outcome: ProcessOutcome
  cleanup: 'confirmed' | 'unknown'
  stoppedSurvivors: boolean
}

// A separate Node process keeps ownership of the make process group if main dies.
// stdin is a parent-liveness pipe; EOF cancels the owned group. No PID recovery.
// This is constant program text: project paths/arguments arrive as JSON over stdin.
export const supervisorSource = String.raw`
const { spawn } = require('node:child_process');
const fs = require('node:fs');
let child, config, cancelled = false, closed = false, finished = false, pid;
let outcome, graceTimer, verifyTimer, stoppedSurvivors = false;
const control = require('node:readline').createInterface({ input: process.stdin });
function send(value) { try { fs.writeSync(3, JSON.stringify(value) + '\n'); } catch {} }
process.stdout.on('error', () => {}); process.stderr.on('error', () => {});
function alive() {
  if (!pid) return false;
  try { process.kill(-pid, 0); return true; }
  catch (e) { if (e.code === 'ESRCH') return false; throw e; }
}
function signal(sig) {
  if (!pid) return;
  try { process.kill(-pid, sig); } catch (e) { if (e.code !== 'ESRCH') throw e; }
}
function finish(cleanup) {
  if (finished || (!closed && cleanup !== 'unknown')) return;
  finished = true; clearTimeout(graceTimer); clearInterval(verifyTimer);
  outcome ||= { kind: 'supervisor-lost', message: 'Owned process streams did not close before the cleanup deadline' };
  send({ outcome, cleanup, stoppedSurvivors });
  if (!closed && child) { child.stdout.destroy(); child.stderr.destroy(); child.unref(); }
  control.close(); process.stdin.destroy();
}
function stop() {
  cancelled = true;
  if (!child || finished || graceTimer) return;
  try { signal('SIGTERM'); } catch { return finish('unknown'); }
  graceTimer = setTimeout(() => {
    try { signal('SIGKILL'); } catch { return finish('unknown'); }
    const deadline = Date.now() + config.verifyMs;
    verifyTimer = setInterval(() => {
      try { if (!alive() && closed) return finish('confirmed'); } catch { return finish('unknown'); }
      if (Date.now() > deadline) finish('unknown');
    }, 25);
  }, config.graceMs);
}
control.on('line', line => {
  if (config) { if (line === 'cancel') stop(); return; }
  try {
    config = JSON.parse(line);
    child = spawn(config.executable, config.args, {
      cwd: config.cwd, env: config.environment, shell: false, detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });
    pid = child.pid;
    child.stdout.pipe(process.stdout, { end: false });
    child.stderr.pipe(process.stderr, { end: false });
    child.on('error', error => { outcome = { kind: 'spawn-error', message: error.message }; });
    child.on('exit', (code, signal) => {
      outcome ||= signal ? { kind: 'signalled', code: null, signal } : { kind: 'exited', code, signal: null };
      // A descendant can inherit the pipes after the leader exits. Start cleanup
      // here rather than waiting forever for the child's close event.
      try { if (alive()) { stoppedSurvivors = !cancelled; stop(); } } catch { stop(); }
    });
    child.on('close', (code, signal) => {
      closed = true;
      outcome ||= signal ? { kind: 'signalled', code: null, signal } : { kind: 'exited', code, signal: null };
      try { if (!alive()) finish('confirmed'); else { stoppedSurvivors ||= !cancelled; stop(); } }
      catch { finish('unknown'); }
    });
    if (cancelled) stop();
  } catch (error) {
    outcome = { kind: 'spawn-error', message: error.message }; closed = true; finish('confirmed');
  }
});
control.on('close', () => { if (!finished) { if (config) stop(); else process.exit(0); } });
`

export function supervise(
  command: Command,
  onData: (stream: 'stdout' | 'stderr', bytes: Buffer) => void,
  options: { graceMs?: number; verifyMs?: number } = {}
): { done: Promise<ProcessResult>; cancel: () => void } {
  if (process.platform === 'win32')
    throw new Error('Build process groups currently require macOS or Linux')
  const helper = spawn(process.execPath, ['-e', supervisorSource], {
    shell: false,
    detached: true,
    env: { ...command.environment, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['pipe', 'pipe', 'pipe', 'pipe']
  })
  helper.stdin!.on('error', () => {})
  helper.stdout!.on('data', (bytes: Buffer) => onData('stdout', bytes))
  helper.stderr!.on('data', (bytes: Buffer) => onData('stderr', bytes))
  const protocol = helper.stdio[3]!
  const decoder = new StringDecoder('utf8')
  let line = ''
  let result: ProcessResult | undefined
  let error: string | undefined
  protocol.on('data', (bytes: Buffer) => {
    line += decoder.write(bytes)
    if (line.length > 16_384) {
      error = 'Oversized supervisor response'
      helper.stdin!.end()
      return
    }
    if (line.includes('\n')) {
      try {
        result = JSON.parse(line.trim()) as ProcessResult
      } catch {
        error = 'Invalid supervisor response'
      }
    }
  })
  const done = new Promise<ProcessResult>((resolve) => {
    helper.on('error', (e) => {
      error = e.message
    })
    helper.on('close', () =>
      resolve(
        result ?? {
          outcome: {
            kind: 'supervisor-lost',
            message: error ?? 'Supervisor exited without cleanup evidence'
          },
          cleanup: 'unknown',
          stoppedSurvivors: false
        }
      )
    )
  })
  helper.stdin!.write(
    JSON.stringify({
      ...command,
      graceMs: options.graceMs ?? 5000,
      verifyMs: options.verifyMs ?? 3000
    }) + '\n'
  )
  return {
    done,
    cancel: () => {
      if (!helper.stdin!.destroyed) helper.stdin!.write('cancel\n')
    }
  }
}
