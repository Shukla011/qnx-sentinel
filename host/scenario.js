import { readFileSync } from 'node:fs';

const limits = {
  startAfterMs: [100, 900], durationMs: [100, 900], periodMs: [40, 250],
  deadlineMs: [5, 249], recoveryBudgetMs: [50, 2000], seed: [0, 999999],
};

export function validate(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Enter a scenario object.');
  if (typeof value.id !== 'string' || !/^[a-z0-9-]{1,40}$/.test(value.id)) throw new Error('Invalid scenario ID.');
  if (!['baseline', 'crash', 'delay'].includes(value.faultType)) throw new Error('Unknown fault type.');
  const scenario = { id: value.id, faultType: value.faultType };
  for (const [field, [min, max]] of Object.entries(limits)) {
    if (!Number.isInteger(value[field]) || value[field] < min || value[field] > max)
      throw new Error(`${field} must be an integer from ${min} to ${max}.`);
    scenario[field] = value[field];
  }
  if (scenario.deadlineMs >= scenario.periodMs) throw new Error('Deadline must be shorter than period.');
  return scenario;
}

export const presets = ['service-crash', 'delayed-reply', 'baseline'].map(
  id => validate(JSON.parse(readFileSync(new URL(`../scenarios/${id}.json`, import.meta.url)))),
);
