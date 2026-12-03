import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { presets, validate } from '../host/scenario.js';
import { summarize } from '../host/metrics.js';
import { startRun, cancelRun, findRun } from '../host/runs.js';
import { stopTarget } from '../host/target.js';

after(stopTarget);
const [crash, delay] = presets;
test('rejects unbounded or unsupported scenarios', () => {
  for (const change of [{ faultType: 'shell' }, { deadlineMs: 100 }, { periodMs: 0 },
    { startAfterMs: '600' }, { durationMs: 2000 }, { seed: 1.5 }]) {
    assert.throws(() => validate({ ...crash, ...change }));
  }
  assert.deepEqual(validate({ ...crash, extra: 'ignored' }), crash);
});

test('incomplete telemetry cannot pass', () => {
  const result = summarize({ scenario: crash, events: [] });
  assert.equal(result.verdict, 'inconclusive');
});

test('portable agent pairs baseline and crash, and persists evidence', async () => {
  const started = startRun(crash);
  assert.equal(startRun(delay), null);
  const report = await started.done;
  assert.equal(report.status, 'finished', report.error);
  assert.equal(report.verdict, 'pass');
  assert.equal(report.runs[0].metrics.misses, 0);
  const fault = report.runs[1];
  assert.ok(fault.metrics.unavailable > 0);
  assert.equal(fault.metrics.timeouts, 0);
  assert.equal(fault.metrics.expectedMisses, fault.metrics.misses);
  assert.ok(fault.metrics.recoveryMs < crash.recoveryBudgetMs);
  assert.ok(fault.events.some(event => event.type === 'service_exit'));
  assert.deepEqual(await findRun(report.id), report);
  const truncated = { ...fault, events: fault.events.slice(0, -1) };
  assert.equal(summarize(truncated).verdict, 'inconclusive');
});

test('delayed replies time out and tighter recovery budget fails', async () => {
  const report = await startRun({ ...delay, recoveryBudgetMs: 50 }).done;
  assert.equal(report.status, 'finished', report.error);
  assert.equal(report.verdict, 'fail');
  const metrics = report.runs[1].metrics;
  assert.ok(metrics.timeouts > 0);
  assert.equal(metrics.unavailable, 0);
  assert.equal(metrics.timeouts, metrics.expectedMisses);
  assert.ok(!metrics.checks.find(check => check.label.startsWith('Recovery within')).pass);
});

test('cancellation tears down the owned run and permits retry', async () => {
  let canceled = false;
  const started = startRun(crash, (type, data) => {
    if (type === 'run:event' && data.event.type === 'service_ready') {
      assert.equal(cancelRun(randomUUID()), false);
      canceled = cancelRun(data.reportId);
    }
  });
  const report = await started.done;
  assert.ok(canceled);
  assert.equal(report.status, 'canceled');
  assert.equal(report.verdict, 'inconclusive');
  const retry = await startRun(presets[2]).done;
  assert.equal(retry.status, 'finished', retry.error);
  assert.equal(retry.verdict, 'pass');
});
