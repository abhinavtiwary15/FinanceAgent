const fs = require('node:fs');
const path = require('node:path');
const { mkdtempSync, rmSync } = require('node:fs');
const os = require('node:os');

const { ROUTE_DEFINITIONS } = require('../server/routes/registry');
const schemas = require('../server/contracts/schemas.json');

const SPEC_PATH = path.resolve(__dirname, '../docs/api/openapi.yaml');
const CLIENT_TYPES_PATH = path.resolve(__dirname, '../src/shared/api-types.d.ts');

const HTTP_REASONS = {
  200: 'OK',
  201: 'Created',
  202: 'Accepted',
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  409: 'Conflict',
  412: 'Precondition Failed',
  413: 'Payload Too Large',
  422: 'Unprocessable Content',
  429: 'Too Many Requests',
  503: 'Service Unavailable',
};

function rewriteRefs(node) {
  if (Array.isArray(node)) return node.map(rewriteRefs);
  if (!node || typeof node !== 'object') return node;
  const out = {};
  for (const [key, value] of Object.entries(node)) {
    if (key === 'nonEmptyTrimmed') continue;
    if (key === '$ref' && typeof value === 'string') {
      out.$ref = value.replace(/^#\/\$defs\//, '#/components/schemas/');
    } else {
      out[key] = rewriteRefs(value);
    }
  }
  return out;
}

function toOpenApiPath(def) {
  const raw = def.openapiPath || def.path;
  return raw.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
}

function buildOpenApiObject({ versioned = false } = {}) {
  const paths = {};
  const requiredSet = name => new Set(name || []);

  for (const def of ROUTE_DEFINITIONS) {
    if (def.optional) continue;
    const oapiPath = toOpenApiPath(def);
    if (!paths[oapiPath]) paths[oapiPath] = {};

    const parameters = [];
    for (const p of def.pathParams || []) {
      parameters.push({
        name: p.name,
        in: 'path',
        required: true,
        ...(p.description ? { description: p.description } : {}),
        schema: rewriteRefs(p.schema || { type: 'string' }),
      });
    }

    if (def.querySchema?.properties) {
      const reqFields = new Set([
        ...(def.querySchema.required || []),
        ...requiredSet(def.openapiRequiredQuery),
      ]);
      for (const [qName, qSchema] of Object.entries(def.querySchema.properties)) {
        parameters.push({
          name: qName,
          in: 'query',
          required: reqFields.has(qName),
          schema: rewriteRefs(qSchema),
        });
      }
    }

    const op = {
      operationId: def.id,
      tags: [def.domain],
      summary: def.summary,
    };

    if (def.auth === 'bearer' || def.auth === 'admin' || def.auth === 'open') {
      op.security = [{ bearerAuth: [] }];
    } else if (def.auth === 'intake') {
      op.security = [{ intakeAuth: [] }];
    } else {
      op.security = [];
    }

    if (parameters.length) op.parameters = parameters;

    if (def.multipart) {
      op.requestBody = {
        required: true,
        content: {
          'multipart/form-data': {
            schema: def.multipartSchema
              ? rewriteRefs(def.multipartSchema)
              : {
                  type: 'object',
                  required: ['file'],
                  properties: {
                    file: { type: 'string', format: 'binary' },
                  },
                },
          },
        },
      };
    } else if (def.bodySchema) {
      op.requestBody = {
        required: Array.isArray(def.bodySchema.required) && def.bodySchema.required.length > 0,
        content: {
          'application/json': {
            schema: rewriteRefs(def.bodySchema),
          },
        },
      };
    }

    op.responses = {};
    for (const [status, respSchema] of Object.entries(def.responses)) {
      op.responses[status] = {
        description: HTTP_REASONS[Number(status)] || `HTTP ${status}`,
        content: {
          [def.responseMediaTypes?.[status] || 'application/json']: {
            schema: rewriteRefs(respSchema),
          },
        },
      };
    }

    paths[oapiPath][def.method] = op;
  }

  return {
    openapi: '3.1.0',
    info: {
      title: 'FinAgent API',
      version: '1.0.0',
      description: 'GST Purchase Register vs GSTR-2B reconciliation, agent investigation, firm close board, scoped client intake, and signed close-pack API.',
    },
    servers: versioned
      ? [
          { url: '/api/v1', description: 'Canonical API v1 base path' },
          { url: '/api', description: 'Legacy unversioned v1 alias (deprecated)' },
        ]
      : [{ url: '/api', description: 'API v1 base path' }],
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'Firm or member bearer token (`Authorization: Bearer <token>`), omitted when `AUTH_MODE=open`.',
        },
        intakeAuth: {
          type: 'apiKey',
          in: 'header',
          name: 'Authorization',
          description: 'Scoped client intake upload token (`Authorization: Intake <token>`).',
        },
      },
      schemas: rewriteRefs(schemas.$defs),
    },
  };
}

