const fs = require('node:fs');
const path = require('node:path');
const { OPEN_DEMO_TENANT, isOpenAuthMode } = require('./open-demo');
const { officeTransportConfig } = require('../auth/office-transport');

const ROOT = path.resolve(__dirname, '../..');

function isDemoMode(env = process.env) {
  return env.DEMO_MODE === 'true';
}

function isVercel(env = process.env) {
  return Boolean(env.VERCEL);
}

function getPythonExecutable(env = process.env) {
  return env.DECISIONFORGE_PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
}

function getGeminiKey(env = process.env) {
  if (String(env.AUTH_MODE || '').trim().toLowerCase() === 'office') return null;
  if (Object.hasOwn(env, 'GEMINI_API_KEY')) {
    return env.GEMINI_API_KEY?.trim() || null;
  }
  try {
    const envFile = path.join(ROOT, '.env.local');
    const key = /^[ \t]*GEMINI_API_KEY[ \t]*=[ \t]*([^\r\n]*)\r?$/m.exec(fs.readFileSync(envFile, 'utf8'))?.[1].trim();
    return key?.replace(/^(['"])(.*)\1$/, '$2') || null;
  } catch (error) {
    if (error.code !== 'ENOENT') console.warn('[gemini] key file unavailable');
    return null;
  }
}

function getGeminiModel(fallback = 'gemini-3.5-flash-lite', env = process.env) {
  return typeof env.GEMINI_MODEL === 'string' && env.GEMINI_MODEL.trim() ? env.GEMINI_MODEL.trim() : fallback;
}

function getPendingIntakeDays(env = process.env) {
  const raw = env.DECISIONFORGE_PENDING_INTAKE_DAYS;
  if (raw === undefined || String(raw).trim() === '') return 30;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 1) {
    throw new Error('DECISIONFORGE_PENDING_INTAKE_DAYS must be a positive integer.');
  }
  return parsed;
}

function getIntakeOrigin(env = process.env) {
  if (isVercel(env) || isDemoMode(env) || !env.DECISIONFORGE_INTAKE_ORIGIN) return null;
  const url = new URL(env.DECISIONFORGE_INTAKE_ORIGIN);
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) ||
      url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('DECISIONFORGE_INTAKE_ORIGIN must be an HTTPS origin or an HTTP loopback origin.');
  }
  return url.origin;
}

function getReviewRedisConfig(env = process.env) {
  const rawUrl = env.REVIEW_REDIS_REST_URL ? String(env.REVIEW_REDIS_REST_URL).trim() : '';
  const rawToken = env.REVIEW_REDIS_REST_TOKEN ? String(env.REVIEW_REDIS_REST_TOKEN).trim() : '';
  if (Boolean(rawUrl) !== Boolean(rawToken)) {
    throw new Error('REVIEW_REDIS_REST_URL and REVIEW_REDIS_REST_TOKEN must be configured together.');
  }
  const url = rawUrl ? new URL(rawUrl) : null;
  if (url && (url.protocol !== 'https:' || url.username || url.password ||
      url.search || url.hash || url.pathname !== '/')) {
    throw new Error('REVIEW_REDIS_REST_URL must be an HTTPS service origin.');
  }
  return { url, token: rawToken || null, configured: Boolean(url && rawToken) };
}

function getRevokedTokens(env = process.env) {
  const raw = env.REVOKED_TOKENS_SHA256;
  if (raw === undefined || String(raw).trim() === '') return [];
  const trimmed = String(raw).trim();
  const list = trimmed.startsWith('[')
    ? JSON.parse(trimmed)
    : trimmed.split(',').map(item => item.trim()).filter(Boolean);
  if (!Array.isArray(list) || list.some(item => typeof item !== 'string' || !/^[a-f0-9]{64}$/.test(item))) {
    throw new Error('REVOKED_TOKENS_SHA256 must contain 64-character lowercase hex SHA-256 digests.');
  }
  return [...new Set(list)];
}

function getAuthConfig(env = process.env) {
  const rawMode = String(env.AUTH_MODE || 'token').trim().toLowerCase();
  const openMode = ['firebase', 'office'].includes(rawMode) ? false : isOpenAuthMode(rawMode);
  const mode = openMode ? 'open' : (['firebase', 'office'].includes(rawMode) ? rawMode : 'token');
  const accessUsersJson = env.ACCESS_USERS_JSON;
  if (openMode && String(accessUsersJson || '').trim()) {
    throw new Error('Cannot start with both AUTH_MODE=open and ACCESS_USERS_JSON configured.');
  }
  if (mode === 'office') {
    const dataDir = env.DECISIONFORGE_DATA_DIR;
    const officeTenant = env.DECISIONFORGE_TENANT || 'local';
    const blocked = ['VERCEL', 'ACCESS_USERS_JSON', 'REVIEW_REDIS_REST_URL', 'REVIEW_REDIS_REST_TOKEN',
      'BIGQUERY_PROJECT_ID', 'BIGQUERY_CREDENTIALS', 'GEMINI_API_KEY', 'DECISIONFORGE_INTAKE_ORIGIN',
      'CORS_ORIGIN', 'DECISIONFORGE_CASE_DIR', 'DECISIONFORGE_IMPORT_DIR', 'DECISIONFORGE_REVIEW_DIR'];
    if (!dataDir || !path.isAbsolute(dataDir) || !/^[a-zA-Z0-9_-]{1,64}$/.test(officeTenant) ||
        isDemoMode(env) || blocked.some(key => env[key]) ||
        Object.keys(env).some(key => key.startsWith('CASE_GMAIL_') && env[key]) ||
        (env.DECISIONFORGE_BIND_HOST && env.DECISIONFORGE_BIND_HOST !== '127.0.0.1')) {
      throw new Error('Office mode requires an absolute data directory and a local-only host with demo, external providers and storage overrides disabled.');
    }
    return {
      mode, openMode: false, officeTenant, officeDatabase: path.join(dataDir, 'office-identity.sqlite'),
      officeTransport: officeTransportConfig(env),
    };
  }
  if (env.DECISIONFORGE_OFFICE_ORIGIN || env.DECISIONFORGE_OFFICE_CERT || env.DECISIONFORGE_OFFICE_KEY) {
    throw new Error('Office TLS settings require AUTH_MODE=office.');
  }
  return {
    mode,
    openMode,
    accessUsersJson,
    revokedTokens: getRevokedTokens(env),
  };
}

