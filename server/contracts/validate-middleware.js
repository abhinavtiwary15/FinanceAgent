const schemas = require('./schemas.json');
const { validateSchema } = require('./validator');

function buildValidationError(config, fallbackMessage) {
  const body = { error: config?.message || fallbackMessage };
  if (config?.code) body.code = config.code;
  return body;
}

function validateRequest(routeDef) {
  const defs = schemas.$defs || {};
  return (req, res, next) => {
    if (routeDef.querySchema) {
      const normalizedQuery = { ...req.query };
      const check = validateSchema(routeDef.querySchema, normalizedQuery, defs);
      if (!check.valid) {
        return res.status(400).json(buildValidationError(routeDef.invalidQueryError, check.errors[0]?.message || 'Invalid query parameters.'));
      }
    }
    if (routeDef.bodySchema) {
      const bodyValue = req.body === undefined ? {} : req.body;
      const check = validateSchema(routeDef.bodySchema, bodyValue, defs);
      if (!check.valid) {
        return res.status(400).json(buildValidationError(routeDef.invalidBodyError, check.errors[0]?.message || 'Invalid request body.'));
      }
    }
    return next();
  };
}

module.exports = { validateRequest, schemas };
