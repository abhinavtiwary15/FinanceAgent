// Generated from docs/api/openapi.yaml via scripts/contracts.cjs — do not edit by hand.

export interface ApiResult<T = unknown> {
  data: T | null;
  error: string | null;
  source?: string | null;
  status?: number;
  code?: string;
  retryAfter?: number;
  aborted?: boolean;
  coverage?: string;
}

export type Gstin = string;

export type LooseGstin = string;

export type FilingPeriod = string;

export type Hex64 = string;

export type Uuid = string;

export type RiskLabel = "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "NONE";

export type MismatchType = "CLEAN_MATCH" | "TIMING_DIFFERENCE" | "MISSING_IN_2B" | "MISSING_IN_REGISTER" | "AMOUNT_MISMATCH" | "DUPLICATE_CLAIM";

export type DataSource = "bigquery" | "local";

export type ReviewStatus = "open" | "accepted" | "escalated";

export type ExportType = "ledger" | "detailed" | "summary" | "quality" | "compliance";

export type IntakeKind = "pr" | "gstr2b";

export interface ErrorResponse {
  error: string;
  code?: string;
  request_id?: string;
}

export interface HealthResponse {
  status: string;
  auth_mode: "token" | "open" | "office";
  bigquery_available: boolean;
  imports_enabled: boolean;
}

export interface SessionResponse {
  mode: "token" | "open" | "office";
  demo_mode: boolean;
  tenant: string;
  user_id?: string | null;
  clients: Array<string>;
  named_firm: boolean;
  demo_banner?: string;
  agent_sandbox?: boolean;
  can_approve_mappings: boolean;
  can_manage_ai_policy: boolean;
  bigquery_available: boolean;
  imports_enabled: boolean;
}

export interface AiPolicyRequest {
  mode: "rules" | "local" | "cloud";
  allowed_cloud: boolean;
}

export interface AiPolicy {
  mode: "rules" | "local" | "cloud";
  allowed_cloud: boolean;
  set_by: string | null;
  set_at: string | null;
}

export interface AiReadiness {
  mode: "rules" | "local" | "cloud";
  reachable: boolean | null;
  status: string;
}

export interface ReadyResponse {
  status: string;
  bigquery: string;
  ai: AiReadiness;
  code?: string;
  request_id?: string;
  gemini: {
  configured?: boolean;
  status?: string;
};
  revision?: string | null;
}

export interface LocalReadyResponse {
  ai: AiReadiness;
  code?: string;
  request_id?: string;
  status: string;
  sqlite?: string;
  import_worker?: string;
  web_served?: boolean;
  gemini_configured?: boolean;
  mailbox_configured?: boolean;
}

export interface CacheStatsResponse {
  size: number;
  max_entries: number;
}

export interface DemoInfoResponse {
  mode: string;
  tenant: string;
  demo_banner: string;
  simulated: Record<string, unknown>;
  guardrails: Record<string, unknown>;
}

export interface DemoResetResponse {
  status: string;
  tenant: string;
}

export interface ClientSummary {
  client_gstin: string;
  client_name?: string;
  total_invoice_count?: number;
  risk_count?: number;
  total_itc_at_risk?: number;
  missing_in_2b_count?: number;
  amount_mismatch_count?: number;
  timing_difference_count?: number;
  duplicate_claim_count?: number;
  missing_in_register_count?: number;
  clean_match_count?: number;
}

export interface ClientCreateRequest {
  client_gstin: LooseGstin;
  client_name?: string;
}

export interface ClientCreateResponse {
  success: boolean;
  client: {
  client_gstin: string;
  client_name: string;
  createdAt: string;
};
}

export interface ReconciliationListResponse {
  data: Array<Record<string, unknown>>;
  total: number;
  limit: number;
  offset: number;
  source?: string;
}

export interface ReconciliationRow {
  reconciliation_id: string;
  client_gstin?: string;
  mismatch_type?: string;
  risk_label?: string;
  explanation?: string;
  explanation_source?: string;
}

export interface ReviewWriteRequest {
  reconciliation_id: Hex64;
  status: ReviewStatus;
  note: string;
}

export interface ReviewRecord {
  reconciliation_id?: string;
  status: string;
  note: string;
  updated_at?: string | null;
}

export interface DraftResponse {
  draft: string;
  fallback_reason?: string;
  source: string;
  provenance: {
  source?: string;
  audience?: string;
};
}

export interface LocalDataQualityResponse {
  data: Array<Record<string, unknown>>;
  coverage: unknown;
}

