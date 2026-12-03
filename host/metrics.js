const percentile = (values, p) => values.length ? values[Math.ceil(values.length * p) - 1] : null;
const elapsed = (a, b) => Number(BigInt(b.guestMonoNs) - BigInt(a.guestMonoNs)) / 1e6;

export function summarize(run) {
  const { scenario, events } = run;
  const find = type => events.find(event => event.type === type);
  const fault = find('fault_started');
  const end = find('fault_ended');
  const recovered = find('recovered');
  const requests = events.filter(event => event.type === 'request_completed');
  const misses = events.filter(event => event.type === 'deadline_missed');
  const completed = requests.filter(event => event.status === 'ok');
  const latencies = completed.map(event => event.latencyMs).sort((a, b) => a - b);
  const expected = new Set(misses.filter(event => fault && end && event.seq > fault.seq && event.seq < end.seq)
    .map(event => event.requestId));
  const post = recovered ? requests.filter(event => event.seq > recovered.seq).slice(0, 5) : [];
  const clean = events.at(-1)?.type === 'run_finished' && events.at(-1)?.status === 'clean';
  const missing = run.invalid || !clean || requests.length === 0 ||
    events[0]?.type !== 'run_started' ||
    requests.some((event, index) => event.requestId !== index + 1) ||
    requests.some(event => (event.status !== 'ok' || event.latencyMs > scenario.deadlineMs)
      && !misses.some(miss => miss.requestId === event.requestId));
  const recoveryMs = fault && recovered ? elapsed(fault, recovered) : null;
  const checks = [
    { label: 'Complete telemetry and clean teardown', pass: !missing, events: [events[0]?.seq, events.at(-1)?.seq] },
    { label: 'No deadline misses outside the fault', pass: misses.length === expected.size,
      events: misses.filter(event => !expected.has(event.requestId)).map(event => event.seq) },
  ];
  if (scenario.faultType !== 'baseline') {
    checks.push(
      { label: 'Fault exercised and controller entered safe state',
        pass: expected.size > 0 && !!find('safe_state') && (scenario.faultType !== 'crash' ||
          (!!find('service_exit') && events.some(event => event.type === 'service_ready' && event.seq > end?.seq))),
        events: [fault?.seq, find('service_exit')?.seq, find('safe_state')?.seq, end?.seq] },
      { label: `Recovery within ${scenario.recoveryBudgetMs} ms`,
        pass: recoveryMs !== null && recoveryMs <= scenario.recoveryBudgetMs, events: [fault?.seq, recovered?.seq] },
      { label: 'Five consecutive on-time replies after recovery',
        pass: post.length === 5 && post.every(event => event.status === 'ok' && event.latencyMs <= scenario.deadlineMs),
        events: post.map(event => event.seq) },
    );
  }
  for (const check of checks) check.events = check.events.filter(Number.isInteger);
  return {
    verdict: missing ? 'inconclusive' : checks.every(check => check.pass) ? 'pass' : 'fail',
    attempts: requests.length, completed: completed.length, misses: misses.length, expectedMisses: expected.size,
    timeouts: requests.filter(event => event.status === 'timeout').length,
    unavailable: requests.filter(event => event.status === 'unavailable').length,
    medianMs: percentile(latencies, 0.5), p95Ms: percentile(latencies, 0.95),
    maxMs: latencies.at(-1) ?? null, recoveryMs, checks,
  };
}
