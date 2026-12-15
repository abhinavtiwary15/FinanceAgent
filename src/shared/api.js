/**
 * src/shared/api.js
 * -----------------
 * Thin typed wrapper around fetch for every `/api/v1` backend endpoint.
 * Types are generated from `docs/api/openapi.yaml` into `./api-types.d.ts`.
 *
 * All functions return `{ data, error }`.
 * Components check `error` before rendering — they NEVER `.map()` on undefined.
 *
 * The server already runs formatBqRow() to flatten BigQuery date objects
 * ({ value: 'YYYY-MM-DD' } -> 'YYYY-MM-DD'). safeStr() here is a second-
 * line defence that coerces any object that slips through to a display string.
 *
 * @template T
 * @typedef {import('./api-types.d.ts').ApiResult<T>} ApiResult
 */

const API_BASE = '/api/v1';

/**
 * Coerce a value that might be a BQ date object to a plain string.
 * @param {unknown} val
 * @param {string} [fallback]
 * @returns {string}
 */
export function safeStr(val, fallback = '') {
  if (val === null || val === undefined || val === '') return fallback;
  if (typeof val === 'object' && 'value' in val && val.value !== undefined) return String(val.value ?? fallback);
  if (typeof val === 'object') return JSON.stringify(val);
  return String(val);
}

/**
 * Coerce a value to a float, returning 0 for null/undefined/object.
 * @param {unknown} val
 * @returns {number}
 */
export function safeFloat(val) {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'object' && 'value' in val && val.value !== undefined) return parseFloat(String(val.value)) || 0;
  return parseFloat(String(val)) || 0;
}

/**
 * Coerce to int.
 * @param {unknown} val
 * @returns {number}
 */
export function safeInt(val) {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'object' && 'value' in val && val.value !== undefined) return parseInt(String(val.value), 10) || 0;
  return parseInt(String(val), 10) || 0;
}

let accessToken = '';

/**
 * Set session bearer token attached to API requests.
 * @param {string} token
 * @returns {void}
 */
export function setAccessToken(token) {
  accessToken = token;
}

/**
 * @template T
 * @param {string} url
 * @param {AbortSignal} [signal]
 * @param {RequestInit & { headers?: Record<string, string> }} [options]
 * @param {(response: Response) => Promise<T>} [decodeSuccess]
 * @returns {Promise<ApiResult<T>>}
 */
async function apiFetch(url, signal, options = {}, decodeSuccess) {
  try {
    const requestToken = accessToken;
    /** @type {Record<string, string>} */
    const headers = { ...(options.headers || {}) };
    if (accessToken && !headers.Authorization) headers.Authorization = `Bearer ${accessToken}`;
    const res = await fetch(url, { ...options, headers, signal, cache: 'no-store' });
    if (decodeSuccess && res.ok) return { data: await decodeSuccess(res), error: null, source: null };
    const body = await res.json().catch(() => null);
    if (res.status === 401 && !options.headers?.Authorization && requestToken === accessToken && !signal?.aborted) {
      window.dispatchEvent(new Event('decisionforge:unauthorized'));
    }
    if (!res.ok) {
      return {
        data: null,
        error: body?.error || `API ${res.status}`,
        status: res.status,
        code: body?.code,
        retryAfter: Number(res.headers.get('Retry-After')),
      };
    }
    const source = body?.source === 'demo' ? 'demo' : null;
    const data = source && Array.isArray(body.data) && !Object.hasOwn(body, 'total') ? body.data : body;
    return { data, error: null, source };
  } catch (error) {
    if (signal?.aborted) return { data: null, error: null, aborted: true };
    return { data: null, error: error instanceof Error ? error.message : 'Network error' };
  }
}

/**
 * @template T
 * @param {string} url
 * @param {unknown} body
 * @param {boolean} [isFormData]
 * @param {AbortSignal} [signal]
 * @returns {Promise<ApiResult<T>>}
 */
function apiPost(url, body, isFormData = false, signal) {
  return apiFetch(url, signal, {
    method: 'POST',
    headers: isFormData ? undefined : { 'Content-Type': 'application/json' },
    body: isFormData ? /** @type {BodyInit} */ (body) : JSON.stringify(body),
  });
}