function formatScalar(value) {
  if (value === null) return 'null';
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  if (/^$|^[-\s:#[\]{},&*!|>'"%@`?]|[:#[\]{}]|\s$|\n/.test(value) ||
      ['true', 'false', 'null', 'yes', 'no', 'on', 'off'].includes(value.toLowerCase()) ||
      /^-?\d+(?:\.\d+)?$/.test(value)) {
    return JSON.stringify(value);
  }
  return value;
}

function toYaml(value, indent = 0) {
  const pad = ' '.repeat(indent);
  if (Array.isArray(value)) {
    if (!value.length) return '[]';
    return value.map(item => {
      if (item && typeof item === 'object') {
        const rendered = toYaml(item, indent + 2);
        if (rendered.startsWith('{') || rendered === '[]') return `${pad}- ${rendered}`;
        return `${pad}- ${rendered.slice(indent + 2)}`;
      }
      return `${pad}- ${formatScalar(item)}`;
    }).join('\n');
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value).filter(([, v]) => v !== undefined);
    if (!entries.length) return '{}';
    return entries.map(([key, val]) => {
      const k = /^[A-Za-z0-9_.-]+$/.test(key) ? key : JSON.stringify(key);
      if (Array.isArray(val)) {
        if (!val.length) return `${pad}${k}: []`;
        return `${pad}${k}:\n${toYaml(val, indent + 2)}`;
      }
      if (val && typeof val === 'object') {
        const keys = Object.keys(val).filter(sub => val[sub] !== undefined);
        if (!keys.length) return `${pad}${k}: {}`;
        return `${pad}${k}:\n${toYaml(val, indent + 2)}`;
      }
      return `${pad}${k}: ${formatScalar(val)}`;
    }).join('\n');
  }
  return formatScalar(value);
}

