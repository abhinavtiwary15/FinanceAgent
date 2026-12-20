# FinAgent

FinAgent reconciles Purchase Register invoices against GSTR-2B, isolates data-quality exceptions, groups Input Tax Credit exposure by supplier risk, and supports human-approved agent case investigation and CA close-pack sign-off. The React + Vite web application (`/`, `/docs`, `/#/dashboard`, `/sign-in`), Node.js Express backend (`server/app.js`), and Python ingestion/scoring pipeline can run locally or on separate cloud/serverless targets.

Repository: <https://github.com/abhinavtiwary15/FinanceAgent>

## Quick Start (Interactive Demo — No Token Required)

Requires Node.js 24, Python 3.12, and SQLite 3.39+.

```sh
npm ci
python -m pip install -r pipeline/requirements.txt
npm run build
npm run demo:agent
```

Open the printed `http://127.0.0.1:<port>/#/close` URL directly. `npm run demo:agent` starts in synthetic `AUTH_MODE=open` mode (synthetic open-demo session, simulated mailbox, scripted planner, and **Reset demo** control). Production deployments use `AUTH_MODE=token` by default.

### Windows desktop preview

After installing the development dependencies and building the frontend, run
`npm run desktop:sample` to open a temporary synthetic office in Electron.
It uses the local Node and Python development runtimes and the same scripted
planner and simulated mailbox as the browser demo. Use sample records only.
`npm run test:desktop` checks the close board in a hidden Electron window.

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

## Scripts

- `npm run server` / `npm run dev` — Run Express API (`:3001`) and Vite dev server (`:3000`, proxying `/api`)
- `npm run build` — Build frontend bundle into `dist/`
- `npm run start` — Start Express server (`server.js`)
- `npm run lint` / `npm run typecheck` — Run ESLint and strict JS `tsc --noEmit`
- `npm test` — Run Node (`tests/{api,agent,ingest,ui,e2e}`) and Python (`pytest`) suites
- `npm run test:browser` — Run Chrome browser end-to-end tests (set `CHROME_PATH` if non-default)
- `npm run test:demo` / `npm run test:pilot` — Run interactive Chrome demo and HTTPS pilot smoke suites
- `npm run demo:agent -- --smoke` — Verify seeded synthetic close-board cases
- `npm run check:data` / `npm run check:links` / `npm run check:portability` / `npm run contract:check` — Validate offline datasets, docs links, test portability, and OpenAPI 3.1 contract

## Release & Verification Scope (`v1.0.0`)

`package.json` targets `1.0.0` for synthetic-data evaluation and local/office preview workflows. Automated dataset validation, link/portability checks, synthetic amendment/note tests, fake-Ollama multi-step investigation, and synthetic Chrome speech replay are verified; clean-PC Windows installer/host trials, code signing, physical LAN pairing, CA domain review, real-model Ollama/speech trials, and live external integrations remain `UNVERIFIED` or `BLOCKED` on `dev/office-suite`.

## Project Structure

- `server.js`, `api/index.js` — Thin HTTP and Vercel serverless entry points
- `server/` — Composition (`app.js`), centralized env config (`config/`), middleware, domain routers (`routes/`), services, stores, workers, AI adapters (`ai/`), and ingestion helpers (`ingest/`)
- `src/` — Root shell plus domain-grouped `src/features/` and `src/shared/`
- `pipeline/` — Python CSV/XLSX parser, canonical GST reconciler, BigQuery loader, and pytest suite
- `tests/` — Domain-organized `api/`, `agent/`, `ingest/`, `ui/`, `browser/`, and `e2e/` suites

## Documentation

- [Architecture & State Diagrams](docs/architecture.md)
- [OpenAPI 3.1 Contract](docs/api/openapi.yaml) | [API Errors](docs/api/errors.md) | [API Changelog](docs/api/CHANGELOG.md)
- [Technical Decisions Log](docs/decisions.md)
- [Design System & Brand Tokens](docs/DESIGN.md)
- [Tester Guide](docs/tester-guide.md)

## Contributors

- Abhinav Tiwary
- Kriti (`Kriti-here`)

## License

FinAgent is licensed under the [MIT License](LICENSE).

### Third-party assets

Runtime frontend, font, icon, and backend packages declare the following licenses in their installed `package.json` metadata (or bundled font license files):

- **Fonts (NPM & bundled):** `@fontsource-variable/fraunces` (`OFL-1.1`), `@fontsource/ibm-plex-mono` (`OFL-1.1`), `@fontsource/ibm-plex-sans` (`OFL-1.1`), plus self-hosted `Cormorant Garamond`, `Manrope`, and `Noto Sans Devanagari` under `public/fonts/OFL-*.txt` (SIL Open Font License 1.1).
- **Icons & UI / 3D / Charts:** `material-symbols` (`Apache-2.0`), `lucide-react` (`ISC`), `react` / `react-dom` (`MIT`), `three` (`MIT`), `@react-three/fiber` (`MIT`), `@react-three/drei` (`MIT`), `recharts` (`MIT`), `lenis` (`MIT`).
- **Backend & Data Packages:** `@google-cloud/bigquery` (`Apache-2.0`), `express` (`MIT`), `cors` (`MIT`), `csv-parse` (`MIT`), `multer` (`MIT`), `pdfkit` (`MIT`).
- **Animation (`gsap`):** `gsap` (`3.15.1`) is governed by its own non-MIT custom license declared as `"Standard 'no charge' license: https://gsap.com/standard-license."` rather than an OSI open-source license; review those terms before commercial redistribution.
