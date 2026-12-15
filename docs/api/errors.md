# FinAgent API Error Envelope & Status Codes

All JSON API errors returned under `/api/v1/*` and the `/api/*` alias follow a uniform envelope:

```json
{
  "error": "Human-readable description of what went wrong.",
  "code": "OPTIONAL_MACHINE_READABLE_CODE",
  "request_id": "550e8400-e29b-41d4-a716-446655440000"
}
```

## Headers Returned on Every Response

| Header | Description |
|---|---|
| `X-API-Version` | Always `"1"` for v1 routes (`/api/v1/*` and `/api/*` aliases). |
| `X-Request-Id` | Echoes the incoming `X-Request-Id` when matching `^[A-Za-z0-9._:-]{1,64}$`, or a server-generated UUIDv4. |

## Standard HTTP Status & Error Codes

| HTTP Status | Typical `code` | Meaning |
|---|---|---|
| `400` | `INVALID_QUERY`, `INVALID_RECONCILIATION_ID`, `INVALID_EVIDENCE_VERSION` | Request query parameters, path parameters, or JSON body failed contract validation or domain constraints. |
| `401` | — | Missing, malformed, expired, or revoked bearer token (`AUTH_MODE=token`). |
| `403` | `FORBIDDEN`, `DEMO_READ_ONLY`, `IMPORTS_DISABLED`, `IMPORTS_LOCAL_ONLY`, `CASE_SIGNOFF_FORBIDDEN`, `CASE_USER_REQUIRED` | Caller lacks client allowlist scope, admin privilege, CA role (`case_role: "ca"`), named user identity, or loopback local-import access. |
| `404` | `CASE_NOT_FOUND` | Reconciliation item, case, close period, import receipt, signed pack version, or intake link was not found within tenant scope (also used on cross-tenant detail lookups to avoid resource existence leaks). |
| `409` | `CASE_EVIDENCE_CHANGED`, `CASE_LOCAL_EVIDENCE_UNAVAILABLE`, `LOCAL_IMPORT_BLOCKED` | Optimistic concurrency version mismatch (`expected_version`, `expected_revision`, `expected_owner`), duplicate resource/receipt, pending local quarantine blocking ledger reads, or import not yet completed. |
| `412` | — | Signed close-pack digest mismatch (`inputs or case history changed`). |
| `413` | — | Uploaded file exceeds allowed byte cap or close-pack JSON payload exceeds size limit. |
| `415` | — | Uploaded workbook extension, MIME type, or magic bytes are unsupported. |
| `422` | `CASE_NOT_VERIFIED` | Semantic precondition failed (e.g., case lacks verified `CLEAN_MATCH` + both source row IDs, missing carry-forward disposition, or statement recipient/period mismatch). |
| `429` | `RATE_LIMITED`, `DRAFT_BUSY` | Rate limit or concurrency cap exceeded; check `Retry-After`. |
| `503` | `DATA_SOURCE_UNAVAILABLE`, `REVIEW_STORAGE_UNAVAILABLE`, `CASE_STORAGE_UNAVAILABLE`, `CASE_UNAVAILABLE`, `LOCAL_PIPELINE_UNAVAILABLE`, `BENCHMARK_UNAVAILABLE` | Upstream BigQuery warehouse, Redis/SQLite store, Python worker, or mailbox backend is unavailable. |
