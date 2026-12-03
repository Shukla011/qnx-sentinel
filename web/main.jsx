import React, { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { io } from 'socket.io-client';
import {
  ResponsiveContainer, ComposedChart, CartesianGrid, XAxis, YAxis, Tooltip,
  Line, Scatter, ReferenceLine, ReferenceArea,
} from 'recharts';
import './style.css';

const names = { crash: 'Service crash', delay: 'Delayed reply', baseline: 'Baseline only' };
const descriptions = {
  crash: 'Stop the owned robot service, then restart and reconnect.',
  delay: 'Hold selected replies beyond the request deadline.',
  baseline: 'Measure normal request timing with faults disabled.',
};
const fields = [
  ['deadlineMs', 'Deadline', 5, 249], ['recoveryBudgetMs', 'Recovery budget', 50, 2000],
  ['periodMs', 'Request period', 40, 250], ['startAfterMs', 'Fault starts at', 100, 900],
  ['durationMs', 'Fault duration', 100, 900], ['seed', 'Scenario seed', 0, 999999],
];
const important = new Set(['fault_started', 'fault_ended', 'service_exit', 'service_ready',
  'deadline_missed', 'safe_state', 'recovered', 'run_finished']);
const eventNames = {
  fault_started: 'Fault injected', fault_ended: 'Fault ended', service_exit: 'Service exited',
  service_ready: 'Service ready', deadline_missed: 'Deadline missed', safe_state: 'Safe state',
  recovered: 'First on-time reply', run_finished: 'Run finished',
};
const relative = (start, event) => Number(BigInt(event.guestMonoNs) - BigInt(start.guestMonoNs)) / 1e6;
const format = (value, unit = '') => value == null ? '—' : `${Number.isInteger(value) ? value : value.toFixed(1)}${unit}`;
const finished = report => report && !['running', 'queued'].includes(report.status);

async function api(path, options) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error);
  return data;
}

function latencySeries(run) {
  if (!run?.events.length) return [];
  return run.events.filter(event => event.type === 'request_completed').map(event => ({
    t: relative(run.events[0], event),
    reply: event.status === 'ok' ? event.latencyMs : null,
    miss: event.status !== 'ok' || event.latencyMs > run.scenario.deadlineMs
      ? Math.max(run.scenario.deadlineMs, event.latencyMs) : null,
    status: event.status,
  }));
}

function Timeline({ report, scenario }) {
  const baseline = report?.runs[0];
  const fault = report?.runs[1];
  const start = fault?.events[0];
  const at = type => {
    const event = fault?.events.find(item => item.type === type);
    return event ? relative(start, event) : null;
  };
  const observedStart = at('fault_started');
  const observedEnd = at('fault_ended');
  const recovery = at('recovered');
  const limit = report?.scenario.deadlineMs ?? scenario?.deadlineMs ?? 50;
  const baselineData = latencySeries(baseline);
  const faultData = latencySeries(fault);
  const plot = [...baselineData, ...faultData].sort((a, b) => a.t - b.t);
  return <section className="panel chart-panel" aria-labelledby="timeline">
    <div className="panel-head"><div><h2 id="timeline">IPC latency timeline</h2><p>Request latency measured on the target</p></div>
      <div className="legend"><span><i className="teal" />Baseline</span><span><i className="orange" />Fault run</span><span><i className="red" />Miss</span></div>
    </div>
    <div className="chart">
      <ResponsiveContainer width="100%" height="100%">
        <ComposedChart data={plot} margin={{ top: 16, right: 24, left: 4, bottom: 16 }}>
          <CartesianGrid stroke="#293237" vertical={false} />
          <XAxis type="number" dataKey="t" domain={[0, 'dataMax + 30']} tickCount={7} stroke="#9daaae"
            tickFormatter={n => `${(n / 1000).toFixed(1)}s`} axisLine={false} tickLine={false} />
          <YAxis width={59} domain={[0, max => Math.max(max * 1.18, limit * 1.35)]} stroke="#9daaae"
            tickFormatter={n => `${n} ms`} axisLine={false} tickLine={false} />
          <Tooltip contentStyle={{ background: '#151d21', border: '1px solid #3b494f' }}
            labelFormatter={n => `+${format(n, ' ms')}`} formatter={(value, name) => [format(value, ' ms'), name]} />
          {observedStart != null && <ReferenceArea x1={observedStart} x2={observedEnd ?? Math.max(observedStart, plot.at(-1)?.t ?? 0)}
            fill="#ee9459" fillOpacity={0.18} />}
          <ReferenceLine y={limit} stroke="#e1a879" strokeDasharray="5 5" label={{ value: 'deadline', fill: '#e1a879', position: 'insideTopRight' }} />
          {recovery != null && <ReferenceLine x={recovery} stroke="#91e9c9" strokeDasharray="3 4" />}
          <Line name="Baseline" data={baselineData} dataKey="reply" stroke="#80e7cf" strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
          <Line name="Fault run" data={faultData} dataKey="reply" stroke="#f9a66f" strokeWidth={2} dot={{ r: 2 }} isAnimationActive={false} />
          <Scatter name="Deadline miss" dataKey="miss" fill="#ff7676" isAnimationActive={false} />
        </ComposedChart>
      </ResponsiveContainer>
      {!plot.length && <div className="chart-empty">Run a scenario to record the baseline and fault timeline.</div>}
    </div>
    <div className="chart-foot"><span>Elapsed from each run’s start</span><span>{observedStart == null ? 'Shaded region marks the observed fault window' : 'Shaded region · observed fault window'}</span></div>
  </section>;
}

