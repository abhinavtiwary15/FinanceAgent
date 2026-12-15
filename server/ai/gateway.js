const { readFileSync } = require('node:fs');
const path = require('node:path');
const createCloudGemini = require('./providers/cloud-gemini');
const rules = require('./providers/rules');
const local = require('./providers/local');
const { getGeminiKey } = require('../config/env');
const { createDraftService, buildContent } = require('./aiService');

function unavailable(reason) {
  return Object.assign(new Error(reason), { fallbackReason: reason });
}

function positiveMilliseconds(value, fallback) {
  const milliseconds = Number(value);
  return Number.isInteger(milliseconds) && milliseconds > 0 && milliseconds <= 2_147_483_647
    ? milliseconds : fallback;
}

function createAiGateway({ policyFor, readKey = getGeminiKey, cacheRecords = true, observeDraftCandidate }) {
  const cloud = createCloudGemini(readKey, (url, options) => fetch(url, options));
  function pick(tenant) {
    const policy = policyFor(tenant);
    if (policy.mode === 'cloud' && !policy.allowed_cloud) throw unavailable('CLOUD_POLICY_DENIED');
    if (policy.mode === 'local') return local;
    return policy.mode === 'cloud' ? cloud : rules;
  }

  async function invoke(tenant, operation, ...args) {
    const provider = pick(tenant);
    const expectedMode = operation === 'plan' && args[1]?.expectedMode;
    if (expectedMode && provider.mode !== expectedMode) {
      throw unavailable(expectedMode === 'local' ? 'LOCAL_POLICY_CHANGED' : 'PLANNER_POLICY_CHANGED');
    }
    if (provider === local && !provider[operation]) throw unavailable('LOCAL_PROVIDER_UNAVAILABLE');
    if (provider === rules && !provider[operation]) throw unavailable();
    if (provider === local) {
      const timeoutMs = (operation === 'list' ? args[0] : args[1])?.timeoutMs;
      const options = {
        timeoutMs,
        allowlist: '',
        send: (url, init) => fetch(url, { ...init, redirect: 'error' }),
      };
      args = operation === 'list' ? [options] : [args[0], options];
    }
    return { value: await provider[operation](...args), source: provider.source };
  }

  const draftOptions = {
    useCloud: tenant => {
      const provider = pick(tenant);
      if (provider === local && typeof provider.text !== 'function') {
        throw unavailable('LOCAL_PROVIDER_UNAVAILABLE');
      }
      return provider !== rules;
    },
    produce: async (tenant, input, options) => {
      const result = await invoke(tenant, 'text', input, options);
      observeDraftCandidate?.(result.value);
      return result;
    },
    fallback: (content, reason) => ({
      ...rules.draft(content), ...(reason && { fallback_reason: reason }),
    }),
  };
  const drafts = createDraftService({ ...draftOptions, cacheRecords });
  const localDrafts = createDraftService({ ...draftOptions, cacheRecords: false });

  return {
    generate: (record, type, lang, tenant) =>
      (policyFor(tenant).mode === 'local' ? localDrafts : drafts).generate(record, type, lang, tenant),
    prepareOutreach: invoice => rules.draft(buildContent(invoice, 'vendor', 'en')),
    planningLimits(tenant) {
      const { mode } = policyFor(tenant);
      return mode === 'local' ? {
        mode,
        stepMs: positiveMilliseconds(process.env.FINAGENT_OLLAMA_PLAN_STEP_MS, 15000),
        totalMs: positiveMilliseconds(process.env.FINAGENT_OLLAMA_PLAN_TOTAL_MS, 60000),
      } : { mode };
    },
    plan: (tenant, body, options) => invoke(tenant, 'plan', body, options),
    request: (tenant, body, options) => invoke(tenant, 'plan', body, options).then(result => result.value),
    text: (tenant, body, options) => invoke(tenant, 'text', body, options).then(result => result.value),
    list: (tenant, options) => invoke(tenant, 'list', options).then(result => result.value),
    cloudConfigured: cloud.configured,
    cloudStatus: cloud.status,
    async readiness(tenant, { probe = false } = {}) {
      const policy = policyFor(tenant);
      try {
        const provider = pick(tenant);
        if (provider === local && typeof local.list === 'function') {
          if (!probe) return { mode: policy.mode, reachable: null, status: 'unchecked' };
          await invoke(tenant, 'list', { timeoutMs: 3000 });
          return { mode: policy.mode, reachable: true, status: 'reachable' };
        }
        if (provider !== cloud) return { mode: policy.mode, ...await provider.readiness({ probe }) };
        if (!cloud.configured()) return { mode: policy.mode, reachable: false, status: 'unconfigured' };
        if (probe) {
          await invoke(tenant, 'list', { timeoutMs: 3000 });
          return { mode: policy.mode, reachable: true, status: 'reachable' };
        }
        const status = cloud.status();
        return { mode: policy.mode, reachable: status === 'verified' ? true : null, status };
      } catch (error) {
        return { mode: policy.mode, reachable: false, status: error.fallbackReason || 'unavailable' };
      }
    },
    policyKey(tenant) {
      const policy = policyFor(tenant);
      const key = [policy.mode, policy.allowed_cloud, policy.set_at];
      if (policy.mode === 'local') key.push(1, process.env.FINAGENT_OLLAMA_MODEL);
      return JSON.stringify(key);
    },
  };
}

// Standalone diagnostics and the existing explicit cloud CLI use their own
// selection. They cannot read the private-office credential file.
const cloudPolicy = () => ({ mode: 'cloud', allowed_cloud: true });
const diagnostic = createAiGateway({ policyFor: cloudPolicy });
function standaloneDrafts(options = {}) {
  return createAiGateway({ policyFor: cloudPolicy, ...options });
}
function createWorkspaceAi({ config, policy, sandbox }) {
  const office = config.auth.mode === 'office';
  const policyFor = office ? policy.read : () => config.auth.openMode && !sandbox
    ? cloudPolicy() : { mode: 'rules', allowed_cloud: false };
  const readKey = office ? () => {
    try {
      return readFileSync(path.join(config.dirs.dataDir, 'gemini-credentials'), 'utf8').trim() || null;
    } catch {
      return null;
    }
  } : getGeminiKey;
  return createAiGateway({ policyFor, readKey });
}

module.exports = { createAiGateway, createWorkspaceAi, standaloneDrafts, diagnostic };
