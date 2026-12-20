# Guided checklist: live Gmail mailbox verification

Use this checklist for a human-operated live-mailbox trial with **dedicated test accounts and synthetic case data only**. Never use real client/vendor data or production mailboxes.

## 1. Prerequisites and environment

- [ ] Start in **token mode** (`AUTH_MODE=token`, `DEMO_MODE` unset/false). Open mode and demo mode force the simulated mailbox even if `CASE_GMAIL_*` variables are set.
- [ ] Configure a dedicated test Gmail sender (`gmail.send` + `gmail.readonly` scopes) and a separate controlled test recipient mailbox:
  - `CASE_GMAIL_TENANT`: active firm tenant ID (must match the test case tenant)
  - `CASE_GMAIL_SENDER`: dedicated test sender email address
  - `CASE_GMAIL_RECIPIENTS`: comma-separated allowlist containing only the test recipient email address
  - OAuth credentials: `CASE_GMAIL_REFRESH_TOKEN`, `CASE_GMAIL_OAUTH_CLIENT_ID`, `CASE_GMAIL_OAUTH_CLIENT_SECRET` (or `CASE_GMAIL_ACCESS_TOKEN` for a short session)
- [ ] Run `node scripts/check-providers.cjs` and confirm `"gmail_sender_identity":"sender_verified"` in the JSON output (note: `check-providers.cjs` exits with code `1` if `GEMINI_API_KEY` is unconfigured, even when `gmail_sender_identity` is `"sender_verified"`).

## 2. Send and thread check (first email + reminder)

- [ ] Open a synthetic `MISSING_IN_2B` case in **Invoice Detail**, approve outreach to the allowlisted test recipient, and set a short reminder delay (e.g. 2 minutes) if testing threading.
- [ ] Confirm the worker sends the first email and records `state: "sent"`, non-empty `provider_id`, and non-empty `thread_id`.
- [ ] Confirm `checkThread` before any reply returns `{"reply":null,"bounce":false}`.
- [ ] *(Optional silence check on a separate synthetic case)* Wait past the reminder due time without replying; confirm the reminder sends once in the **same** `thread_id` with `In-Reply-To` and `References` pointing to the first `Message-ID`.

## 3. Real reply and reminder cancellation

- [ ] On a fresh synthetic case where the first email was sent and the reminder is still `queued`, send a **real reply** from the test recipient mailbox to that thread.
- [ ] Wait for the worker poll interval (or trigger a poll tick) and confirm:
  - `reply_id` and `replied_at` are recorded on the case outreach record.
  - The queued reminder transitions to `state: "canceled"` with `reason: "reply_received"`.
  - Advancing past the reminder due time does **not** send the reminder.

## 4. Restart recovery

- [ ] On a fresh synthetic case, approve outreach and let the worker send the first email (`provider_id` and `thread_id` persisted in SQLite, reminder `queued`).
- [ ] Stop the server/worker process completely, then start a new server/worker process against the same SQLite data directory.
- [ ] Confirm the restarted worker does **not** re-send the first email (`provider_id` and `thread_id` remain unchanged).
- [ ] Send a real reply from the test recipient mailbox while or after the process restarts, and confirm the restarted worker detects the reply and cancels the queued reminder.

## 5. Record evidence (sanitized)

- [ ] Update row **V32** in [docs/verification-register.md](verification-register.md) with the test date, revision, and sanitized pass/fail outcomes (`ok:true`, `hasId:true`, `hasThreadId:true`, `threadedSameThread`, `replyDetected`, `reminderCanceled`, `restartRecovered`) without email addresses, tokens, or message bodies.