function getBigQueryConfig(env = process.env) {
  const project = (env.BIGQUERY_PROJECT_ID || '').trim();
  const dataset = env.BIGQUERY_DATASET || 'gst_notices';
  if ((project && !/^[A-Za-z0-9-]+$/.test(project)) || !/^[A-Za-z0-9_]+$/.test(dataset)) {
    throw new Error('Invalid BigQuery project or dataset identifier.');
  }
  const credentials = env.BIGQUERY_CREDENTIALS || '';
  const tableName = table => '`' + [project, dataset, table].join('.') + '`';
  return {
    project,
    dataset,
    credentials,
    tableName,
    rankedView: tableName('reconciliation_risk_ranked'),
  };
}

function getDirsConfig(env = process.env, fallbackDataDir = path.join(ROOT, 'data')) {
  const dataDir = env.DECISIONFORGE_DATA_DIR || fallbackDataDir;
  return {
    root: ROOT,
    dataDir,
    importDir: env.DECISIONFORGE_IMPORT_DIR || path.join(dataDir, 'local-imports'),
    caseDir: env.DECISIONFORGE_CASE_DIR || path.join(dataDir, 'local-cases'),
    reviewDir: env.DECISIONFORGE_REVIEW_DIR || path.join(dataDir, 'local-reviews'),
  };
}

function getRuntimeConfig(env = process.env) {
  const rawPort = env.PORT;
  const port = rawPort === undefined || rawPort === '' ? 3001 : Number(rawPort);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535.');
  }
  const bindHost = env.DECISIONFORGE_BIND_HOST || '127.0.0.1';
  const vercel = isVercel(env);
  const serveWeb = !vercel && env.DECISIONFORGE_SERVE_WEB === 'true';
  const webRoot = path.join(ROOT, 'dist');
  if (serveWeb && !fs.existsSync(path.join(webRoot, 'index.html'))) {
    throw new Error('The built frontend is missing. Run npm run build before serving the web app.');
  }
  return {
    port,
    bindHost,
    vercel,
    serveWeb,
    webRoot,
    corsOrigin: env.CORS_ORIGIN || false,
    revision: env.VERCEL_GIT_COMMIT_SHA || null,
    pythonExecutable: getPythonExecutable(env),
  };
}

function getMailboxEnv(env = process.env) {
  return {
    accessToken: env.CASE_GMAIL_ACCESS_TOKEN,
    refreshToken: env.CASE_GMAIL_REFRESH_TOKEN,
    clientId: env.CASE_GMAIL_OAUTH_CLIENT_ID,
    clientSecret: env.CASE_GMAIL_OAUTH_CLIENT_SECRET,
    tenant: env.CASE_GMAIL_TENANT,
    sender: env.CASE_GMAIL_SENDER,
    recipients: env.CASE_GMAIL_RECIPIENTS,
  };
}

function getScreenshotConfig(env = process.env) {
  return {
    token: env.DECISIONFORGE_SCREENSHOT_TOKEN || '',
    baseUrl: env.DECISIONFORGE_SCREENSHOT_URL || 'http://localhost:3000/',
    chromePath: env.CHROME_PATH || (process.platform === 'win32'
      ? 'C:/Program Files/Google/Chrome/Application/chrome.exe'
      : '/usr/bin/google-chrome'),
  };
}

function loadServerConfig(env = process.env) {
  const auth = getAuthConfig(env);
  const demoMode = isDemoMode(env);
  if (auth.openMode && demoMode) {
    throw new Error('Cannot start with both AUTH_MODE=open and DEMO_MODE=true.');
  }
  const bigquery = getBigQueryConfig(env);
  const dirs = getDirsConfig(env);
  const runtime = getRuntimeConfig(env);
  const reviewRedis = getReviewRedisConfig(env);
  const intakeOrigin = getIntakeOrigin(env);
  const pendingIntakeDays = getPendingIntakeDays(env);
  const tenant = auth.openMode ? OPEN_DEMO_TENANT : (env.DECISIONFORGE_TENANT || 'local');

  return {
    auth,
    demoMode,
    bigquery,
    dirs,
    runtime,
    reviewRedis,
    intakeOrigin,
    pendingIntakeDays,
    tenant,
  };
}

module.exports = {
  ROOT,
  isDemoMode,
  isVercel,
  getPythonExecutable,
  getGeminiKey,
  getGeminiModel,
  getPendingIntakeDays,
  getIntakeOrigin,
  getReviewRedisConfig,
  getAuthConfig,
  getBigQueryConfig,
  getDirsConfig,
  getRuntimeConfig,
  getMailboxEnv,
  getScreenshotConfig,
  loadServerConfig,
};
