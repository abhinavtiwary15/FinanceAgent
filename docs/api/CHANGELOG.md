# FinAgent API Changelog & Versioning Policy

## v1 (Current)

- **Canonical base path:** `/api/v1/*` (and `/api/v1/client-intake/*` for scoped upload tokens).
- **Backwards-compatible alias:** `/api/*` (and `/api/client-intake/*`) remains mounted with identical behavior during v1; callers should migrate to `/api/v1/*`.
- **Headers:** Every API response sets `X-API-Version: 1` and `X-Request-Id` (`X-Request-Id` also appears inside JSON error bodies as `request_id`).
- **Backwards compatibility:** Additive response fields may be added in v1 minor revisions without breaking existing clients. Breaking payload changes will only ship under `/api/v2`.

## Proposed v2 Cleanups (Not Yet Implemented)

While documenting v1, the following existing response shape and pagination inconsistencies were left untouched in v1 to preserve strict backwards compatibility, and are slated for `/api/v2`:

1. **Consistent collection envelopes:**
   - Currently `GET /clients`, `GET /analytics/risk-by-client`, `GET /analytics/trend`, `GET /vendor-summary`, and `GET /benchmark` return bare JSON arrays in live/BigQuery mode, while `GET /reconciliation`, `GET /close-periods`, `GET /import-exceptions`, and `GET /imports/:id/results` return `{ data: [...], ... }` pagination objects (and `GET /data-quality` returns either a bare array in BigQuery mode or `{ data, coverage: 'local_only' }` in local mode).
   - **v2 proposal:** Standardize every list/analytics endpoint to `{ data: [...], total, limit, offset, next_cursor?, source? }`.
2. **Unified error `code` presence:**
   - Some v1 `400`/`403`/`404` domain responses include `{ error, request_id }` without a `code` field (e.g., `POST /clients`, `POST /close-periods/:id/pack/sign`).
   - **v2 proposal:** Require a non-empty SCREAMING_SNAKE_CASE `code` on every `4xx`/`5xx` JSON error response.
3. **Cursor pagination on high-volume exports and ledgers:**
   - v1 caps `/reconciliation` at `MAX_OFFSET = 100000` and `/exports` at `MAX_ROWS = 5000`.
   - **v2 proposal:** Add opaque keyset cursor pagination across `/reconciliation` and streaming NDJSON/CSV exports.
