const WINDOW = 60_000;

function createRateLimiter(limit, maxKeys = 4096) {
  let windowStart = 0;
  const counters = new Map();

  return function limitRequest(key, res, message = 'Too many requests. Try again shortly.', now = Date.now()) {
    if (now - windowStart >= WINDOW) {
      counters.clear();
      windowStart = now;
    }
    const count = (counters.get(key) || 0) + 1;
    if (count > limit || (!counters.has(key) && counters.size >= maxKeys)) {
      res.set('Retry-After', String(Math.max(1, Math.ceil((windowStart + WINDOW - now) / 1000))));
      res.status(429).json({ error: message, code: 'RATE_LIMITED' });
      return true;
    }
    counters.set(key, count);
    return false;
  };
}

module.exports = { createRateLimiter, WINDOW };