export interface ExportSnapshotResponse {
  snapshot_at: string;
  source: string;
  total: number;
  data: Record<string, unknown>;
}

export interface ImportMappingSaveRequest {
  client_gstin?: LooseGstin;
  import_id: Uuid;
  mapping: Record<string, unknown>;
  expected_revision?: number;
}

export interface ImportIngestRequest {
  client_gstin?: LooseGstin;
  import_id: Uuid;
  mapping?: Record<string, unknown>;
  filing_period?: FilingPeriod;
}

export interface ImportRecord {
  import_id: string;
  kind: string;
  client_gstin: string;
  status: string;
  filing_period?: string | null;
  source_document?: {
  sha256?: Hex64;
  extension?: ".csv" | ".xlsx" | ".xls" | ".json" | ".xml";
  bytes?: number;
  uploaded_by?: string | null;
} | null;
}

export interface ManualCorrespondenceRequest {
  kind: "contact" | "reply";
  expected_version: number;
  reference: string;
}

export interface CaseBatchOpenRequest {
  reconciliation_ids: Array<Hex64>;
}

export interface CaseBatchOpenResponse {
  results: Array<{
  reconciliation_id: Hex64;
  case_id?: Uuid;
  outcome: "opened" | "existing" | "unavailable" | "not_actionable";
}>;
}

export interface CaseOpenRequest {
  reconciliation_id: Hex64;
}

export interface CaseVersionRequest {
  expected_version: number;
}

export interface CaseOutreachRequest {
  expected_version: number;
  recipient: string;
  subject: string;
  first_body: string;
  reminder_body: string;
  reminder_at: string;
}

export interface CaseMemoryRequest {
  kind: "contact" | "playbook";
  expected_revision: number;
  value?: string;
  source: string;
  active?: boolean;
}

export interface CaseHandoffRequest {
  owner_user_id: string;
  expected_owner?: string | null;
  note: string;
}

export interface PlannerStep {
  step: number;
  tool: string;
  args?: Record<string, unknown>;
  summary?: string;
  source: string;
  fallback_reason?: string;
  result?: Record<string, unknown>;
}

export interface CaseEvent {
  event_number: number;
  kind: string;
  actor_user_id?: string | null;
  recorded_at: string;
  details: {
  steps?: Array<PlannerStep>;
};
}

export interface CaseRecord {
  id: string;
  client_gstin: string;
  reconciliation_id: string;
  filing_period?: string | null;
  owner_user_id?: string | null;
  evidence_version: number;
  evidence: Array<Record<string, unknown>>;
  signoffs?: Array<Record<string, unknown>>;
  outreach?: Record<string, unknown> | null;
  memory?: Record<string, unknown>;
  events?: Array<CaseEvent>;
}

export interface PeriodCasePage {
  case_count: number;
  next_offset: number | null;
  last_evidence_at?: string | null;
  cases: Array<Record<string, unknown>>;
}

export interface ClosePeriodAssignRequest {
  client_gstin: Gstin;
  filing_period: FilingPeriod;
  owner_user_id: string;
  reviewer_user_id: string;
  due_date: string;
  expected_revision: number;
  note?: string;
}

export type Gstr3bMoney = string;

export interface Gstr3bAmounts {
  igst: Gstr3bMoney;
  cgst: Gstr3bMoney;
  sgst_utgst: Gstr3bMoney;
  cess: Gstr3bMoney;
}

export interface Gstr3bCheckRequest {
  portal: Gstr3bAmounts;
  reported: Gstr3bAmounts;
  return_status: "draft" | "filed";
  source_reference: string;
  expected_revision: number;
  note?: string;
}

export interface ClosePackSignRequest {
  digest: Hex64;
  disposition?: string;
}

export interface IntakeCreateRequest {
  kinds: Array<IntakeKind>;
}

export interface SpeechStatusResponse {
  enabled: boolean;
  ready: boolean;
  reason: string | null;
  model_configured: boolean;
  model_dir_present: boolean;
  model_files_valid: boolean;
  python_dependency_available: boolean;
  inflight: number;
  queued: number;
  max_concurrent: number;
  max_queue: number;
  max_bytes: number;
  max_duration_seconds: number;
  supported_languages: Array<"auto" | "en" | "hi">;
  offline_flags_enforced: boolean;
  native_egress_verified: boolean;
  draft_only: boolean;
  storage_policy: string;
}

export interface SpeechTranscriptResponse {
  text: string;
  language: string;
  duration_seconds: number;
  provenance: "local-speech-to-text";
  draft_only: boolean;
}
