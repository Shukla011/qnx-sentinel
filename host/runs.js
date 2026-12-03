import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, readFile, rename } from 'node:fs/promises';
import { resolve } from 'node:path';
import { collect, target } from './target.js';
import { summarize } from './metrics.js';

const folder = resolve(process.env.SENTINEL_EVIDENCE_DIR || 'evidence/runs');
const uuid = /^[0-9a-f-]{36}$/;
let active;
const makeRun = (scenario, label) => ({ id: randomUUID(), label, scenario, events: [] });

export async function findRun(id) {
  if (!uuid.test(id)) return null;
  if (active?.report.id === id) return active.report;
  try { return JSON.parse(await readFile(resolve(folder, `${id}.json`), 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export function cancelRun(id) {
  if (active?.report.id !== id || !['queued', 'running'].includes(active.report.status)) return false;
  active.controller.abort(new Error('Run canceled by operator.'));
  return true;
}

export function startRun(scenario, broadcast = () => {}) {
  if (active) return null;
  const id = randomUUID();
  const controller = new AbortController();
  const baseline = makeRun({ ...scenario, faultType: 'baseline' }, 'baseline');
  const report = {
    schemaVersion: 1, id, scenario, target, createdAt: new Date().toISOString(),
    status: 'queued', runs: scenario.faultType === 'baseline' ? [baseline] : [baseline, makeRun(scenario, 'fault')],
  };
  active = { report, controller };
  const done = (async () => {
    report.status = 'running';
    for (const run of report.runs) {
      try {
        await collect(run, controller.signal, event => broadcast('run:event', { reportId: id, lane: run.label, event }));
      } catch (error) {
        run.invalid = true;
        report.error = error.message;
      }
      run.metrics = summarize(run);
      if (report.error) break;
    }
    const results = report.runs.map(run => run.metrics?.verdict);
    report.verdict = results.some(result => !result || result === 'inconclusive') ? 'inconclusive' :
      results.every(result => result === 'pass') ? 'pass' : 'fail';
    report.status = controller.signal.aborted ? 'canceled' : report.error ? 'incomplete' : 'finished';
    report.finishedAt = new Date().toISOString();
    try {
      await mkdir(folder, { recursive: true });
      const file = resolve(folder, `${id}.json`);
      await writeFile(`${file}.tmp`, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
      await rename(`${file}.tmp`, file);
    } catch (error) {
      report.error = `Could not persist report: ${error.message}`;
      report.status = 'incomplete';
      report.verdict = 'inconclusive';
    } finally {
      active = undefined;
    }
    broadcast('run:finished', { reportId: id, report });
    return report;
  })();
  return { report, done };
}
