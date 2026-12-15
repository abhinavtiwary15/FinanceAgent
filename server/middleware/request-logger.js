const { performance } = require('node:perf_hooks');

const GSTIN_SEGMENT = /\b\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]\b/g;
const UUID_SEGMENT = /\b[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b/gi;
const HEX64_SEGMENT = /\b[a-f0-9]{64}\b/gi;

function safeRouteTemplate(req) {
  const base = typeof req.baseUrl === 'string' ? req.baseUrl : '';
  if (req.route?.path) {
    return `${base}${req.route.path === '/' && base ? '' : req.route.path}`;
  }
  const rawPath = typeof req.path === 'string' ? req.path : '/';
  return `${base}${rawPath}`
    .replace(GSTIN_SEGMENT, ':gstin')
    .replace(UUID_SEGMENT, ':id')
    .replace(HEX64_SEGMENT, ':hash');
}

function apiRequestLogger(req, res, next) {
  const startedAt = performance.now();

  res.on('finish', () => {
    const durationMs = Number((performance.now() - startedAt).toFixed(2));
    const status = res.statusCode;
    const entry = {
      ts: new Date().toISOString(),
      level: status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info',
      request_id: req.requestId || res.getHeader('X-Request-Id') || null,
      method: req.method,
      route: safeRouteTemplate(req),
      status,
      duration_ms: durationMs,
    };
    process.stdout.write(`${JSON.stringify(entry)}\n`);
  });

  return next();
}

module.exports = { apiRequestLogger, safeRouteTemplate };
