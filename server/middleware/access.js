const { getAuthConfig } = require('../config/env');
const { createRateLimiter } = require('./rate-limit');
const { resolveAuthProvider } = require('../auth/providers');

function createAccess(configArg, modeArg) {
  const hasExplicitArgs = arguments.length > 0;
  const authConfig = configArg && typeof configArg === 'object' ? configArg : hasExplicitArgs
    ? getAuthConfig({ AUTH_MODE: modeArg, ACCESS_USERS_JSON: configArg, REVOKED_TOKENS_SHA256: process.env.REVOKED_TOKENS_SHA256 })
    : getAuthConfig();
  const provider = resolveAuthProvider(authConfig);
  const { openMode } = authConfig;

  const limitOpenOrToken = createRateLimiter(240, 4096);
  const limitUnauthenticated = createRateLimiter(30, 4096);

  return (req, res, next) => {
    const route = req.path.toLowerCase().replace(/\/$/, '');
    if (route === '/health' && ['GET', 'HEAD'].includes(req.method)) return next();
    res.set('Cache-Control', 'no-store');
    const now = Date.now();
    const outcome = provider.authenticate(req, now);
    if (!outcome.ok) {
      if (limitUnauthenticated('ip:' + req.socket?.remoteAddress, res, 'Too many requests. Try again shortly.', now)) return;
      if (outcome.status === 401) res.set('WWW-Authenticate', 'Bearer');
      return res.status(outcome.status).json({ error: outcome.error, code: outcome.code });
    }
    const bucketKey = openMode
      ? 'open:' + (req.socket?.remoteAddress || 'unknown')
      : outcome.rateLimitKey;
    if (limitOpenOrToken(bucketKey, res, 'Too many requests. Try again shortly.', now)) return;
    if (route === '/cache-stats' && !outcome.user.admin) return forbidden(res);
    req.auth = outcome.user;
    req.namedFirm = outcome.namedFirm;
    req.caseMembers = outcome.caseMembers;
    return next();
  };
}

function forbidden(res) {
  return res.status(403).json({ error: 'Access to this resource is forbidden.', code: 'FORBIDDEN' });
}

module.exports = { createAccess, forbidden };
