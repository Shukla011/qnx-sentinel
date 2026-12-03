import express from 'express';
import { createServer } from 'node:http';
import { fileURLToPath } from 'node:url';
import { Server } from 'socket.io';
import { presets, validate } from './scenario.js';
import { startRun, findRun, cancelRun } from './runs.js';
import { stopTarget, target } from './target.js';

const app = express();
const server = createServer(app);
const io = new Server(server);
const port = Number(process.env.PORT || 4173);
app.disable('x-powered-by');
app.use('/api', (req, res, next) => {
  if (req.get('origin') && ![`http://127.0.0.1:${port}`, `http://localhost:${port}`].includes(req.get('origin')))
    return res.status(403).json({ error: 'Use the local dashboard.' });
  next();
}, express.json({ limit: '8kb' }));
app.get('/api/config', (_, res) => res.json({ target, presets }));
app.post('/api/runs', (req, res) => {
  let scenario;
  try { scenario = validate(req.body); }
  catch (error) { return res.status(400).json({ error: error.message }); }
  const result = startRun(scenario, (type, data) => io.emit(type, data));
  if (!result) return res.status(409).json({ error: 'A run is already active.' });
  res.status(202).json(result.report);
});
app.get('/api/runs/:id', async (req, res) => {
  const report = await findRun(req.params.id);
  if (!report) return res.status(404).json({ error: 'Run not found.' });
  res.json(report);
});
app.post('/api/runs/:id/cancel', (req, res) => {
  if (!cancelRun(req.params.id)) return res.status(409).json({ error: 'No active run matches this ID.' });
  res.status(202).json({ canceled: true });
});
app.get('/api/runs/:id/report', async (req, res) => {
  const report = await findRun(req.params.id);
  if (!report) return res.status(404).json({ error: 'Run not found.' });
  if (['queued', 'running'].includes(report.status)) return res.status(409).json({ error: 'Run still active.' });
  res.attachment(`sentinel-${report.id}.json`).json(report);
});
app.use(express.static(fileURLToPath(new URL('../dist', import.meta.url))));
app.use((error, _req, res, _next) => res.status(error.status || 500).json({ error: error.message }));
server.listen(port, '127.0.0.1', () => console.log(`QNX Sentinel at http://127.0.0.1:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => {
  stopTarget();
  io.close();
});
