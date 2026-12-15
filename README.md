# FinAgent

**A monthly GST close workspace for Indian chartered accountant firms.**

FinAgent helps associates reconcile each client’s purchase register against GSTR-2B, follow up with suppliers and hand the work to a CA for review. The reviewer can trace a decision back to the invoice, the statement and the evidence available at sign-off.

[Try the hosted demo](https://finagent-demo.onrender.com/) · [Watch the walkthrough](https://www.youtube.com/watch?v=-6n_JNX068A) · [Run locally](#run-locally) · [Read the tester guide](docs/tester-guide.md)

> **Preview for evaluation.** Use synthetic records only. The demo uses a scripted investigation and a simulated mailbox. The hosted build may differ from this branch. Run locally to try the code in this checkout.

## A supplier says they fixed an invoice. Can you close the case?

A purchase appears in the books, but the invoice is missing from GSTR-2B. The supplier replies that they corrected it. That reply stops the reminder. The case stays open until the team checks fresh evidence.

Try this from the **Firm Close Board** in the local demo.

| Step | What to try | What to look for |
| --- | --- | --- |
| 1. Investigate | Choose **Open supplier case**. | Compare the purchase and statement evidence. Check the input tax credit (ITC) at risk. |
| 2. Follow up | Review the first email and one reminder. Choose **Approve both messages**, then **Process queued actions**. | The approval covers the specific messages you reviewed. |
| 3. Check the reply | Choose **Simulate supplier reply**, then **Load unchanged statement**. | The reminder stops. The missing invoice still needs attention. |
| 4. Verify the correction | Choose **Load corrected statement**, review the match and select **Sign off and close**. | The corrected evidence supports closing this invoice case. |
| 5. Review the period | Return to the board and choose **Review close pack**. Record what to carry forward, then **Sign this version**. | Download the PDF to see the evidence and decisions for that version. |

Closing an invoice and signing a client’s period are separate decisions. If the evidence changes before sign-off, the reviewer must review the updated version.

## What the team can do

- **Manage client intake.** Track missing statements across clients, import purchase registers and GSTR-2B, and inspect accepted rows and exclusions. The TallyPrime path reads supported XML exports.
- **Work through exceptions.** Use the ledger to find missing invoices, duplicates, timing differences and amount mismatches. Review data-quality flags separately from financial exposure.
- **Prepare communications.** Draft supplier follow-ups and client explanations in English or Hindi. The backend fills monetary placeholders from the case record.
- **Review the close.** Inspect case history, supplier activity and remaining exceptions. Keep the signed version of the close pack as PDF or JSON.

### What the agent can decide

The investigation agent can use up to five read-only steps to inspect the case, statement coverage, invoice differences, supplier history, prior periods and outreach status. It proposes a next action. A person approves outreach and a CA signs off.

Office mode defaults to rules. Local Ollama and opt-in cloud Gemini require separate configuration. Failed model calls can fall back to rules or templates. Check the source shown for each result.

See the [AI evaluation guide](docs/ai-eval.md), [local model setup](docs/local-ai-setup.md) and [data inventory](docs/privacy/inventory.md) before enabling a provider. The [verification register](docs/verification-register.md) tracks open checks, including real model performance, live Gmail and clean-PC installation.

## Run locally

Use **Node.js 24**, **Python 3.12** and **SQLite 3.39+**. Run the commands in a fresh Python virtual environment. The synthetic demo needs no API keys, BigQuery account or email credentials.

```sh
git clone https://github.com/abhinavtiwary15/FinanceAgent.git
cd FinanceAgent
npm ci
python -m pip install -r pipeline/requirements.txt
npm run build
npm run demo:agent
```

Open the printed `http://127.0.0.1:<port>/#/close` address. Look for three cases covering a missing statement, a duplicate and a supplier investigation. Use **Reset demo** to start again or **Ctrl+C** to stop the server.

### Windows options

| Goal | Command from the repository root |
| --- | --- |
| Launch the browser demo with setup assistance | `npm run try:demo` |
| Try separate staff accounts and device pairing on one PC | `npm run try:office` |
| Open a temporary sample office in Electron after building | `npm run desktop:sample` |

For the first two commands, follow the [PowerShell 7.4+ setup guide](docs/tester-guide.md). For a separate office host, read the [host setup and recovery guide](desktop/office-host-readme.md).

<details>
<summary>Advanced Windows setup, network pairing and packaging</summary>

### Local office identity preview

For a single-machine development trial, start from a new directory outside
the bundled data and a terminal without cloud provider settings:

```powershell
$env:AUTH_MODE = 'office'
$env:DECISIONFORGE_DATA_DIR = Join-Path $env:LOCALAPPDATA 'FinAgent-Office-Preview'
$env:DECISIONFORGE_TENANT = 'office-preview'
$env:DECISIONFORGE_SERVE_WEB = 'true'
New-Item -ItemType Directory -Force $env:DECISIONFORGE_DATA_DIR | Out-Null
node scripts/office-users.cjs enroll reviewer ca 29AAAAA0000A1Z5 --admin
node scripts/office-users.cjs enroll preparer associate 29AAAAA0000A1Z5
node server.js
```

Sign in at `http://127.0.0.1:3001/sign-in` with the key printed for that user.
Each enrollment or rotation prints a key once. Handle it as a password and
avoid saving terminal output containing keys. Use the same office environment
with `node scripts/office-users.cjs rotate USER` or `disable USER` to replace
a key or revoke an account. After restoring an office backup, rotate the
keys for active accounts before use.

For a development trial over the office network, use a TLS certificate with
the host's private IPv4 address in its IP subject alternative name. Store
the private key on the host with restricted filesystem permissions. Remove
separate `PORT` and `DECISIONFORGE_BIND_HOST` overrides and configure, for example:

```powershell
$env:DECISIONFORGE_OFFICE_ORIGIN = 'https://192.168.1.25:3443'
$env:DECISIONFORGE_OFFICE_CERT = 'C:\FinAgentOffice\host-cert.pem'
$env:DECISIONFORGE_OFFICE_KEY = 'C:\FinAgentOffice\host-key.pem'
node server.js
```

On the second PC, use the SHA-256 fingerprint shown by the host console
and verified through a trusted channel:

```powershell
npm run desktop:join -- --join=https://192.168.1.25:3443 --pin='<SHA-256 fingerprint>'
```

The desktop validates the certificate fingerprint, host IP and expiry
before showing the pairing screen. On the host, use the same office
environment to issue a one-time code:

```powershell
node scripts/office-users.cjs pair-code 'Reviewer workstation'
node scripts/office-users.cjs devices
node scripts/office-users.cjs revoke-device '<device ID>'
```

Enter the code in the paired desktop within 10 minutes. The enrolled
desktop can then show the existing sign-in screen. Each staff member signs
in with their own access key. After restoring a backup, provision new
device codes as well as new staff keys. The host still uses the developer
setup commands above.

### Windows staff installer

On Windows x64 with PowerShell 7 and Inno Setup 6 installed, run
`./desktop/package-windows.ps1 -Preview` for an unsigned internal preview.
The installer is saved in `dist-desktop/` alongside the printed SHA-256
digest. The installed staff launcher includes Electron and opens a form for
the office address and certificate fingerprint. A staff PC does not need
Node, Python, Git or a copy of this repository. The firm host runs separately.

For a signed release, set `FINAGENT_SIGNTOOL` to the Windows SDK
`signtool.exe` path and `FINAGENT_SIGN_THUMBPRINT` to the publisher
certificate thumbprint in the build account's certificate store. Run
`./desktop/package-windows.ps1` without `-Preview`.
The release script calls the configured signing and verification tools. No
trusted signed release installer has been verified. On managed PCs, the firm's
application control policy must trust the publisher for installed modules as
well as the installer.

### Standalone Windows office host

Build the frontend, then run `./desktop/package-office-host.ps1` in
PowerShell 7 on Windows x64. The build uses a signed OpenJS Node.js 24
runtime, a checksum-verified Python embed archive and hash-locked workbook
wheels. The ZIP in `dist-desktop/` contains the finished frontend, local
host and both runtimes. Extract it on the host PC and follow the included
`OFFICE-SETUP.md`. The extracted host does not need a separate Node,
Python or npm installation.

The host package supports foreground operation and optional Windows Task
Scheduler startup. Office network setup requires a firm TLS certificate and
initial user provisioning. The host creates encrypted offline backup files
with a separate recovery passphrase. See
[the host setup guide](desktop/office-host-readme.md).

</details>

## Development

The [React and Vite workspace](src/features/) talks to a [shared Express app](server/app.js). The [Python pipeline](pipeline/) parses source files and scores reconciliation results. The [desktop client](desktop/) connects staff to an office host.

| Command | Purpose |
| --- | --- |
| `npm run server` and `npm run dev` | Start the API and Vite in separate terminals for development. |
| `npm run lint` and `npm run typecheck` | Check code style and types. |
| `npm run contract:check` | Check the API contract against the generated specification. |
| `npm test` | Run Node and Python tests. |
| `npm run demo:agent -- --smoke` | Check the seeded demo without an interactive walkthrough. |
| `npm run test:browser` and `npm run test:demo` | Exercise the workspace and demo in Chrome. |

See the [CI workflow](.github/workflows/ci.yml) for test dependencies and environment settings.

## Reference

- [Architecture](docs/architecture.md) · [Technical decisions](docs/decisions.md) · [Design system](docs/DESIGN.md)
- [OpenAPI contract](docs/api/openapi.yaml) · [API errors](docs/api/errors.md) · [API changelog](docs/api/CHANGELOG.md)
- [Synthetic acceptance kit](docs/acceptance-kit/README.md) · [GST amendment handling](docs/gst-rules/amendments.md) · [Privacy gaps](docs/privacy/gaps.md)

## Contributors

- Abhinav Tiwary
- Kriti Kumari ([Kriti-here](https://github.com/Kriti-here))

## License

FinAgent is licensed under the [MIT License](LICENSE).

### Third-party assets

Runtime frontend, font, icon, and backend packages declare the following licenses in their installed `package.json` metadata (or bundled font license files):

- **Fonts (NPM & bundled):** `@fontsource-variable/fraunces` (`OFL-1.1`), `@fontsource/ibm-plex-mono` (`OFL-1.1`), `@fontsource/ibm-plex-sans` (`OFL-1.1`), plus self-hosted `Cormorant Garamond`, `Manrope`, and `Noto Sans Devanagari` under `public/fonts/OFL-*.txt` (SIL Open Font License 1.1).
- **Icons & UI / 3D / Charts:** `material-symbols` (`Apache-2.0`), `lucide-react` (`ISC`), `react` / `react-dom` (`MIT`), `three` (`MIT`), `@react-three/fiber` (`MIT`), `@react-three/drei` (`MIT`), `recharts` (`MIT`), `lenis` (`MIT`).
- **Backend & Data Packages:** `@google-cloud/bigquery` (`Apache-2.0`), `express` (`MIT`), `cors` (`MIT`), `csv-parse` (`MIT`), `multer` (`MIT`), `pdfkit` (`MIT`).
- **Animation (`gsap`):** `gsap` (`3.15.1`) is governed by its own non-MIT custom license declared as `"Standard 'no charge' license: https://gsap.com/standard-license."` rather than an OSI open-source license; review those terms before commercial redistribution.
