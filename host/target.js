import { spawn, spawnSync } from 'node:child_process';
import { createConnection } from 'node:net';
import { availableParallelism, totalmem } from 'node:os';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const mode = process.env.SENTINEL_TARGET || 'portable';
if (!['portable', 'qnx'].includes(mode)) throw new Error('Invalid target mode.');
const host = '127.0.0.1';
const port = Number(process.env.SENTINEL_AGENT_PORT || (mode === 'qnx' ? 7612 : 17612));
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('Invalid agent port.');
const token = mode === 'portable' ? randomBytes(24).toString('hex') : process.env.SENTINEL_TOKEN;
if (!token || !/^[A-Za-z0-9_-]{16,64}$/.test(token)) throw new Error('Set a valid SENTINEL_TOKEN.');
const binary = fileURLToPath(new URL('../agent/build/sentinel-portable', import.meta.url));
const build = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).stdout?.trim() || null;
const system = mode === 'portable' ? spawnSync(binary, ['--version'], { encoding: 'utf8' }).stdout?.trim() :
  process.env.SENTINEL_TARGET_INFO;
export const target = {
  mode, system: system || (mode === 'qnx' ? 'QNX guest via SSH' : 'Portable POSIX'),
  sourceCommit: build,
  cpuCount: mode === 'portable' ? availableParallelism() : Number(process.env.SENTINEL_GUEST_CPUS) || null,
  memoryMiB: mode === 'portable' ? Math.round(totalmem() / 2 ** 20) : Number(process.env.SENTINEL_GUEST_MEMORY_MIB) || null,
};

let owned;
let boot;
export function connectTarget() {
  if (mode === 'qnx') return Promise.resolve();
  if (!boot) {
    boot = new Promise((resolve, reject) => {
      owned = spawn(binary, { env: { ...process.env, SENTINEL_TOKEN: token, SENTINEL_AGENT_PORT: String(port) } });
      owned.stderr.pipe(process.stderr);
      owned.stdout.once('data', resolve);
      owned.once('error', reject);
      owned.once('exit', () => {
        boot = undefined;
        reject(new Error('Portable agent exited. Check the agent port and terminal output.'));
      });
    });
    boot.catch(() => { boot = undefined; });
  }
  return boot;
}

export function stopTarget() { owned?.kill(); }

const eventTypes = new Set(['run_started', 'service_ready', 'fault_started', 'service_exit', 'fault_ended',
  'request_completed', 'deadline_missed', 'safe_state', 'recovered', 'run_finished']);

export async function collect(run, signal, onEvent) {
  await connectTarget();
  signal.throwIfAborted();
  const { scenario: s } = run;
  const command = ['START', token, run.id, s.faultType, s.startAfterMs, s.durationMs, s.periodMs,
    s.deadlineMs, s.recoveryBudgetMs, s.seed].join(' ') + '\n';
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host, port });
    const deadline = setTimeout(() => socket.destroy(new Error('Target response timed out.')), 8000);
    const abort = () => socket.destroy();
    let buffer = '';
    let previous = 0n;
    signal.addEventListener('abort', abort, { once: true });
    socket.setEncoding('utf8');
    socket.on('connect', () => socket.write(command));
    socket.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop();
      try {
        if (buffer.length > 512 || run.events.length + lines.length > 512) throw new Error('Telemetry exceeds limit.');
        for (const line of lines) {
          const event = JSON.parse(line);
          if (event.runId !== run.id || event.seq !== run.events.length + 1 ||
              typeof event.guestMonoNs !== 'string' || !/^\d{1,20}$/.test(event.guestMonoNs) ||
              BigInt(event.guestMonoNs) < previous || !eventTypes.has(event.type) ||
              !Number.isInteger(event.requestId) || !Number.isFinite(event.latencyMs) ||
              typeof event.status !== 'string' || run.events.at(-1)?.type === 'run_finished' ||
              (event.seq === 1 && (event.type !== 'run_started' || event.status !== mode)))
            throw new Error('Target identity or telemetry failed validation.');
          previous = BigInt(event.guestMonoNs);
          run.events.push(event);
          onEvent(event);
        }
      } catch (error) {
        run.invalid = true;
        socket.destroy(error);
      }
    });
    socket.on('error', reject);
    socket.on('close', () => {
      clearTimeout(deadline);
      signal.removeEventListener('abort', abort);
      if (signal.aborted) return reject(signal.reason);
      if (buffer || run.events.at(-1)?.type !== 'run_finished') return reject(new Error('Target disconnected before clean teardown.'));
      resolve();
    });
  });
}
