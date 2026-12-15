const GSTIN_PATTERN = /^(0[1-9]|[12][0-9]|3[0-7])[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const HEX64_PATTERN = /^[a-f0-9]{64}$/;
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const DATE_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/;
const EMAIL_PATTERN = /^[a-z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;

function resolveSchema(schema, defs = {}) {
  if (!schema || typeof schema !== 'object') return schema;
  if (typeof schema.$ref === 'string') {
    const match = /^#\/(?:\$defs|components\/schemas)\/([^/]+)$/.exec(schema.$ref);
    if (match && Object.hasOwn(defs, match[1])) {
      const { $ref: _ignored, ...rest } = schema;
      return Object.keys(rest).length ? { ...resolveSchema(defs[match[1]], defs), ...rest } : resolveSchema(defs[match[1]], defs);
    }
  }
  return schema;
}

function checkType(value, expected) {
  if (Array.isArray(expected)) return expected.some(item => checkType(value, item));
  if (expected === 'null') return value === null;
  if (expected === 'array') return Array.isArray(value);
  if (expected === 'object') return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
  if (expected === 'integer') return typeof value === 'number' && Number.isSafeInteger(value);
  if (expected === 'number') return typeof value === 'number' && Number.isFinite(value);
  return typeof value === expected;
}

function checkFormat(value, format) {
  if (typeof value !== 'string') return true;
  switch (format) {
    case 'gstin':
      return GSTIN_PATTERN.test(value);
    case 'hex64':
      return HEX64_PATTERN.test(value);
    case 'uuid':
      return UUID_PATTERN.test(value);
    case 'date': {
      if (!DATE_PATTERN.test(value)) return false;
      const ms = Date.parse(value + 'T00:00:00.000Z');
      return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
    }
    case 'date-time': {
      if (!DATE_TIME_PATTERN.test(value)) return false;
      const ms = Date.parse(value);
      return Number.isFinite(ms);
    }
    case 'email':
      return value.length <= 254 && EMAIL_PATTERN.test(value);
    default:
      return true;
  }
}

function validateNode(rawSchema, value, defs, path, errors) {
  const schema = resolveSchema(rawSchema, defs);
  if (!schema || typeof schema !== 'object') return;

  if (Array.isArray(schema.anyOf)) {
    const matched = schema.anyOf.some(branch => {
      const branchErrors = [];
      validateNode(branch, value, defs, path, branchErrors);
      return branchErrors.length === 0;
    });
    if (!matched) errors.push({ path, message: `${path} does not match any allowed schema.` });
    return;
  }

  if (Array.isArray(schema.oneOf)) {
    let matches = 0;
    for (const branch of schema.oneOf) {
      const branchErrors = [];
      validateNode(branch, value, defs, path, branchErrors);
      if (branchErrors.length === 0) matches++;
    }
    if (matches !== 1) errors.push({ path, message: `${path} does not match an allowed schema.` });
    return;
  }

  if (Array.isArray(schema.allOf)) {
    for (const branch of schema.allOf) {
      validateNode(branch, value, defs, path, errors);
    }
  }

  if (schema.nullable && value === null) return;

  if (schema.type && !checkType(value, schema.type)) {
    errors.push({ path, message: `${path} must be of type ${Array.isArray(schema.type) ? schema.type.join(' | ') : schema.type}.` });
    return;
  }

  if (Object.hasOwn(schema, 'const') && value !== schema.const) {
    errors.push({ path, message: `${path} must equal ${JSON.stringify(schema.const)}.` });
    return;
  }

  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) {
    errors.push({ path, message: `Invalid ${path === 'root' ? 'value' : path.split('.').pop()}.` });
    return;
  }

  if (typeof value === 'string') {
    if (schema.minLength !== undefined && value.length < schema.minLength) {
      errors.push({ path, message: `${path} must have at least ${schema.minLength} characters.` });
    }
    if (schema.maxLength !== undefined && value.length > schema.maxLength) {
      errors.push({ path, message: `${path} must have at most ${schema.maxLength} characters.` });
    }
    if (schema.pattern) {
      const re = new RegExp(schema.pattern, schema.patternFlags || '');
      if (!re.test(value)) {
        errors.push({ path, message: `${path} does not match required pattern.` });
      }
    }
    if (schema.format && !checkFormat(value, schema.format)) {
      errors.push({ path, message: `${path} must be a valid ${schema.format}.` });
    }
    if (schema.nonEmptyTrimmed && !value.trim()) {
      errors.push({ path, message: `${path} cannot be blank.` });
    }
  }

  if (typeof value === 'number') {
    if (schema.minimum !== undefined && value < schema.minimum) {
      errors.push({ path, message: `${path} must be at least ${schema.minimum}.` });
    }
    if (schema.maximum !== undefined && value > schema.maximum) {
      errors.push({ path, message: `${path} must be at most ${schema.maximum}.` });
    }
  }

  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) {
      errors.push({ path, message: `${path} must contain at least ${schema.minItems} items.` });
    }
    if (schema.maxItems !== undefined && value.length > schema.maxItems) {
      errors.push({ path, message: `${path} must contain at most ${schema.maxItems} items.` });
    }
    if (schema.uniqueItems) {
      const seen = new Set(value.map(item => JSON.stringify(item)));
      if (seen.size !== value.length) {
        errors.push({ path, message: `${path} must not contain duplicate items.` });
      }
    }
    if (schema.items) {
      value.forEach((item, index) => validateNode(schema.items, item, defs, `${path}[${index}]`, errors));
    }
  }

  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const props = schema.properties || {};
    if (Array.isArray(schema.required)) {
      for (const reqKey of schema.required) {
        if (!Object.hasOwn(value, reqKey) || value[reqKey] === undefined) {
          errors.push({ path: `${path}.${reqKey}`, message: `${reqKey} is required.` });
        }
      }
    }
    for (const [key, propValue] of Object.entries(value)) {
      if (propValue === undefined) continue;
      if (Object.hasOwn(props, key)) {
        validateNode(props[key], propValue, defs, `${path}.${key}`, errors);
      } else if (schema.additionalProperties === false) {
        errors.push({ path: `${path}.${key}`, message: `Unexpected field: ${key}.` });
      } else if (schema.additionalProperties && typeof schema.additionalProperties === 'object') {
        validateNode(schema.additionalProperties, propValue, defs, `${path}.${key}`, errors);
      }
    }
  }
}

function validateSchema(schema, value, defs = {}) {
  const errors = [];
  validateNode(schema, value, defs, 'root', errors);
  return { valid: errors.length === 0, errors };
}

module.exports = {
  validateSchema,
  resolveSchema,
  GSTIN_PATTERN,
  HEX64_PATTERN,
  UUID_PATTERN,
};
