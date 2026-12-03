import { presets } from './scenario.js';
import { startRun } from './runs.js';
import { stopTarget } from './target.js';

const repeats = Number(process.argv[2] || 5);
if (!Number.isInteger(repeats) || repeats < 1 || repeats > 20) throw new Error('Repeat count must be 1–20.');
try {
  for (const scenario of presets.filter(preset => preset.faultType !== 'baseline')) {
    for (let i = 1; i <= repeats; i++) {
      const report = await startRun(scenario).done;
      console.log(JSON.stringify({
        scenario: scenario.id, repeat: i, id: report.id, target: report.target, verdict: report.verdict,
        baseline: report.runs[0].metrics, fault: report.runs[1].metrics, error: report.error,
      }));
      if (report.verdict !== 'pass') process.exitCode = 1;
    }
  }
} finally { stopTarget(); }