function extractMountedRoutes() {
  const prevEnv = { ...process.env };
  const tmpDir = mkdtempSync(path.join(os.tmpdir(), 'finagent-contract-'));
  try {
    process.env.AUTH_MODE = 'open';
    process.env.DEMO_MODE = 'false';
    process.env.ACCESS_USERS_JSON = '';
    process.env.DECISIONFORGE_DATA_DIR = tmpDir;
    delete process.env.BIGQUERY_PROJECT_ID;

    const { createApp } = require('../server/app');
    const app = createApp({ skipAutoSeed: true });
    try {
      const mounted = app.locals.registeredRoutes || [];
      const routerStack = (app.router || app._router)?.stack || [];
      const prefixMounts = [];
      for (const layer of routerStack) {
        const matcher = layer?.matchers?.[0];
        let prefix = layer?.path || '';
        if (!prefix && typeof matcher === 'function') {
          for (const candidate of ['/api/v1/client-intake', '/api/client-intake', '/api/v1', '/api']) {
            const matched = matcher(candidate);
            if (matched && matched.path === candidate) {
              prefix = candidate;
              break;
            }
          }
        }
        const handleStack = layer?.handle?.stack;
        if (!Array.isArray(handleStack)) continue;
        for (const sub of handleStack) {
          if (!sub.route) continue;
          const routePath = sub.route.path;
          for (const method of Object.keys(sub.route.methods)) {
            if (!sub.route.methods[method]) continue;
            prefixMounts.push({ prefix, method: method.toUpperCase(), path: routePath });
          }
        }
      }
      return { mounted, prefixMounts };
    } finally {
      app.locals.close?.();
    }
  } finally {
    process.env = prevEnv;
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

function parseCommittedSpecRoutes(yamlText) {
  const ops = new Set();
  const servers = [];
  const lines = yamlText.split(/\r?\n/);
  let section = '';
  let currentPath = null;
  for (const line of lines) {
    if (/^[a-zA-Z]+:/.test(line)) {
      section = line.split(':')[0];
      currentPath = null;
      continue;
    }
    if (section === 'servers') {
      const m = /^\s*-\s+url:\s+(.+)$/.exec(line);
      if (m) servers.push(m[1].trim().replace(/^["']|["']$/g, ''));
    } else if (section === 'paths') {
      const pathMatch = /^ {2}(\/[^:\s]+|"(?:[^"\\]|\\.)+"):$/.exec(line);
      if (pathMatch) {
        currentPath = pathMatch[1].replace(/^"|"$/g, '');
        continue;
      }
      const methodMatch = /^ {4}(get|post|put|patch|delete):$/.exec(line);
      if (methodMatch && currentPath) {
        ops.add(`${methodMatch[1].toUpperCase()} ${currentPath}`);
      }
    }
  }
  return { servers, ops };
}

function buildSpecYaml() {
  const hasV1 = (() => {
    const appSource = fs.readFileSync(path.resolve(__dirname, '../server/app.js'), 'utf8');
    return appSource.includes("'/api/v1'");
  })();
  const doc = buildOpenApiObject({ versioned: hasV1 });
  return '# Generated from server/routes/registry.js — do not edit by hand; run npm run contract:build\n' + toYaml(doc) + '\n';
}

function schemaToTsType(node) {
  if (!node || typeof node !== 'object') return 'unknown';
  if (typeof node.$ref === 'string') {
    const name = node.$ref.split('/').pop();
    return name || 'unknown';
  }
  if (Array.isArray(node.enum)) {
    return node.enum.map(v => JSON.stringify(v)).join(' | ');
  }
  if (Array.isArray(node.type)) {
    return node.type.map(t => schemaToTsType({ ...node, type: t })).join(' | ');
  }
  if (node.type === 'array') {
    const inner = node.items ? schemaToTsType(node.items) : 'unknown';
    return `Array<${inner}>`;
  }
  if (node.type === 'object') {
    if (!node.properties || !Object.keys(node.properties).length) {
      return 'Record<string, unknown>';
    }
    const reqSet = new Set(node.required || []);
    const fields = Object.entries(node.properties).map(([key, prop]) => {
      const opt = reqSet.has(key) ? '' : '?';
      const propKey = /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(key) ? key : JSON.stringify(key);
      return `  ${propKey}${opt}: ${schemaToTsType(prop)};`;
    });
    return `{\n${fields.join('\n')}\n}`;
  }
  if (node.type === 'integer' || node.type === 'number') return 'number';
  if (node.type === 'boolean') return 'boolean';
  if (node.type === 'string') return 'string';
  if (node.type === 'null') return 'null';
  return 'unknown';
}

function buildClientTypesTs() {
  const doc = buildOpenApiObject({ versioned: true });
  const lines = [
    '// Generated from docs/api/openapi.yaml via scripts/contracts.cjs — do not edit by hand.',
    '',
    'export interface ApiResult<T = unknown> {',
    '  data: T | null;',
    '  error: string | null;',
    '  source?: string | null;',
    '  status?: number;',
    '  code?: string;',
    '  retryAfter?: number;',
    '  aborted?: boolean;',
    '  coverage?: string;',
    '}',
    '',
  ];
  for (const [name, schema] of Object.entries(doc.components.schemas || {})) {
    const ts = schemaToTsType(schema);
    if (ts.startsWith('{')) {
      lines.push(`export interface ${name} ${ts}`, '');
    } else {
      lines.push(`export type ${name} = ${ts};`, '');
    }
  }
  return lines.join('\n');
}

function runCheck() {
  if (!fs.existsSync(SPEC_PATH)) {
    throw new Error(`Missing ${path.relative(process.cwd(), SPEC_PATH)}. Run npm run contract:build.`);
  }
  const committed = fs.readFileSync(SPEC_PATH, 'utf8');
  const expected = buildSpecYaml();
  const norm = s => s.replace(/\r\n/g, '\n');
  if (norm(committed) !== norm(expected)) {
    throw new Error('docs/api/openapi.yaml is out of date with server/routes/registry.js. Run npm run contract:build.');
  }
  if (fs.existsSync(CLIENT_TYPES_PATH)) {
    const committedTypes = fs.readFileSync(CLIENT_TYPES_PATH, 'utf8');
    const expectedTypes = buildClientTypesTs();
    if (norm(committedTypes) !== norm(expectedTypes)) {
      throw new Error('src/shared/api-types.d.ts is out of date with docs/api/openapi.yaml. Run npm run contract:build.');
    }
  }

  const { mounted, prefixMounts } = extractMountedRoutes();
  const { ops, servers } = parseCommittedSpecRoutes(committed);

  const mountedSet = new Set(mounted.filter(r => !r.optional).map(r => `${r.method} ${r.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`));

  for (const op of mountedSet) {
    if (!ops.has(op)) {
      throw new Error(`Mounted route missing from OpenAPI spec: ${op}`);
    }
  }
  for (const op of ops) {
    if (!mountedSet.has(op)) {
      throw new Error(`OpenAPI spec lists unmounted route: ${op}`);
    }
  }

  if (!prefixMounts.length) {
    throw new Error('Failed to inspect mounted Express router stack.');
  }

  // Verify every non-optional mounted route appears on every configured server mount (/api, /api/v1)
  const expectedPrefixes = servers.map(s => s.replace(/\/$/, ''));
  for (const base of expectedPrefixes) {
    const mountedAtBase = new Set();
    for (const pm of prefixMounts) {
      if (pm.prefix === base) {
        mountedAtBase.add(`${pm.method} ${pm.path.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`);
      } else if (pm.prefix === `${base}/client-intake`) {
        const sub = pm.path === '/' ? '/client-intake' : `/client-intake${pm.path}`;
        mountedAtBase.add(`${pm.method} ${sub.replace(/:([A-Za-z0-9_]+)/g, '{$1}')}`);
      }
    }
    for (const op of ops) {
      if (!mountedAtBase.has(op)) {
        throw new Error(`OpenAPI operation ${op} is not mounted under Express prefix ${base}`);
      }
    }
  }

  console.log(`Contract check passed: ${ops.size} OpenAPI 3.1 operations match ${expectedPrefixes.join(' & ')}.`);
}

function main() {
  const mode = process.argv[2] || 'check';
  if (mode === 'build') {
    const yaml = buildSpecYaml();
    fs.mkdirSync(path.dirname(SPEC_PATH), { recursive: true });
    fs.writeFileSync(SPEC_PATH, yaml, 'utf8');
    fs.mkdirSync(path.dirname(CLIENT_TYPES_PATH), { recursive: true });
    fs.writeFileSync(CLIENT_TYPES_PATH, buildClientTypesTs(), 'utf8');
    console.log(`Generated ${path.relative(process.cwd(), SPEC_PATH)} and ${path.relative(process.cwd(), CLIENT_TYPES_PATH)}`);
    return;
  }
  if (mode === 'types') {
    fs.mkdirSync(path.dirname(CLIENT_TYPES_PATH), { recursive: true });
    fs.writeFileSync(CLIENT_TYPES_PATH, buildClientTypesTs(), 'utf8');
    console.log(`Generated ${path.relative(process.cwd(), CLIENT_TYPES_PATH)}`);
    return;
  }
  if (mode === 'check') {
    runCheck();
    return;
  }
  throw new Error(`Unknown subcommand: ${mode}`);
}

if (require.main === module) main();

module.exports = { buildOpenApiObject, buildSpecYaml, buildClientTypesTs, runCheck };
