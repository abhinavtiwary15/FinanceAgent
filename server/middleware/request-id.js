const { randomUUID } = require('node:crypto');

const VALID_REQUEST_ID = /^[A-Za-z0-9._:-]{1,64}$/;

function apiRequestContext(req, res, next) {
  const incoming = req.get('X-Request-Id');
  const requestId = typeof incoming === 'string' && VALID_REQUEST_ID.test(incoming) ? incoming : randomUUID();
  req.requestId = requestId;
  res.set('X-Request-Id', requestId);
  res.set('X-API-Version', '1');

  const originalJson = res.json.bind(res);
  res.json = body => {
    if (res.statusCode >= 400 && body && typeof body === 'object' && !Array.isArray(body) &&
        Object.hasOwn(body, 'error') && !Object.hasOwn(body, 'request_id')) {
      return originalJson({ ...body, request_id: requestId });
    }
    return originalJson(body);
  };

  return next();
}

module.exports = { apiRequestContext, VALID_REQUEST_ID };
