const { validateRequest } = require('../contracts/validate-middleware');

const g = ref => ({ $ref: `#/$defs/${ref}` });

const queryOffset = {
  type: 'object',
  properties: {
    offset: { type: 'string', pattern: '^\\d{1,6}$' },
  },
};

const queryClientSource = {
  type: 'object',
  properties: {
    client_gstin: g('LooseGstin'),
    source: g('DataSource'),
  },
};

const queryReconciliationFilter = {
  type: 'object',
  properties: {
    client_gstin: g('LooseGstin'),
    risk_label: g('RiskLabel'),
    mismatch_type: g('MismatchType'),
    source: g('DataSource'),
    search: { type: 'string', maxLength: 120 },
    exclude_clean: { type: 'string', enum: ['true', 'false'] },
  },
};

const ROUTE_DEFINITIONS = [
  // Health & session domain
  {
    id: 'getHealth',
    domain: 'health',
    method: 'get',
    path: '/health',
    mount: 'api',
    auth: 'public',
    summary: 'Public liveness and mode status probe',
    responses: { 200: g('HealthResponse') },
  },
  {
    id: 'getSession',
    domain: 'health',
    method: 'get',
    path: '/session',
    mount: 'api',
    auth: 'bearer',
    summary: 'Authenticated tenant and user session capabilities',
    responses: { 200: g('SessionResponse'), 401: g('ErrorResponse') },
  },
  {
    id: 'getReady',
    domain: 'health',
    method: 'get',
    path: '/ready',
    mount: 'api',
    auth: 'bearer',
    summary: 'BigQuery and active AI provider readiness',
    responses: { 200: g('ReadyResponse'), 401: g('ErrorResponse'), 503: g('ReadyResponse') },
  },
  {
    id: 'getLocalReady',
    domain: 'health',
    method: 'get',
    path: '/local-ready',
    mount: 'api',
    auth: 'bearer',
    summary: 'Local SQLite, import worker and active AI provider readiness',
    responses: { 200: g('LocalReadyResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 503: g('LocalReadyResponse') },
  },
  {
    id: 'getAiPolicy', domain: 'health', method: 'get', path: '/ai-policy', mount: 'api', auth: 'bearer',
    summary: 'Read the authenticated office firm’s AI policy',
    responses: { 200: g('AiPolicy'), 401: g('ErrorResponse'), 403: g('ErrorResponse') },
  },
  {
    id: 'updateAiPolicy', domain: 'health', method: 'post', path: '/ai-policy', mount: 'api', auth: 'bearer',
    summary: 'Record an office AI policy change as an administrator or CA',
    bodySchema: g('AiPolicyRequest'),
    responses: { 200: g('AiPolicy'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse') },
  },
  {
    id: 'getCacheStats',
    domain: 'health',
    method: 'get',
    path: '/cache-stats',
    mount: 'api',
    auth: 'admin',
    summary: 'In-memory read cache diagnostics (admin bearer required)',
    responses: { 200: g('CacheStatsResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse') },
  },
  {
    id: 'getDemoInfo',
    domain: 'health',
    method: 'get',
    path: '/demo/info',
    mount: 'api',
    auth: 'open',
    summary: 'Open demo mode configuration and guardrails',
    responses: { 200: g('DemoInfoResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse') },
  },
  {
    id: 'resetDemo',
    domain: 'health',
    method: 'post',
    path: '/demo/reset',
    mount: 'api',
    auth: 'open',
    summary: 'Reset synthetic open-demo SQLite workspace to initial seeded fixtures',
    bodySchema: { type: 'object' },
    responses: { 200: g('DemoResetResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 429: g('ErrorResponse') },
  },
  {
    id: 'getAgentSandbox',
    domain: 'health',
    method: 'get',
    path: '/agent-sandbox',
    mount: 'api',
    optional: true,
    mountCondition: 'sandbox',
    auth: 'open',
    summary: 'Read interactive demo sandbox state (when demo sandbox is enabled)',
    responses: { 200: { type: 'object' } },
  },
  {
    id: 'runAgentSandboxAction',
    domain: 'health',
    method: 'post',
    path: '/agent-sandbox/:action',
    mount: 'api',
    optional: true,
    mountCondition: 'sandbox',
    auth: 'open',
    pathParams: [{ name: 'action', schema: { type: 'string' }, description: 'Sandbox transition action' }],
    bodySchema: { type: 'object' },
    responses: { 200: { type: 'object' }, 403: g('ErrorResponse'), 422: g('ErrorResponse') },
  },

  // Reconciliation & reviews domain
  {
    id: 'listClients',
    domain: 'reconciliation',
    method: 'get',
    path: '/clients',
    mount: 'api',
    auth: 'bearer',
    summary: 'List authorized client GSTINs and reconciliation counts',
    querySchema: { type: 'object', properties: { source: g('DataSource') } },
    invalidQueryError: { code: 'INVALID_QUERY' },
    responses: { 200: { type: 'array', items: g('ClientSummary') }, 401: g('ErrorResponse'), 403: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'addClient',
    domain: 'reconciliation',
    method: 'post',
    path: '/clients',
    mount: 'api',
    auth: 'bearer',
    summary: 'Onboard an allowlisted client GSTIN to local firm registry',
    bodySchema: g('ClientCreateRequest'),
    invalidBodyError: { message: 'Invalid GSTIN format or client name.' },
    responses: { 200: g('ClientCreateResponse'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 409: g('ErrorResponse') },
  },
  {
    id: 'listReconciliation',
    domain: 'reconciliation',
    method: 'get',
    path: '/reconciliation',
    mount: 'api',
    auth: 'bearer',
    summary: 'Paginated invoice reconciliation rows filtered by scope and risk',
    querySchema: {
      type: 'object',
      properties: {
        ...queryReconciliationFilter.properties,
        limit: { type: 'string', pattern: '^[1-9]\\d{0,5}$' },
        offset: { type: 'string', pattern: '^\\d{1,6}$' },
      },
    },
    invalidQueryError: { code: 'INVALID_QUERY' },
    responses: { 200: g('ReconciliationListResponse'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 409: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'getReconciliationDetail',
    domain: 'reconciliation',
    method: 'get',
    path: '/reconciliation/detail',
    mount: 'api',
    auth: 'bearer',
    summary: 'Fetch full invoice reconciliation detail and archived case evidence if applicable',
    querySchema: {
      type: 'object',
      required: ['reconciliation_id'],
      properties: { reconciliation_id: g('Hex64') },
    },
    invalidQueryError: { message: 'A valid reconciliation_id is required.', code: 'INVALID_QUERY' },
    responses: { 200: g('ReconciliationRow'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 404: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'getReview',
    domain: 'reconciliation',
    method: 'get',
    path: '/reconciliation/review',
    mount: 'api',
    auth: 'bearer',
    summary: 'Fetch persisted review status and note for a reconciliation row',
    querySchema: {
      type: 'object',
      required: ['reconciliation_id'],
      properties: { reconciliation_id: g('Hex64') },
    },
    invalidQueryError: { message: 'Invalid reconciliation ID, review status, or note.' },
    responses: { 200: g('ReviewRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 404: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'saveReview',
    domain: 'reconciliation',
    method: 'post',
    path: '/reconciliation/review',
    mount: 'api',
    auth: 'bearer',
    summary: 'Save or update CA/preparer review status for a reconciliation row',
    bodySchema: g('ReviewWriteRequest'),
    invalidBodyError: { message: 'Invalid reconciliation ID, review status, or note.' },
    responses: { 200: g('ReviewRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'getCommunicationDraft',
    domain: 'reconciliation',
    method: 'get',
    path: '/communication/draft',
    mount: 'api',
    auth: 'bearer',
    summary: 'Generate grounded vendor or client communication draft',
    querySchema: {
      type: 'object',
      required: ['reconciliation_id'],
      properties: {
        reconciliation_id: g('Hex64'),
        draft_type: { type: 'string', enum: ['vendor', 'client'] },
        lang: { type: 'string', enum: ['en', 'hi'] },
      },
    },
    invalidQueryError: { code: 'INVALID_QUERY' },
    responses: { 200: g('DraftResponse'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 404: g('ErrorResponse'), 429: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'getDataQuality',
    domain: 'reconciliation',
    method: 'get',
    path: '/data-quality',
    mount: 'api',
    auth: 'bearer',
    summary: 'List data quality flags, with local_only coverage for local reads (including empty results)',
    querySchema: queryClientSource,
    invalidQueryError: { code: 'INVALID_QUERY' },
    responses: { 200: { oneOf: [{ type: 'array', items: { type: 'object' } }, g('LocalDataQualityResponse')] }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 503: g('ErrorResponse') },
  },

  // Analytics domain
  {
    id: 'getRiskByClient',
    domain: 'analytics',
    method: 'get',
    path: '/analytics/risk-by-client',
    mount: 'api',
    auth: 'bearer',
    summary: 'ITC risk breakdown aggregated by client GSTIN',
    querySchema: { type: 'object', properties: { source: g('DataSource') } },
    invalidQueryError: { code: 'INVALID_QUERY' },
    responses: { 200: { type: ['array', 'object'] }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'getTrend',
    domain: 'analytics',
    method: 'get',
    path: '/analytics/trend',
    mount: 'api',
    auth: 'bearer',
    summary: 'Monthly filing period mismatch and ITC-at-risk trend',
    querySchema: queryClientSource,
    invalidQueryError: { code: 'INVALID_QUERY' },
    responses: { 200: { type: ['array', 'object'] }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'getVendorSummary',
    domain: 'analytics',
    method: 'get',
    path: '/vendor-summary',
    mount: 'api',
    auth: 'bearer',
    summary: 'Supplier compliance summary aggregated by vendor GSTIN',
    querySchema: queryClientSource,
    invalidQueryError: { code: 'INVALID_QUERY' },
    responses: { 200: { type: ['array', 'object'] }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'getBenchmark',
    domain: 'analytics',
    method: 'get',
    path: '/benchmark',
    mount: 'api',
    auth: 'bearer',
    summary: 'Static checked-in pandas vs cuDF benchmark reference rows',
    querySchema: { type: 'object' },
    invalidQueryError: { code: 'INVALID_QUERY' },
    responses: { 200: { type: ['array', 'object'] }, 401: g('ErrorResponse'), 503: g('ErrorResponse') },
  },

  // Exports domain
  {
    id: 'exportSnapshot',
    domain: 'exports',
    method: 'get',
    path: '/exports',
    mount: 'api',
    auth: 'bearer',
    summary: 'Export a dated JSON snapshot from the requested source, defaulting to local if the warehouse is unconfigured on a writable host',
    querySchema: {
      type: 'object',
      properties: {
        ...queryReconciliationFilter.properties,
        type: g('ExportType'),
      },
    },
    openapiRequiredQuery: ['type'],
    invalidQueryError: { code: 'INVALID_QUERY' },
    responses: { 200: g('ExportSnapshotResponse'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 409: g('ErrorResponse'), 413: g('ErrorResponse'), 503: g('ErrorResponse') },
  },

  // Imports domain
  {
    id: 'stagePurchaseRegister',
    domain: 'imports',
    method: 'post',
    path: '/purchase-register/upload',
    mount: 'api',
    auth: 'bearer',
    multipart: true,
    summary: 'Upload and stage a Purchase Register CSV or Excel workbook',
    querySchema: { type: 'object', properties: { client_gstin: g('LooseGstin') } },
    responses: { 201: g('ImportRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 413: g('ErrorResponse'), 429: g('ErrorResponse') },
  },
  {
    id: 'stageGstr2b',
    domain: 'imports',
    method: 'post',
    path: '/gstr2b/upload',
    mount: 'api',
    auth: 'bearer',
    multipart: true,
    summary: 'Upload and stage a GSTR-2B statement JSON or Excel workbook',
    querySchema: { type: 'object', properties: { client_gstin: g('LooseGstin') } },
    responses: { 201: g('ImportRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 413: g('ErrorResponse'), 422: g('ErrorResponse'), 429: g('ErrorResponse') },
  },
  {
    id: 'savePurchaseRegisterMapping',
    domain: 'imports',
    method: 'post',
    path: '/purchase-register/save-mapping',
    mount: 'api',
    auth: 'bearer',
    checkClientScope: 'body',
    summary: 'Save or CA-approve reusable Purchase Register column mapping',
    bodySchema: g('ImportMappingSaveRequest'),
    responses: { 200: { type: 'object' }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse') },
  },
  {
    id: 'ingestImport',
    domain: 'imports',
    method: 'post',
    path: '/purchase-register/ingest',
    mount: 'api',
    auth: 'bearer',
    checkClientScope: 'body',
    summary: 'Commit staged PR or GSTR-2B import and enqueue local reconciliation',
    bodySchema: g('ImportIngestRequest'),
    responses: { 200: g('ImportRecord'), 202: g('ImportRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 422: g('ErrorResponse'), 429: g('ErrorResponse') },
  },
  {
    id: 'getImport',
    domain: 'imports',
    method: 'get',
    path: '/imports/:id',
    mount: 'api',
    auth: 'bearer',
    checkClientScope: 'query',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Import receipt UUID' }],
    querySchema: { type: 'object', properties: { client_gstin: g('LooseGstin') } },
    summary: 'Inspect a local import receipt and current status',
    responses: { 200: g('ImportRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse') },
  },
  {
    id: 'getImportSource',
    domain: 'imports',
    method: 'get',
    path: '/imports/:id/source',
    mount: 'api',
    auth: 'bearer',
    checkClientScope: 'query',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Import receipt UUID' }],
    querySchema: { type: 'object', required: ['client_gstin'], properties: { client_gstin: g('LooseGstin') } },
    summary: 'Download the integrity-checked original file from a committed local import',
    responseMediaTypes: { 200: 'application/octet-stream' },
    responses: { 200: { type: 'string', format: 'binary' }, 400: g('ErrorResponse'), 401: g('ErrorResponse'),
      403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse'), 429: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'listImportExceptions',
    domain: 'imports',
    method: 'get',
    path: '/import-exceptions',
    mount: 'api',
    auth: 'bearer',
    summary: 'List quarantined and failed local import receipts for authorized clients',
    querySchema: queryOffset,
    responses: { 200: { type: 'object' }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse') },
  },
  {
    id: 'getImportResults',
    domain: 'imports',
    method: 'get',
    path: '/imports/:id/results',
    mount: 'api',
    auth: 'bearer',
    checkClientScope: 'query',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Import receipt UUID' }],
    querySchema: {
      type: 'object',
      properties: {
        client_gstin: g('LooseGstin'),
        offset: { type: 'string', pattern: '^\\d{1,6}$' },
      },
    },
    summary: 'Fetch paginated reconciled rows produced for a completed local import',
    responses: { 200: g('ReconciliationListResponse'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse') },
  },

  // Cases & investigation domain
  {
    id: 'openCase',
    domain: 'cases',
    method: 'post',
    path: '/cases',
    mount: 'api',
    auth: 'bearer',
    summary: 'Open an investigation case for a reconciliation record or return existing case',
    bodySchema: g('CaseOpenRequest'),
    invalidBodyError: { message: 'A valid reconciliation_id is required.', code: 'INVALID_RECONCILIATION_ID' },
    responses: { 200: g('CaseRecord'), 201: g('CaseRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse') },
  },
  {
    id: 'openCaseBatch',
    domain: 'cases',
    method: 'post',
    path: '/cases/batch',
    mount: 'api',
    auth: 'bearer',
    summary: 'Open selected local reconciliation exceptions or return existing cases',
    bodySchema: g('CaseBatchOpenRequest'),
    responses: { 200: g('CaseBatchOpenResponse'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'getCaseByReconciliation',
    domain: 'cases',
    method: 'get',
    path: '/cases',
    mount: 'api',
    auth: 'bearer',
    summary: 'Look up case metadata and evidence timeline by reconciliation_id',
    querySchema: {
      type: 'object',
      required: ['reconciliation_id'],
      properties: { reconciliation_id: g('Hex64') },
    },
    invalidQueryError: { message: 'A valid reconciliation_id is required.', code: 'INVALID_RECONCILIATION_ID' },
    responses: { 200: g('CaseRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse') },
  },
  {
    id: 'getCaseById',
    domain: 'cases',
    method: 'get',
    path: '/cases/:id',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Case UUID' }],
    summary: 'Fetch case details, evidence versions, outreach, memory, and audit events by case ID',
    responses: { 200: g('CaseRecord'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse') },
  },
  {
    id: 'updateCaseEvidence',
    domain: 'cases',
    method: 'post',
    path: '/cases/:id/evidence',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Case UUID' }],
    summary: 'Recheck source reconciliation and append new evidence version if changed',
    bodySchema: g('CaseVersionRequest'),
    invalidBodyError: { message: 'A valid expected_version is required.', code: 'INVALID_EVIDENCE_VERSION' },
    responses: { 200: g('CaseRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse') },
  },
  {
    id: 'signOffCase',
    domain: 'cases',
    method: 'post',
    path: '/cases/:id/sign-off',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Case UUID' }],
    summary: 'CA sign-off for verified clean-match case evidence',
    bodySchema: g('CaseVersionRequest'),
    invalidBodyError: { message: 'A valid expected_version is required.', code: 'INVALID_EVIDENCE_VERSION' },
    responses: { 200: g('CaseRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse'), 422: g('ErrorResponse') },
  },
  {
    id: 'approveOutreach',
    domain: 'cases',
    method: 'post',
    path: '/cases/:id/outreach',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Case UUID' }],
    summary: 'CA approval of supplier outreach email and scheduled follow-up reminder',
    bodySchema: g('CaseOutreachRequest'),
    validateBodyInHandler: true,
    responses: { 201: g('CaseRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse'), 422: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'recordManualCorrespondence',
    domain: 'cases',
    method: 'post',
    path: '/cases/:id/correspondence',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Case UUID' }],
    summary: 'Record supplier contact or a reply handled in the firm mailbox',
    bodySchema: g('ManualCorrespondenceRequest'),
    responses: { 200: g('CaseRecord'), 201: g('CaseRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'),
      403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'withdrawOutreach',
    domain: 'cases',
    method: 'post',
    path: '/cases/:id/outreach/withdraw',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Case UUID' }],
    summary: 'CA withdrawal of queued supplier outreach',
    bodySchema: { type: 'object' },
    responses: { 200: g('CaseRecord'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse') },
  },
  {
    id: 'investigateCase',
    domain: 'cases',
    method: 'post',
    path: '/cases/:id/investigate',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Case UUID' }],
    summary: 'Run bounded 5-step read-only agent investigation and persist evidence/action proposal',
    bodySchema: { type: 'object' },
    responses: { 200: g('CaseRecord'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse') },
  },

  // Close periods & packs domain
  {
    id: 'listClosePeriods',
    domain: 'close',
    method: 'get',
    path: '/close-periods',
    mount: 'api',
    auth: 'bearer',
    summary: 'List assigned firm close periods, input coverage, and open blockers',
    querySchema: {
      type: 'object',
      properties: {
        offset: { type: 'string', pattern: '^\\d{1,6}$' },
        client_gstin: g('LooseGstin'),
        filing_period: { type: 'string', pattern: '^(?!0000)\\d{4}-(0[1-9]|1[0-2])$' },
        assignment: { type: 'string', enum: ['mine'] },
      },
    },
    invalidQueryError: { message: 'Invalid close board filters.' },
    responses: { 200: { type: 'object' }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse') },
  },
  {
    id: 'listPeriodCases',
    domain: 'close',
    method: 'get',
    path: '/close-periods/:id/cases',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Close period UUID' }],
    summary: 'List a page of cases for an authorized client and filing period',
    querySchema: { type: 'object', properties: {
      offset: { type: 'string', pattern: '^\\d{1,6}$' },
      search: { type: 'string', maxLength: 120 },
    } },
    responses: { 200: g('PeriodCasePage'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'listCloseMembers',
    domain: 'close',
    method: 'get',
    path: '/close-members/:client',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'client', schema: g('Gstin'), description: 'Client GSTIN' }],
    summary: 'List firm users authorized to own or CA-review a client',
    responses: { 200: { type: 'array', items: { type: 'object' } }, 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse') },
  },
  {
    id: 'assignClosePeriod',
    domain: 'close',
    method: 'post',
    path: '/close-periods',
    mount: 'api',
    auth: 'bearer',
    requireCaseRole: 'ca',
    summary: 'Assign or update close period owner, CA reviewer, and due date',
    bodySchema: g('ClosePeriodAssignRequest'),
    invalidBodyError: { message: 'A client, filing period, due date and revision are required.' },
    responses: { 200: { type: 'object' }, 201: { type: 'object' }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse') },
  },
  {
    id: 'handoffCase',
    domain: 'close',
    method: 'post',
    path: '/cases/:id/handoff',
    mount: 'api',
    auth: 'bearer',
    requireCaseRole: 'ca',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Case UUID' }],
    summary: 'Hand off case ownership to another authorized firm member with an audit note',
    bodySchema: g('CaseHandoffRequest'),
    invalidBodyError: { message: 'Enter a handoff note of up to 1,000 characters.' },
    responses: { 200: g('CaseRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse') },
  },
  {
    id: 'previewClosePack',
    domain: 'close',
    method: 'get',
    path: '/close-periods/:id/pack',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Close period UUID' }],
    summary: 'Build or preview current close-pack snapshot and SHA-256 digest',
    responses: { 200: { type: 'object' }, 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse') },
  },
  {
    id: 'saveGstr3bCheck',
    domain: 'close',
    method: 'post',
    path: '/close-periods/:id/gstr3b-check',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Close period UUID' }],
    summary: 'Record the assigned CA reviewer’s GSTR-3B Table 4(A)(5) comparison for this period',
    bodySchema: g('Gstr3bCheckRequest'),
    responses: { 201: { type: 'object' }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse'), 422: g('ErrorResponse') },
  },
  {
    id: 'signClosePack',
    domain: 'close',
    method: 'post',
    path: '/close-periods/:id/pack/sign',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Close period UUID' }],
    summary: 'CA sign-off for a reviewed close-pack digest',
    bodySchema: g('ClosePackSignRequest'),
    invalidBodyError: { message: 'A valid reviewed digest and disposition are required.' },
    responses: { 200: { type: 'object' }, 201: { type: 'object' }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse'), 412: g('ErrorResponse'), 413: g('ErrorResponse'), 422: g('ErrorResponse') },
  },
  {
    id: 'readClosePackVersion',
    domain: 'close',
    method: 'get',
    path: '/close-periods/:id/pack/:version',
    mount: 'api',
    auth: 'bearer',
    pathParams: [
      { name: 'id', schema: g('Uuid'), description: 'Close period UUID' },
      { name: 'version', schema: { type: 'integer', minimum: 1 }, description: 'Signed pack version' },
    ],
    summary: 'Download a previously signed close-pack JSON working paper',
    responses: { 200: { type: 'object' }, 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse') },
  },

  // Scoped client intake domain
  {
    id: 'listIntakeRequests',
    domain: 'intake',
    method: 'get',
    path: '/close-periods/:id/intake-requests',
    mount: 'api',
    auth: 'bearer',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Close period UUID' }],
    summary: 'List scoped client document upload requests and receipts for a close period',
    responses: { 200: { type: 'object' }, 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse') },
  },
  {
    id: 'createIntakeRequest',
    domain: 'intake',
    method: 'post',
    path: '/close-periods/:id/intake-requests',
    mount: 'api',
    auth: 'bearer',
    requireCaseRole: 'ca',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Close period UUID' }],
    summary: 'Create a 7-day scoped upload link for PR and/or GSTR-2B documents',
    bodySchema: g('IntakeCreateRequest'),
    invalidBodyError: { message: 'Select the documents to request.' },
    responses: { 201: { type: 'object' }, 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'revokeIntakeRequest',
    domain: 'intake',
    method: 'post',
    path: '/close-periods/:id/intake-requests/:requestId/revoke',
    mount: 'api',
    auth: 'bearer',
    pathParams: [
      { name: 'id', schema: g('Uuid'), description: 'Close period UUID' },
      { name: 'requestId', schema: g('Uuid'), description: 'Intake request UUID' },
    ],
    summary: 'Revoke an active scoped client upload link',
    bodySchema: { type: 'object' },
    responses: { 200: { type: 'object' }, 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'getPublicIntake',
    domain: 'intake',
    method: 'get',
    path: '/',
    openapiPath: '/client-intake',
    mount: 'client-intake',
    auth: 'intake',
    summary: 'Read scoped client upload link metadata and staged receipts',
    responses: { 200: { type: 'object' }, 404: g('ErrorResponse'), 429: g('ErrorResponse'), 503: g('ErrorResponse') },
  },
  {
    id: 'uploadPublicIntake',
    domain: 'intake',
    method: 'post',
    path: '/:kind',
    openapiPath: '/client-intake/:kind',
    mount: 'client-intake',
    auth: 'intake',
    multipart: true,
    pathParams: [{ name: 'kind', schema: g('IntakeKind'), description: 'Document kind (pr or gstr2b)' }],
    summary: 'Upload a Purchase Register or GSTR-2B file using a scoped intake token',
    responses: { 202: { type: 'object' }, 400: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse'), 413: g('ErrorResponse'), 422: g('ErrorResponse'), 429: g('ErrorResponse') },
  },

  // Firm memory domain
  {
    id: 'recordCaseMemory',
    domain: 'memory',
    method: 'post',
    path: '/cases/:id/memory',
    mount: 'api',
    auth: 'bearer',
    requireCaseRole: 'ca',
    pathParams: [{ name: 'id', schema: g('Uuid'), description: 'Case UUID' }],
    summary: 'Record or retire CA-approved supplier contact or exception playbook in firm memory',
    bodySchema: g('CaseMemoryRequest'),
    invalidBodyError: { message: 'Choose a valid contact or playbook and record the approval source.' },
    responses: { 201: g('CaseRecord'), 400: g('ErrorResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 404: g('ErrorResponse'), 409: g('ErrorResponse'), 422: g('ErrorResponse') },
  },

  // Local speech-to-text domain (draft text only)
  {
    id: 'getSpeechStatus',
    domain: 'speech',
    method: 'get',
    path: '/speech/status',
    mount: 'api',
    auth: 'bearer',
    summary: 'Check local faster-whisper speech-to-text availability and limits (any named office user)',
    responses: { 200: g('SpeechStatusResponse'), 401: g('ErrorResponse'), 403: g('ErrorResponse'), 429: g('ErrorResponse') },
  },
  {
    id: 'transcribeSpeech',
    domain: 'speech',
    method: 'post',
    path: '/speech/transcribe',
    mount: 'api',
    auth: 'bearer',
    multipart: true,
    multipartSchema: {
      type: 'object',
      required: ['audio'],
      properties: {
        audio: { type: 'string', format: 'binary' },
        language: { type: 'string', enum: ['auto', 'en', 'hi'] },
      },
    },
    summary: 'Transcribe a short local audio clip into draft-only text for any named office user (never triggers actions)',
    querySchema: {
      type: 'object',
      properties: {
        language: { type: 'string', enum: ['auto', 'en', 'hi'] },
      },
    },
    responses: {
      200: g('SpeechTranscriptResponse'),
      400: g('ErrorResponse'),
      401: g('ErrorResponse'),
      403: g('ErrorResponse'),
      413: g('ErrorResponse'),
      415: g('ErrorResponse'),
      422: g('ErrorResponse'),
      429: g('ErrorResponse'),
      502: g('ErrorResponse'),
      503: g('ErrorResponse'),
      504: g('ErrorResponse'),
    },
  },
];

function roleGuard(requiredRole, routeDef) {
  return (req, res, next) => {
    if (!req.auth || req.auth.case_role !== requiredRole) {
      if (routeDef.domain === 'close') {
        return res.status(403).json({ error: 'Only a CA may assign close periods or hand off cases.' });
      }
      if (routeDef.domain === 'intake') {
        return res.status(403).json({ error: 'A CA must create the upload link.' });
      }
      if (routeDef.domain === 'memory') {
        return res.status(403).json({ error: 'A CA must approve firm memory.' });
      }
      return res.status(403).json({ error: 'Forbidden.' });
    }
    return next();
  };
}

function clientScopeGuard(source) {
  return (req, res, next) => {
    const raw = source === 'body' ? req.body?.client_gstin : req.query?.client_gstin;
    if (typeof raw === 'string') {
      const normalized = raw.trim().toUpperCase();
      if (/^(0[1-9]|[12][0-9]|3[0-7])[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(normalized) &&
          !req.auth?.clients?.includes(normalized)) {
        return res.status(403).json({ error: 'Selected client is outside this session.', code: 'FORBIDDEN' });
      }
    }
    return next();
  };
}

function mountRegisteredRoutes({ routes, publicIntake, controllers, includeSandbox = false }) {
  const mounted = [];

  for (const def of ROUTE_DEFINITIONS) {
    if (def.optional && def.mountCondition === 'sandbox' && !includeSandbox) continue;

    const domainHandlers = controllers[def.domain];
    const target = domainHandlers?.[def.id];
    if (!target) {
      throw new Error(`Missing controller handler for registered route "${def.id}" (${def.method.toUpperCase()} ${def.path})`);
    }

    const router = def.mount === 'client-intake' ? publicIntake : routes;
    const middlewares = [];

    if (Array.isArray(target)) {
      const pre = target.slice(0, -1);
      const leaf = target.at(-1);
      middlewares.push(...pre);
      if (def.checkClientScope) middlewares.push(clientScopeGuard(def.checkClientScope));
      if (def.requireCaseRole) middlewares.push(roleGuard(def.requireCaseRole, def));
      if (!def.validateBodyInHandler && (def.querySchema || def.bodySchema)) {
        middlewares.push(validateRequest(def));
      }
      middlewares.push(leaf);
    } else {
      if (def.checkClientScope) middlewares.push(clientScopeGuard(def.checkClientScope));
      if (def.requireCaseRole) middlewares.push(roleGuard(def.requireCaseRole, def));
      if (!def.validateBodyInHandler && (def.querySchema || def.bodySchema)) {
        middlewares.push(validateRequest(def));
      }
      middlewares.push(target);
    }

    router[def.method](def.path, ...middlewares);
    mounted.push({
      id: def.id,
      method: def.method.toUpperCase(),
      path: def.mount === 'client-intake'
        ? (def.path === '/' ? '/client-intake' : `/client-intake${def.path}`)
        : def.path,
      optional: Boolean(def.optional),
    });
  }

  return mounted;
}

module.exports = { ROUTE_DEFINITIONS, mountRegisteredRoutes };
