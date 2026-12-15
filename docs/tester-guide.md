# Try FinAgent on one Windows PC

Use synthetic data only. The demo uses a scripted planner, a simulated mailbox, and synthetic records. Approving a demo message exercises the approval and queue without sending real email. Office adds local HTTPS, device pairing, separate staff accounts, an import ledger and reviewer permissions. Speech and local AI need separate setup outside this guide.

## Setup

1. Install PowerShell 7.4 or later, Node.js 24 LTS and Python 3.12. Enable Python on PATH during installation. Open **PowerShell 7** from the Start menu and run:

   ```powershell
   $PSVersionTable.PSVersion
   node --version
   python --version
   ```

   Check for PowerShell 7.4 or later, Node v24 and Python 3.12. Keep at least 2 GB free on the drive with your checkout and the drive with your Windows temporary folder.
2. Open the FinAgent checkout folder in File Explorer. Right-click inside the folder and choose **Open in Terminal**. If the terminal opens a different shell, type `pwsh`. Run:

   ```powershell
   Get-Location
   Get-Item package.json
   ```

   The location should be the FinAgent folder, and PowerShell should list [package.json](../package.json).
3. Start the demo using the command below. The first launch may download packages and build the page. Allow it to finish. The terminal prints a local web address and opens your default browser. If a browser does not open, paste the printed address into it.

   ```powershell
   npm.cmd run try:demo
   ```

## Demo walkthrough (estimated 15 minutes, UNVERIFIED)

1. Read the three blockers on the **Firm Close Board**. Find the missing GSTR-2B statement, duplicate review and supplier follow-up.
2. Choose **Open supplier case**. Read the investigation and draft before choosing **Approve both messages**. Choose **Process queued actions**.
3. Choose **Simulate supplier reply**, then **Load unchanged statement** and **Load corrected statement**. Compare the case before and after each replacement.
4. Try **Sign off and close** when available. Return to the close board, choose **Review close pack**, review the evidence, and enter a carry-forward decision such as **Review the remaining unmatched statement row next month**. Then try **Sign this version** and **Download version 1 PDF**.
5. Press **Ctrl+C** in the terminal. If npm asks whether to terminate the batch job, answer **Y**. Close the demo browser tab.

## Office walkthrough (estimated 30 minutes, UNVERIFIED)

Use a regular PowerShell 7 terminal. This single-PC trial skips installing a signed package, LAN setup, system certificate trust and scheduled startup. Those release checks, reboot and backup/restore are outside this trial. The steps below tell you what to check and where to record a failure.

1. Run:

   ```powershell
   npm.cmd run try:office
   ```

   Look for **Acceptance kit verified (7 files)**, then a loopback HTTPS address, two short-lived pairing codes and two sign-in keys. The terminal also shows the temporary copy of the [acceptance kit](acceptance-kit/README.md).
2. Open the printed address in a normal Chrome or Edge window and in a separate Incognito or InPrivate window. Check that the address is the exact `https://127.0.0.1` address and port printed by the script. If your browser warns about the temporary self-signed certificate, follow the certificate troubleshooting row. Pair both windows within 10 minutes. Use the associate pairing code and sign-in key in the normal window, and the reviewer pairing code and key in the private window. Signing in should open the office.
3. As **associate-1**, go to **Imports & reporting → Import Purchase Register**. Use GSTIN `29AAAAA0000A1Z5` and source **Purchase Register**. Select [tally-purchase-vouchers.xml](acceptance-kit/tally-purchase-vouchers.xml) from the copied kit, choose **Stage file**, and check for two of three vouchers accepted. Choose **Commit import** and check the receipt. Try **Download original source**. To compare its hash against [SHA256SUMS.txt](acceptance-kit/SHA256SUMS.txt), use PowerShell and substitute the downloaded file path.

   ```powershell
   Get-FileHash -Algorithm SHA256 -LiteralPath (Read-Host 'Paste the downloaded file path without quotes')
   ```

4. Choose **Start another import**, then source **GSTR-2B**, and stage and commit [gstr2b-initial.json](acceptance-kit/gstr2b-initial.json). In **Reconciliation → GST Reconciliation Ledger**, check that INV-ACC-001 is clean and INV-ACC-002 has an amount mismatch. Select INV-ACC-002 and choose **Open selected cases (1)**.
5. As **reviewer-1**, open **Firm overview → Firm Close Board**. Find March 2026. Use **Edit assignment** to set owner **associate-1**, CA reviewer **reviewer-1** and due date **2026-04-20**. Save. In the associate window, check that the close pack omits **Record cross-check** and **Sign qualified pack**.
6. In the reviewer window use **Review close pack → Record cross-check**. Select **Draft** and use reference `GSTN-2026-03-ACC`. Enter auto-populated values `1800, 1350, 1350, 0` and return values `1800, 1800, 1800, 0`. Try saving without a reason, then add **INV-ACC-002 difference under vendor follow-up** and save again. Check that only the second attempt saves.
7. For the qualified pack, enter **Carry forward INV-ACC-002 and the excluded optional voucher to 2026-04**. Try **Sign qualified pack**, then download version 1 JSON and PDF. Record the JSON file hash using the command from step 3. Optional checklist follow-up. Import [gstr2b-replacement.json](acceptance-kit/gstr2b-replacement.json) and check for a changed-evidence warning on the signed pack. Import [gstr2b-partial-cdnr.json](acceptance-kit/gstr2b-partial-cdnr.json) and look for a skipped unsupported section. The full stale-sign-off exercise with two reviewer sessions is outside this walkthrough.
8. Press **Ctrl+C** in the terminal and answer **Y** if npm asks to terminate the batch job. The script removes its temporary office, certificate and copied kit. Close both browser windows. Keep any downloaded results only if you need them for your notes.

## What to record

| Check | Pass or fail | Notes (expected and observed) | Screenshot name |
|---|---|---|---|
| Demo blockers, mail simulation and corrected statement | | | |
| Office pairing and separate roles | | | |
| Tally import, original hash and mismatch case | | | |
| Reviewer cross-check and qualified pack downloads | | | |
| Stop and temporary office removal | | | |

Keep keys, pairing codes and browser storage out of screenshots. Add the date and the step number to each note.

## Troubleshooting

| What you see | What to do |
|---|---|
| Office port in use | Run `npm.cmd run try:office -- -Port 3444`. Use the new address printed by the terminal. |
| Missing Python package or pip | Check `python --version`. If pip is missing, run `python -m ensurepip --upgrade`, then retry with internet access (empty-Python installation is **UNVERIFIED**). |
| Antivirus or Windows app control blocks a file | Record the product name and error. Ask the PC administrator to review the download or execution block. Keep protection enabled. You can ask them for an approved checkout or PC. |
| Browser certificate warning | Check the exact printed loopback address and port. On this disposable host only, use the browser's **Advanced** or equivalent one-time continuation if available (enterprise-managed browser continuation is **UNVERIFIED**). If policy blocks it, stop and record the warning. The non-admin trial never installs a trusted root. Installing organization-wide trust may require an administrator and is outside this walkthrough. |
| SQLite too old | Install the official Node.js 24 and Python 3.12 distributions, reopen PowerShell and try again. The launchers check the SQLite bundled in both runtimes. |

To ask an AI agent for help, paste the failing step, the command, and the relevant error lines from the PowerShell console. For a browser failure include the visible message and step number. Remove keys, pairing codes, certificate private key text and any private paths before sharing. Avoid pasting the entire Office console.

