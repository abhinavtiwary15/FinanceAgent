const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const { isIPv4 } = require('node:net');
const { GeminiError } = require('../provider-error');

const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434';
const MAX_RESPONSE_BYTES = 32 * 1024;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isLoopbackHost(hostname) {
  const host = String(hostname || '').toLowerCase();
  if (LOOPBACK_HOSTS.has(host)) return true;
  return isIPv4(host) && host.startsWith('127.');
}

function resolveOllamaOrigin(rawUrl = process.env.FINAGENT_OLLAMA_URL || DEFAULT_OLLAMA_URL, allowlistRaw = process.env.FINAGENT_OLLAMA_ALLOWLIST || '') {
  let url;
  try {
    url = new URL(String(rawUrl || DEFAULT_OLLAMA_URL).trim());
  } catch {
    throw new GeminiError('invalid_ollama_url');
  }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new GeminiError('invalid_ollama_url');
  }
  if (!isLoopbackHost(url.hostname)) {
    const allowed = String(allowlistRaw).split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
    const originLower = url.origin.toLowerCase();
    const hostLower = url.hostname.toLowerCase();
    if (!allowed.includes(originLower) && !allowed.includes(hostLower)) {
      throw new GeminiError('non_loopback_ollama_denied');
    }
  }
  return url.origin;
}

async function readBounded(response, controller) {
  if (!response.body || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    controller.abort();
    throw new GeminiError('response_size');
  }
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_RESPONSE_BYTES) {
        controller.abort();
        void reader.cancel().catch(() => {});
        throw new GeminiError('response_size');
      }
      chunks.push(value);
    }
    return Buffer.concat(chunks, size).toString('utf8');
  } finally {
    reader.releaseLock();
  }
}

async function requestOllama(endpoint, { method = 'GET', body, baseUrl, allowlist, timeoutMs = 8000, send = (u, o) => fetch(u, o) } = {}) {
  const origin = resolveOllamaOrigin(baseUrl, allowlist);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const response = await send(`${origin}${endpoint}`, {
      method,
      headers: body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: controller.signal,
    });
    const raw = await readBounded(response, controller);
    if (!response.ok) throw new GeminiError('provider_http', response.status);
    try {
      return JSON.parse(raw);
    } catch {
      throw new GeminiError('invalid_structure');
    }
  } catch (error) {
    if (error instanceof GeminiError) throw error;
    if (error?.name === 'AbortError') throw new GeminiError('timeout');
    throw new GeminiError('transport', undefined, error?.code || null);
  } finally {
    clearTimeout(timer);
  }
}

function detectGpu() {
  try {
    const out = execFileSync('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'], {
      encoding: 'utf8',
      timeout: 1500,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (!out) return null;
    const [name, vramMb] = out.split(/\r?\n/)[0].split(',').map(s => s.trim());
    return { name, vram_mb: Number(vramMb) || null };
  } catch {
    return null;
  }
}

function detectHardware(targetPath = process.cwd()) {
  const totalRamGb = Number((os.totalmem() / (1024 ** 3)).toFixed(1));
  const freeRamGb = Number((os.freemem() / (1024 ** 3)).toFixed(1));
  const cpuCores = os.cpus().length;
  let freeDiskGb;
  try {
    const stats = fs.statfsSync(targetPath);
    freeDiskGb = Number(((stats.bavail * stats.bsize) / (1024 ** 3)).toFixed(1));
  } catch {
    freeDiskGb = null;
  }
  const gpu = detectGpu();
  return {
    ram_gb: totalRamGb,
    free_ram_gb: freeRamGb,
    cpu_cores: cpuCores,
    free_disk_gb: freeDiskGb,
    gpu,
    cpu_only_default: process.env.FINAGENT_OLLAMA_GPU !== 'true',
    recommended_tiers: [
      { tier: 'compact-3b-4b-q4', min_ram_gb: 8, min_cpu_cores: 4, min_free_disk_gb: 6, mode: 'cpu-only' },
      { tier: 'standard-7b-8b-q4', min_ram_gb: 16, min_cpu_cores: 8, min_free_disk_gb: 10, mode: 'cpu-only' },
    ],
  };
}

function defaultModelOptions() {
  return {
    temperature: 0.1,
    ...(process.env.FINAGENT_OLLAMA_GPU === 'true' ? {} : { num_gpu: 0 }),
  };
}

function isCloudModelName(name) {
  return /(?:^|[:-])cloud$/i.test(String(name || '').trim());
}

function isCloudModelEntry(entry) {
  if (!entry || typeof entry !== 'object') return false;
  return isCloudModelName(entry.name) || isCloudModelName(entry.model) ||
    Boolean(entry.remote_host || entry.remote_model || entry.cloud);
}

function cloudModelDenied() {
  return Object.assign(new GeminiError('cloud_model_denied'), { fallbackReason: 'LOCAL_CLOUD_MODEL_DENIED' });
}

function modelKey(name) {
  const normalized = String(name ?? '').trim().toLowerCase();
  return normalized && !normalized.split('/').at(-1).includes(':') ? normalized + ':latest' : normalized;
}

async function checkConfiguredModel(configured, transport) {
  if (isCloudModelName(configured)) throw cloudModelDenied();

  const payload = await requestOllama('/api/tags', { ...transport, method: 'GET', timeoutMs: transport.timeoutMs ?? 3000 });
  if (!Array.isArray(payload?.models)) throw new GeminiError('invalid_structure');

  const key = modelKey(configured);
  const relevant = key ? payload.models.filter(entry =>
    [entry?.name, entry?.model].some(name => modelKey(name) === key)) : payload.models;
  if (relevant.some(isCloudModelEntry)) throw cloudModelDenied();
  if (key && !relevant.length) {
    throw Object.assign(new GeminiError('model_not_installed'), { fallbackReason: 'LOCAL_MODEL_NOT_FOUND' });
  }
  return payload.models;
}

async function listModels(options = {}) {
  const configured = String(options.ollamaModel || process.env.FINAGENT_OLLAMA_MODEL || '').trim();
  const models = await checkConfiguredModel(configured, options);
  return models.map(entry => entry?.name).filter(name => typeof name === 'string' && name.trim());
}

async function chat({ model, messages, tools, format, options: modelOptions, ...rest }) {
  if (typeof model !== 'string' || !model.trim()) throw new GeminiError('model_unconfigured');
  const deadline = rest.timeoutMs === undefined ? null : performance.now() + rest.timeoutMs;
  await checkConfiguredModel(model, rest);
  const remaining = deadline === null ? undefined : Math.ceil(deadline - performance.now());
  if (remaining !== undefined && remaining <= 0) throw new GeminiError('timeout');
  return requestOllama('/api/chat', {
    method: 'POST',
    body: {
      model: model.trim(),
      messages,
      stream: false,
      ...(tools && { tools }),
      ...(format && { format }),
      options: { ...defaultModelOptions(), ...(modelOptions || {}) },
    },
    ...rest,
    ...(remaining !== undefined && { timeoutMs: remaining }),
  });
}

module.exports = {
  DEFAULT_OLLAMA_URL,
  MAX_RESPONSE_BYTES,
  isLoopbackHost,
  isCloudModelName,
  isCloudModelEntry,
  resolveOllamaOrigin,
  detectHardware,
  listModels,
  chat,
};