function Results({ report }) {
  const baseline = report?.runs[0]?.metrics;
  const fault = report?.runs[1]?.metrics;
  const current = fault ?? baseline;
  const rows = [
    ['Requests completed', 'completed'], ['Deadline misses', 'misses'], ['Expected misses', 'expectedMisses'],
    ['IPC timeouts', 'timeouts'], ['Service unavailable', 'unavailable'], ['Median latency', 'medianMs', ' ms'],
    ['p95 latency', 'p95Ms', ' ms'], ['Max latency', 'maxMs', ' ms'], ['Recovery', 'recoveryMs', ' ms'],
  ];
  return <section className="panel results" aria-labelledby="comparison">
    <div className="panel-head"><div><h2 id="comparison">Run comparison</h2><p>Successful replies contribute to latency percentiles</p></div></div>
    <div className="result-content">
      <table><thead><tr><th scope="col">Metric</th><th scope="col">Baseline</th><th scope="col">Fault</th></tr></thead>
        <tbody>{rows.map(([label, key, unit]) => <tr key={key}><th scope="row">{label}</th>
          <td>{format(baseline?.[key], unit)}</td><td>{format(fault?.[key], unit)}</td></tr>)}</tbody>
      </table>
      <div className="assertions"><h3>Assertions</h3>
        {!current && <p>Results appear when a run completes.</p>}
        {current?.checks.map(check => <div key={check.label} className="assertion">
          <span className={check.pass ? 'pass' : 'fail'} aria-label={check.pass ? 'Pass' : 'Fail'}>{check.pass ? '✓' : '×'}</span>
          <div>{check.label}{check.events.length > 0 && <small>Events {check.events.map(number => `#${number}`).join(', ')}</small>}</div>
        </div>)}
      </div>
    </div>
  </section>;
}

function EventLog({ report }) {
  const [lane, setLane] = useState('fault');
  const selected = report?.runs.find(run => run.label === lane) ?? report?.runs[0];
  const events = selected?.events.filter(event => important.has(event.type)).toReversed() ?? [];
  return <section className="panel log" aria-labelledby="events">
    <div className="panel-head"><div><h2 id="events">Event log</h2><p>Latest target events first</p></div>
      <select aria-label="Event run" value={selected?.label ?? lane} onChange={event => setLane(event.target.value)}>
        <option value="baseline">Baseline</option><option value="fault" disabled={!report?.runs[1]}>Fault run</option>
      </select></div>
    <div className="log-body">
      {!events.length && <p>Waiting for run events.</p>}
      {events.map(event => <div key={event.seq} className="event">
        <span>#{event.seq}</span><span>+{format(relative(selected.events[0], event), ' ms')}</span>
        <strong>{eventNames[event.type]}</strong><span>{event.status.replaceAll('_', ' ')}</span>
      </div>)}
    </div>
  </section>;
}

