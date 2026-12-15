const { createHash } = require('node:crypto');
const { buildContent } = require('./ai-templates');
const { getGeminiModel } = require('../config/env');
const { GeminiError } = require('./provider-error');

const VERSION = 'grounded-text-v1';
const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const MAX_RESPONSE_BYTES = 32 * 1024;
const MAX_CACHE = 256;
const CACHE_TTL = 120_000;

const CONNECTIVES = {
  en: ['Dear', 'Dear Team', 'Hello', 'Hello Team', 'Please review the following', 'For your review',
    'Thank you', 'Thank you for your help', 'Regards', 'Kind regards', 'Best regards', 'Audit Team',
    'The difference is', 'The ITC difference is', 'Purchase Register ITC is', 'Available ITC is', 'ITC at risk is'],
  hi: ['प्रिय', 'प्रिय टीम', 'नमस्कार', 'कृपया नीचे दिए गए विवरण की समीक्षा करें', 'समीक्षा के लिए',
    'धन्यवाद', 'सादर', 'ऑडिट टीम', 'ITC में अंतर', 'जोखिम में ITC'],
};

const AMOUNT_LABELS = {
  en: {
    pr_amount: ['Purchase Register ITC is'], gstr2b_amount: ['Available ITC is'],
    itc_at_risk: ['ITC at risk is'], itc_difference: ['The difference is', 'The ITC difference is'],
  },
  hi: { itc_at_risk: ['जोखिम में ITC'], itc_difference: ['ITC में अंतर'] },
};
const AMOUNT_SLOTS = new Set(['pr_amount', 'gstr2b_amount', 'itc_at_risk', 'itc_variance', 'itc_difference']);


function literalAllowed(fragment, lang) {
  return fragment.split('\n').every(line => {
    const phrase = line.trim().replace(/^[.,!:?।]+|[.,!:?।]+$/gu, '').trim().toLowerCase();
    return phrase === '' || CONNECTIVES[lang].some(allowed => allowed.toLowerCase() === phrase);
  });
}

function renderStructuredText(payload, slots, { lang = 'en', required = [] } = {}) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
      Object.keys(payload).length !== 1 || typeof payload.text !== 'string' ||
      !payload.text.trim() || payload.text.length > 2400) {
    throw new GeminiError('invalid_structure');
  }

  const text = payload.text.replace(/\r\n/g, '\n');
  const pattern = /\{\{([a-z][a-z0-9_]*)\}\}/g;
  let cursor = 0;
  const used = new Set();
  const parts = [];
  for (const match of text.matchAll(pattern)) {
    const literal = text.slice(cursor, match.index);
    const slot = match[1];
    if (!literalAllowed(literal, lang) || !Object.hasOwn(slots, slot) || used.has(slot)) {
      throw new GeminiError('untrusted_output');
    }
    const label = literal.split('\n').at(-1).trim();
    const amountLabel = Object.entries(AMOUNT_LABELS[lang]).find(([, labels]) => labels.includes(label));
    if ((AMOUNT_SLOTS.has(slot) || amountLabel) && amountLabel?.[0] !== slot) {
      throw new GeminiError('untrusted_output');
    }
    if (slot === 'finding' || slot === 'next_step') {
      const before = text.slice(0, match.index).split('\n').at(-1);
      const after = text.slice(match.index + match[0].length).split('\n')[0];
      if (before.trim() || after.trim()) throw new GeminiError('untrusted_output');
    }
    used.add(slot);
    parts.push(literal, slots[slot]);
    cursor = match.index + match[0].length;
  }
  const tail = text.slice(cursor);
  if (!used.size || !literalAllowed(tail, lang) || required.some(slot => !used.has(slot))) {
    throw new GeminiError('untrusted_output');
  }
  return parts.join('') + tail;
}

function stableFacts(value) {
  if (Array.isArray(value)) return value.map(stableFacts);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, stableFacts(value[key])]));
  }
  return value;
}

function createDraftService({ cacheRecords, useCloud, produce, fallback }) {
  const cache = new Map();

  function keyFor(record, type, lang, model, tenant) {
    if (!cacheRecords || !record.reconciliation_id) return null;
    return createHash('sha256').update(JSON.stringify([
      tenant, record.reconciliation_id, stableFacts(record), type, lang, VERSION, model,
    ])).digest('hex');
  }

  async function generate(record, type, lang = 'en', tenant) {
    const locale = lang === 'hi' ? 'hi' : 'en';
    const content = buildContent(record, type, locale);
    if (content.audience === 'internal') return content.template;
    let cloud;
    try { cloud = useCloud(tenant); } catch (error) { return fallback(content, error.fallbackReason); }
    if (!cloud) return fallback(content);
    const model = getGeminiModel(DEFAULT_MODEL);
    const key = keyFor(record, type, locale, model, tenant);
    const previous = cache.get(key);
    if (previous?.expiresAt > Date.now()) return previous.result;
    if (previous) cache.delete(key);

    const required = type === 'explanation' ? ['finding'] : ['finding', 'next_step'];
    // Provider gets only token references. Identifiers, dates and financial
    // values stay local and are substituted after the response is validated.
    const placeholders = Object.fromEntries(Object.keys(content.slots)
      .filter(name => (!AMOUNT_SLOTS.has(name) || Object.hasOwn(AMOUNT_LABELS[locale], name)) &&
        (name !== 'vendor_name' || content.audience === 'vendor') &&
        (name !== 'client_name' || content.audience === 'client'))
      .map(name => [name, `{{${name}}}`]));
    const allowedSlots = Object.fromEntries(Object.keys(placeholders).map(name => [name, content.slots[name]]));
    try {
      const { value: payload, source } = await produce(tenant, {
        mismatch_type: content.type,
        audience: content.audience,
        language: locale === 'hi' ? 'Hindi' : 'English',
        placeholders,
        required: required.map(name => placeholders[name]),
        permitted_literals: CONNECTIVES[locale],
        amount_labels: AMOUNT_LABELS[locale],
      }, { model });
      const text = renderStructuredText(payload, allowedSlots, { lang: locale, required }).trim();
      const result = { text, source };
      if (key) {
        cache.set(key, { result, expiresAt: Date.now() + CACHE_TTL });
        if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
      }
      return result;
    } catch (error) {
      if (error.fallbackReason) return fallback(content, error.fallbackReason);
      const code = error instanceof GeminiError ? error.code : 'transport';
      const status = error instanceof GeminiError && error.status ? ` status=${error.status}` : '';
      console.warn(`[gemini] template fallback reason=${code}${status}`);
      return fallback(content, tenant === undefined ? undefined : 'PROVIDER_FALLBACK');
    }
  }

  return { generate };
}

function getTemplate(record, type = 'explanation', lang = 'en') {
  return buildContent(record, type, lang).template;
}

module.exports = { createDraftService, buildContent, renderStructuredText, getTemplate,
  createAiService: options => require('./gateway').standaloneDrafts(options),
  geminiConfigured: () => require('./gateway').diagnostic.cloudConfigured(),
  geminiStatus: () => require('./gateway').diagnostic.cloudStatus(),
  requestGemini: (body, options) => require('./gateway').diagnostic.request(undefined, body, options),
  callGeminiApi: (body, options) => require('./gateway').diagnostic.text(undefined, body, options),
  listGeminiModels: options => require('./gateway').diagnostic.list(undefined, options),
};
