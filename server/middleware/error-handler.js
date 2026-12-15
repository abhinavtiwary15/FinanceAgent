function errorHandler(error, req, res, next) {
  if (res.headersSent) return next(error);
  const status = [400, 413, 415].includes(error.status) ? error.status : 500;
  return res.status(status).json({ error: status === 500 ? 'Internal server error.' : 'Invalid request body.' });
}

function apiNotFound(_req, res) {
  return res.status(404).json({ error: 'API route not found.' });
}

module.exports = { errorHandler, apiNotFound };