function App() {
  const [config, setConfig] = useState(null);
  const [scenario, setScenario] = useState(null);
  const [report, setReport] = useState(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [stream, setStream] = useState(false);
  const busy = pending || (report && !finished(report));
  const selectedId = report?.id;
  useEffect(() => {
    api('/api/config').then(data => { setConfig(data); setScenario(data.presets[0]); }).catch(e => setError(e.message));
  }, []);
  useEffect(() => {
    const socket = io();
    socket.on('connect', () => setStream(true));
    socket.on('disconnect', () => setStream(false));
    socket.on('run:event', ({ reportId, lane, event }) => {
      setReport(current => {
        if (!current || current.id !== reportId || finished(current)) return current;
        return { ...current, runs: current.runs.map(run => run.label === lane && event.seq > (run.events.at(-1)?.seq ?? 0)
          ? { ...run, events: [...run.events, event] } : run) };
      });
    });
    socket.on('run:finished', ({ reportId, report: payload }) => setReport(current => current?.id === reportId ? payload : current));
    return () => socket.disconnect();
  }, []);
  useEffect(() => {
    if (!selectedId || !busy) return;
    const timer = setInterval(() => {
      api(`/api/runs/${selectedId}`).then(snapshot => setReport(current => {
        if (current?.id !== selectedId || finished(current)) return current;
        if (finished(snapshot)) return snapshot;
        return { ...snapshot, runs: snapshot.runs.map((run, index) =>
          run.events.length >= current.runs[index].events.length ? run : current.runs[index]) };
      })).catch(() => {});
    }, 600);
    return () => clearInterval(timer);
  }, [busy, selectedId]);
  async function run(event) {
    event.preventDefault();
    setError('');
    setPending(true);
    try {
      const result = await api('/api/runs', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.fromEntries(Object.entries(scenario).map(([key, value]) =>
          [key, fields.some(([field]) => field === key) ? Number(value) : value]))) });
      setReport(result);
    } catch (e) { setError(e.message); }
    finally { setPending(false); }
  }
  async function cancel() {
    try { await api(`/api/runs/${selectedId}/cancel`, { method: 'POST' }); }
    catch (e) { setError(e.message); }
  }
  const metrics = report?.runs.at(-1)?.metrics;
  const target = config?.target;
  return <>
    <header className="top"><div className="shell top-inner">
      <div className="brand"><span className="mark" aria-hidden="true">⌁</span> QNX <strong>Sentinel</strong></div>
      <div className="target"><i className={stream ? 'teal' : 'orange'} /><span>{target?.mode === 'qnx' ? 'QNX target' : 'Portable target'}</span>
        <small>{target?.system ?? 'Connecting'}</small></div>
    </div></header>
    <main className="shell">
      <div className="heading"><div><div className="eyebrow">RESILIENCE LAB</div><h1>Break it before the real world does.</h1>
        <p>Measure how a simulated robot controller responds to a service failure.</p></div>
        {finished(report) && <a className="button secondary" href={`/api/runs/${report.id}/report`}>↓ Export evidence</a>}
      </div>
      {target?.mode === 'portable' && <div className="notice">Portable POSIX demo <span>Timings come from this host. QNX validation requires a QNX 8.0 guest.</span></div>}
      {(error || report?.error) && <div className="notice error" role="alert">{error || report.error}</div>}
      <div className="workspace">
        <aside>
          <form className="panel scenario" onSubmit={run}>
            <div className="panel-head"><div><h2>Scenario</h2><p>Configure one controlled test</p></div></div>
            <fieldset disabled={!!busy || !scenario}>
              <legend className="sr-only">Fault and timing parameters</legend>
              <div className="choices">
                {config?.presets.map(preset => <label key={preset.id} className={scenario?.id === preset.id ? 'choice selected' : 'choice'}>
                  <input type="radio" name="scenario" checked={scenario?.id === preset.id} onChange={() => setScenario(preset)} />
                  <span><strong>{names[preset.faultType]}</strong><small>{descriptions[preset.faultType]}</small></span>
                </label>)}
              </div>
              <div className="fields">{fields.map(([key, label, min, max]) => <label key={key}>{label}
                <span><input type="number" required min={min} max={max} value={scenario?.[key] ?? ''}
                  onChange={event => setScenario({ ...scenario, [key]: event.target.value })} />
                  {key !== 'seed' && <small>ms</small>}</span>
              </label>)}</div>
              <button className="button primary" type="submit">{scenario?.faultType === 'baseline' ? 'Run baseline' : 'Run baseline + fault'} <span>→</span></button>
            </fieldset>
            {busy && selectedId && <button type="button" className="button secondary cancel" onClick={cancel}>Cancel run</button>}
          </form>
        </aside>
        <div className="right">
          <div className="metrics" aria-live="polite">
            <div className="metric"><span>Run verdict</span><strong className={report?.verdict}>{busy ? 'Running' : report?.verdict ?? 'Ready'}</strong><small>{report?.status ?? 'Awaiting scenario'}</small></div>
            <div className="metric"><span>p95 latency</span><strong>{format(metrics?.p95Ms, ' ms')}</strong><small>Successful replies</small></div>
            <div className="metric"><span>Deadline misses</span><strong>{format(metrics?.misses)}</strong><small>{metrics ? `${metrics.expectedMisses} during fault` : 'Includes failed replies'}</small></div>
            <div className="metric"><span>Recovery time</span><strong>{format(metrics?.recoveryMs, ' ms')}</strong><small>{report?.scenario.recoveryBudgetMs ?? scenario?.recoveryBudgetMs ?? 500} ms budget</small></div>
          </div>
          <Timeline report={report} scenario={scenario} />
          <Results report={report} />
          <EventLog report={report} />
        </div>
      </div>
    </main>
  </>;
}

createRoot(document.getElementById('root')).render(<App />);
