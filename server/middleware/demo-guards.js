const fs = require('node:fs');
const path = require('node:path');
const { isDemoMode } = require('../config/env');

const demoMode = () => isDemoMode();

function tagDemoResponses(req, res, next) {
  if (!demoMode()) return next();
  res.set('X-DecisionForge-Source', 'demo');
  const json = res.json.bind(res);
  res.json = body => json(Array.isArray(body) ? { source: 'demo', data: body } : { ...body, source: 'demo' });
  next();
}

function rejectDemoWrites(req, res, next) {
  if (demoMode() && req.method === 'POST') {
    return res.status(403).json({ error: 'Changes are disabled in demo mode.', code: 'DEMO_READ_ONLY' });
  }
  return next();
}

function unavailable(res) {
  return res.status(503).json({
    error: 'BigQuery data is unavailable. Try again later.',
    code: 'DATA_SOURCE_UNAVAILABLE',
  });
}

function benchmark(req, res) {
  try {
    const file = path.resolve(__dirname, '../../data/benchmark_results.csv');
    const [header, ...lines] = fs.readFileSync(file, 'utf8').trim().split(/\r?\n/);
    const columns = header.trim().split(',');
    if (columns.slice(0, 3).join(',') !== 'Scale,Backend,Time (s)') throw new Error('Invalid benchmark CSV header');
    const rows = lines.filter(line => line.trim()).map(line => {
      const [scale, backend, seconds, provenance] = line.split(',');
      if (!/^\d+$/.test(scale) || Number(scale) < 1 || !['pandas', 'cudf'].includes(backend) ||
          !Number.isFinite(Number(seconds)) || Number(seconds) <= 0) {
        throw new Error('Invalid benchmark row');
      }
      return { Scale: Number(scale), Backend: backend, 'Time (s)': Number(seconds),
        provenance: provenance === 'pipeline-run' ? 'pipeline-run' : 'unverified' };
    });
    if (!rows.length) throw new Error('Empty benchmark CSV');
    return res.json(rows);
  } catch (error) {
    console.warn('[benchmark]', error.message);
    return res.status(503).json({ error: 'Benchmark unavailable.', code: 'BENCHMARK_UNAVAILABLE' });
  }
}

module.exports = { demoMode, tagDemoResponses, rejectDemoWrites, unavailable, benchmark };
