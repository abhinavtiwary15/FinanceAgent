# Office-host breach and incident checklist

**DRAFT FOR REVIEW BY A QUALIFIED ADVISER.** This is an operational checklist. Use the [source and commencement note](legal-sources.md) when an adviser determines the firm’s actual notification and retention duties. Populate contact names, escalation routes and authority levels before use.

## Detect and contain

- [ ] Open an incident record. Capture detection time and timezone, incident owner, systems, initial indicators and actions. Use an internal reference in general chat.
- [ ] Identify the affected host, staff devices, clients, date ranges, imports, close packs, backups, exports, external mail and AI mode. Distinguish suspected from confirmed access.
- [ ] Isolate affected endpoints as appropriate and stop or restrict exposed office services. Preserve volatile evidence before changes where safe. Freeze outbound case actions and switch away from cloud if needed. A policy change does not recall previous requests.
- [ ] Revoke lost device enrolments, disable affected users and rotate staff keys. Rotate the Gemini credential, TLS key and certificate pin if in scope. Revoke exposed links where enabled and re-pair only known workstations through a trusted channel.

## Preserve and assess

- [ ] Collect only necessary evidence. Preserve the office profile, data directory including SQLite WAL/SHM files, relevant logs/console records, Windows event and scheduler history, AI policy events, backups and export records. Coordinate image or consistent SQLite capture with incident responders. Do not copy a running database as though it were a verified snapshot.
- [ ] Hash copies and record who handled them, when, where and why. Restrict and encrypt evidence storage. Preserve the original and investigate a copy. Keep bearer keys, raw client data and identifying details out of general tickets and chat.
- [ ] Evaluate whether source rows, notes, phone/address details, downloaded packs, credentials or cloud observations were accessed, changed, lost or disclosed. Check affected periods, actors, destinations and likelihood of harm. Ask providers or mail administrators for relevant evidence under the firm's procedures.

## Decide notifications and restore

- [ ] Promptly consult the firm’s assigned adviser. Record which client, individual, authority, insurer, provider or contractual notifications apply, the clock trigger and applicable timeline, who owns delivery and what was sent. If uncertain, escalate with the facts and keep the decision pending. This checklist gives no statutory clock.
- [ ] Restore to a new controlled directory using a verified archive. Check integrity, source files and signed pack digests. Expect restoration to hold queued sends and revoke old intake links, staff keys and pairings. Issue new credentials, verify restored client assignments and confirm the restored AI policy before adding a cloud credential. Check that deleted or held data has not been silently republished.
- [ ] Reopen access in stages. Verify the known TLS fingerprint, authorised roles, correct tenant/client scope, local data readiness, absence of held outbound actions and contained egress before staff resume. Record a reviewer and closure decision.
- [ ] Complete root-cause and follow-up actions, evidence retention and any updates owed to affected parties. Rehearse the revised checklist using synthetic data.

[Office recovery and certificate instructions](../../desktop/office-host-readme.md) · [Restore controls](../../scripts/local-state.cjs) · [AI policy](../../server/ai/office-policy.js)
