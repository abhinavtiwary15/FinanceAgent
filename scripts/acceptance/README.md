# Manual acceptance Chrome replays

These aids cover the Ledger and stale-sign-off steps in the v0.9 release checklist. They require a running private HTTPS office host with a disposable synthetic workspace, Node 24, locked repository dependencies (`npm ci`) and Google Chrome. Run from the repository root. They are outside `npm test` and do not establish signed installer, reboot or physical LAN acceptance.

Enroll the associate and CA for the kit client and issue a separate pairing code for each session. Use the configured HTTPS origin. Chrome must trust the host certificate. For a disposable loopback fixture only, automation may set `ACCEPTANCE_CERT_SPKI` to the exact base64 SHA-256 digest of the fixture certificate’s public key. Never share keys, pairing codes or authorization headers. In a fresh PowerShell 7 session, supply the values using masked prompts.

```powershell
$env:ACCEPTANCE_OFFICE_URL = Read-Host 'Private HTTPS office URL'
$env:ACCEPTANCE_ASSOCIATE_KEY = Read-Host 'Synthetic associate key' -MaskInput
$env:ACCEPTANCE_ASSOCIATE_PAIR = Read-Host 'Associate pairing code' -MaskInput
$env:ACCEPTANCE_REVIEWER_KEY = Read-Host 'Synthetic CA key' -MaskInput
$env:ACCEPTANCE_REVIEWER_PAIR_A = Read-Host 'CA session A pairing code' -MaskInput
$env:ACCEPTANCE_REVIEWER_PAIR_B = Read-Host 'CA session B pairing code' -MaskInput
node scripts/acceptance/office-chrome.cjs all
```

- `ledger` runs Steps 12–13 on a fresh synthetic workspace and only uses the associate session.
- `stale` runs Step 17 using both CA sessions. First complete Steps 12–16, leaving the initial mismatch and signed pack v1 in place.
- `all` runs both replays on a fresh synthetic workspace. It assigns the period and signs a synthetic qualified pack over the local API as setup for Step 17. It does not exercise the manual GSTR-3B form.

Close the PowerShell session afterward to discard its credentials. Pairing codes are single use. Start each `all` or `ledger` run with a fresh synthetic workspace.