/**
 * @param {string} [client]
 * @param {string} [source]
 * @returns {string}
 */
const scopedQuery = (client, source) => {
  const q = new URLSearchParams();
  if (client) q.set('client_gstin', client);
  if (source) q.set('source', source);
  const query = q.toString();
  return query ? `?${query}` : '';
};

export const api = {
  /** @param {string} token @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  getClientIntake: (token, signal) => apiFetch(`${API_BASE}/client-intake`, signal, { headers: { Authorization: 'Intake ' + token } }),
  /** @param {string} token @param {'pr' | 'gstr2b'} kind @param {FormData} body @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  receiveClientIntake: (token, kind, body, signal) => apiFetch(`${API_BASE}/client-intake/${kind}`, signal, {
    method: 'POST', body, headers: { Authorization: 'Intake ' + token },
  }),
  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').HealthResponse>>} */
  getHealth: signal => apiFetch(`${API_BASE}/health`, signal),
  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').ReadyResponse>>} */
  getReady: signal => apiFetch(`${API_BASE}/ready`, signal),
  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').LocalReadyResponse>>} */
  getLocalReady: signal => apiFetch(`${API_BASE}/local-ready`, signal),
  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').AiPolicy>>} */
  getAiPolicy: signal => apiFetch(`${API_BASE}/ai-policy`, signal),
  /** @param {import('./api-types.d.ts').AiPolicyRequest} policy @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').AiPolicy>>} */
  updateAiPolicy: (policy, signal) => apiPost(`${API_BASE}/ai-policy`, policy, false, signal),
  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').SessionResponse>>} */
  getSession: signal => apiFetch(`${API_BASE}/session`, signal),
  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').DemoInfoResponse>>} */
  getDemoInfo: signal => apiFetch(`${API_BASE}/demo/info`, signal),
  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').DemoResetResponse>>} */
  resetDemo: signal => apiPost(`${API_BASE}/demo/reset`, {}, false, signal),
  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  getAgentSandbox: signal => apiFetch(`${API_BASE}/agent-sandbox`, signal),
  /** @param {string} action @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  runAgentSandbox: (action, signal) => apiPost(`${API_BASE}/agent-sandbox/${encodeURIComponent(action)}`, {}, false, signal),
  /** @param {AbortSignal} [signal] @param {import('./api-types.d.ts').DataSource} [source] @returns {Promise<ApiResult<Array<import('./api-types.d.ts').ClientSummary>>>} */
  getClients: (signal, source) => apiFetch(`${API_BASE}/clients${scopedQuery('', source)}`, signal),

  /**
   * @param {{ client_gstin?: string, risk_label?: import('./api-types.d.ts').RiskLabel, mismatch_type?: import('./api-types.d.ts').MismatchType, search?: string, source?: import('./api-types.d.ts').DataSource, exclude_clean?: boolean, limit?: number, offset?: number }} [params]
   * @param {AbortSignal} [signal]
   * @returns {Promise<ApiResult<import('./api-types.d.ts').ReconciliationListResponse>>}
   */
  getReconciliation: (params = {}, signal) => {
    const q = new URLSearchParams();
    if (params.client_gstin) q.set('client_gstin', params.client_gstin);
    if (params.risk_label)   q.set('risk_label',   params.risk_label);
    if (params.mismatch_type) q.set('mismatch_type', params.mismatch_type);
    if (params.search)       q.set('search',        params.search);
    if (params.source)       q.set('source',        params.source);
    if (params.exclude_clean) q.set('exclude_clean', String(params.exclude_clean));
    q.set('limit',  String(params.limit  ?? 25));
    q.set('offset', String(params.offset ?? 0));
    return apiFetch(`${API_BASE}/reconciliation?${q.toString()}`, signal);
  },

  /** @param {Record<string, unknown>} params @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').ExportSnapshotResponse>>} */
  getExportSnapshot: (params, signal) => {
    const q = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value) q.set(key, String(value));
    return apiFetch(`${API_BASE}/exports?${q}`, signal);
  },

  /** @param {string} reconciliationId @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').ReconciliationRow>>} */
  getReconciliationDetail: (reconciliationId, signal) =>
    apiFetch(`${API_BASE}/reconciliation/detail?reconciliation_id=${encodeURIComponent(reconciliationId)}`, signal),

  /** @param {string} id @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseRecord>>} */
  getInvoiceCase: (id, signal) => apiFetch(`${API_BASE}/cases?reconciliation_id=${encodeURIComponent(id)}`, signal),
  /** @param {string} id @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseRecord>>} */
  openInvoiceCase: (id, signal) => apiPost(`${API_BASE}/cases`, { reconciliation_id: id }, false, signal),
  /** @param {string[]} ids @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseBatchOpenResponse>>} */
  openInvoiceCases: (ids, signal) =>
    apiPost(`${API_BASE}/cases/batch`, { reconciliation_ids: ids }, false, signal),
  /** @param {string} id @param {number} version @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseRecord>>} */
  refreshCaseEvidence: (id, version, signal) =>
    apiPost(`${API_BASE}/cases/${encodeURIComponent(id)}/evidence`, { expected_version: version }, false, signal),
  /** @param {string} id @param {number} version @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseRecord>>} */
  signOffCase: (id, version, signal) =>
    apiPost(`${API_BASE}/cases/${encodeURIComponent(id)}/sign-off`, { expected_version: version }, false, signal),
  /** @param {string} id @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseRecord>>} */
  investigateCase: (id, signal) => apiPost(`${API_BASE}/cases/${encodeURIComponent(id)}/investigate`, {}, false, signal),
  /** @param {string} id @param {import('./api-types.d.ts').CaseMemoryRequest} record @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseRecord>>} */
  updateCaseMemory: (id, record, signal) => apiPost(`${API_BASE}/cases/${encodeURIComponent(id)}/memory`, record, false, signal),
  /** @param {number} offset @param {{client: string, period: string, mine: boolean}} filters @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  getClosePeriods: (offset, { client, period, mine }, signal) => {
    const params = new URLSearchParams({ offset: String(offset) });
    if (client) params.set('client_gstin', client);
    if (period) params.set('filing_period', period);
    if (mine) params.set('assignment', 'mine');
    return apiFetch(`${API_BASE}/close-periods?${params}`, signal);
  },
  /** @param {number} [offset] @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  getImportExceptions: (offset, signal) => apiFetch(`${API_BASE}/import-exceptions?offset=${offset}`, signal),
  /** @param {string} client @param {AbortSignal} [signal] @returns {Promise<ApiResult<Array<Record<string, unknown>>>>} */
  getCloseMembers: (client, signal) => apiFetch(`${API_BASE}/close-members/${encodeURIComponent(client)}`, signal),
  /** @param {string} id @param {{offset: number, search?: string}} filters @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').PeriodCasePage>>} */
  getPeriodCases: (id, { offset, search }, signal) => {
    const params = new URLSearchParams({ offset: String(offset) });
    if (search) params.set('search', search);
    return apiFetch(`${API_BASE}/close-periods/${encodeURIComponent(id)}/cases?${params}`, signal);
  },
  /** @param {string} id @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  getIntakeRequests: (id, signal) => apiFetch(`${API_BASE}/close-periods/${encodeURIComponent(id)}/intake-requests`, signal),
  /** @param {string} id @param {Array<import('./api-types.d.ts').IntakeKind>} kinds @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  createIntakeRequest: (id, kinds, signal) => apiPost(`${API_BASE}/close-periods/${encodeURIComponent(id)}/intake-requests`, { kinds }, false, signal),
  /** @param {string} id @param {string} request @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  revokeIntakeRequest: (id, request, signal) =>
    apiPost(`${API_BASE}/close-periods/${encodeURIComponent(id)}/intake-requests/${encodeURIComponent(request)}/revoke`, {}, false, signal),
  /** @param {import('./api-types.d.ts').ClosePeriodAssignRequest} record @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  saveClosePeriod: (record, signal) => apiPost(`${API_BASE}/close-periods`, record, false, signal),
  /** @param {string} id @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  getClosePack: (id, signal) => apiFetch(`${API_BASE}/close-periods/${encodeURIComponent(id)}/pack`, signal),
  /** @param {string} id @param {import('./api-types.d.ts').Gstr3bCheckRequest} record @param {AbortSignal} [signal] */
  saveGstr3bCheck: (id, record, signal) => apiPost(`${API_BASE}/close-periods/${encodeURIComponent(id)}/gstr3b-check`, record, false, signal),
  /** @param {string} id @param {import('./api-types.d.ts').ClosePackSignRequest} record @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  signClosePack: (id, record, signal) => apiPost(`${API_BASE}/close-periods/${encodeURIComponent(id)}/pack/sign`, record, false, signal),
  /** @param {string} id @param {number | string} version @param {AbortSignal} [signal] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  getSignedClosePack: (id, version, signal) => apiFetch(`${API_BASE}/close-periods/${encodeURIComponent(id)}/pack/${version}`, signal),
  /** @param {string} id @param {import('./api-types.d.ts').CaseHandoffRequest} record @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseRecord>>} */
  handoffCase: (id, record, signal) => apiPost(`${API_BASE}/cases/${encodeURIComponent(id)}/handoff`, record, false, signal),
  /** @param {string} id @param {import('./api-types.d.ts').CaseOutreachRequest} approval @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseRecord>>} */
  approveCaseOutreach: (id, approval, signal) =>
    apiPost(`${API_BASE}/cases/${encodeURIComponent(id)}/outreach`, approval, false, signal),
  /** @param {string} id @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').CaseRecord>>} */
  withdrawCaseOutreach: (id, signal) =>
    apiPost(`${API_BASE}/cases/${encodeURIComponent(id)}/outreach/withdraw`, {}, false, signal),
  /** @param {string} id @param {import('./api-types.d.ts').ManualCorrespondenceRequest} record @param {AbortSignal} [signal] */
  recordCaseCorrespondence: (id, record, signal) =>
    apiPost(`${API_BASE}/cases/${encodeURIComponent(id)}/correspondence`, record, false, signal),

  /** @param {string} [client] @param {AbortSignal} [signal] @param {import('./api-types.d.ts').DataSource} [source] @returns {Promise<ApiResult<Array<Record<string, unknown>> | Record<string, unknown>>>} */
  getDataQuality: async (client, signal, source) => {
    /** @type {ApiResult<any>} */
    const result = await apiFetch(`${API_BASE}/data-quality${scopedQuery(client, source)}`, signal);
    return result.data?.coverage === 'local_only'
      ? { ...result, data: result.data.data, coverage: 'local_only' }
      : result;
  },

  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<Array<Record<string, unknown>>>>} */
  getBenchmark: signal => apiFetch(`${API_BASE}/benchmark`, signal),

  /** @param {string} reconciliationId @param {'vendor' | 'client'} draft_type @param {'en' | 'hi'} [lang] @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').DraftResponse>>} */
  getCommunicationDraft: (reconciliationId, draft_type, lang = 'en', signal) =>
    apiFetch(`${API_BASE}/communication/draft?reconciliation_id=${encodeURIComponent(reconciliationId)}&draft_type=${encodeURIComponent(draft_type)}&lang=${encodeURIComponent(lang)}`, signal),

  /** @param {'pr' | 'gstr2b'} kind @param {string} clientGstin @param {FormData} form @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').ImportRecord>>} */
  stageImport: (kind, clientGstin, form, signal) =>
    apiPost(`${API_BASE}/${kind === 'gstr2b' ? 'gstr2b' : 'purchase-register'}/upload?client_gstin=${encodeURIComponent(clientGstin)}`, form, true, signal),

  /** @param {string} client_gstin @param {string} import_id @param {Record<string, string>} mapping @param {AbortSignal} [signal] @param {number} [expected_revision] @returns {Promise<ApiResult<Record<string, unknown>>>} */
  savePRMapping: (client_gstin, import_id, mapping, signal, expected_revision) =>
    apiPost(`${API_BASE}/purchase-register/save-mapping`, { client_gstin, import_id, mapping, expected_revision }, false, signal),

  /** @param {string} client_gstin @param {string} import_id @param {Record<string, string>} [mapping] @param {AbortSignal} [signal] @param {string} [filing_period] @returns {Promise<ApiResult<import('./api-types.d.ts').ImportRecord>>} */
  commitImport: (client_gstin, import_id, mapping, signal, filing_period) =>
    apiPost(`${API_BASE}/purchase-register/ingest`, { client_gstin, import_id, mapping, filing_period }, false, signal),

  /** @param {string} clientGstin @param {string} id @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').ImportRecord>>} */
  getImport: (clientGstin, id, signal) =>
    apiFetch(`${API_BASE}/imports/${encodeURIComponent(id)}?client_gstin=${encodeURIComponent(clientGstin)}`, signal),

  /** @param {string} clientGstin @param {string} id @param {AbortSignal} [signal] @returns {Promise<ApiResult<Blob>>} */
  getImportSource: (clientGstin, id, signal) =>
    apiFetch(`${API_BASE}/imports/${encodeURIComponent(id)}/source?client_gstin=${encodeURIComponent(clientGstin)}`,
      signal, {}, response => response.blob()),

  /** @param {string} clientGstin @param {string} id @param {number} [offset] @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').ReconciliationListResponse>>} */
  getImportResults: (clientGstin, id, offset = 0, signal) =>
    apiFetch(`${API_BASE}/imports/${encodeURIComponent(id)}/results?client_gstin=${encodeURIComponent(clientGstin)}&offset=${offset}`, signal),

  /** @param {string} client_gstin @param {string} [client_name] @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').ClientCreateResponse>>} */
  addClient: (client_gstin, client_name, signal) =>
    apiPost(`${API_BASE}/clients`, { client_gstin, client_name }, false, signal),

  /** @param {AbortSignal} [signal] @param {import('./api-types.d.ts').DataSource} [source] @returns {Promise<ApiResult<Array<Record<string, unknown>>>>} */
  getAnalyticsRiskByClient: (signal, source) => apiFetch(`${API_BASE}/analytics/risk-by-client${scopedQuery('', source)}`, signal),

  /** @param {string} [client] @param {AbortSignal} [signal] @param {import('./api-types.d.ts').DataSource} [source] @returns {Promise<ApiResult<Array<Record<string, unknown>>>>} */
  getAnalyticsTrend: (client, signal, source) => apiFetch(`${API_BASE}/analytics/trend${scopedQuery(client, source)}`, signal),

  /** @param {string} [client] @param {AbortSignal} [signal] @param {import('./api-types.d.ts').DataSource} [source] @returns {Promise<ApiResult<Array<Record<string, unknown>>>>} */
  getVendorSummary: (client, signal, source) => apiFetch(`${API_BASE}/vendor-summary${scopedQuery(client, source)}`, signal),

  /** @param {string} id @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').ReviewRecord>>} */
  getReview: (id, signal) => apiFetch(`${API_BASE}/reconciliation/review?reconciliation_id=${encodeURIComponent(id)}`, signal),

  /** @param {string} reconciliation_id @param {import('./api-types.d.ts').ReviewStatus} status @param {string} note @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').ReviewRecord>>} */
  saveReview: (reconciliation_id, status, note, signal) =>
    apiPost(`${API_BASE}/reconciliation/review`, { reconciliation_id, status, note }, false, signal),

  /** @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').SpeechStatusResponse>>} */
  getSpeechStatus: signal => apiFetch(`${API_BASE}/speech/status`, signal),

  /** @param {FormData} form @param {'auto' | 'en' | 'hi'} [language] @param {AbortSignal} [signal] @returns {Promise<ApiResult<import('./api-types.d.ts').SpeechTranscriptResponse>>} */
  transcribeSpeech: (form, language = 'auto', signal) =>
    apiPost(`${API_BASE}/speech/transcribe?language=${encodeURIComponent(language)}`, form, true, signal),
};
