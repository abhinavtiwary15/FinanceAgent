# Local AI Setup (Ollama on Windows Office Host)

FinAgent supports local **grounded drafts** (`GET /api/v1/communication/draft`) and **`/api/tags` reachability probing** (`GET /api/v1/local-ready`) via **Ollama** in `local` AI policy mode. By default, the adapter binds strictly to loopback (`http://127.0.0.1:11434`) and sends `options.num_gpu = 0` (**CPU-only mode**).

- **Local investigations:** The gateway uses the same read-only tool allow-list and validates one tool selection per step. The loop runs at most five steps. On failure, the current and remaining steps use rules. The trace labels each step and marks a run with both sources as mixed. Legacy local-model labels remain qualified in the UI. The test server exercised the Ollama assistant tool call and tool-result message format. [Ollama tool calling](https://docs.ollama.com/capabilities/tool-calling)
- **Live Ollama execution and daemon egress are `UNVERIFIED` in this repository:** Ollama is not installed on the development machine. All adapter tests use mocked HTTP / loopback fake servers.

## 1. Hardware Requirements & Recommended Tiers (`UNVERIFIED`)

The tiers and latency expectations below are **UNVERIFIED** estimates (not benchmarked on a real model in this repo). Run `detectHardware()` in `server/ai/providers/ollama-client.js` or check Windows System Information (`RAM`, CPU cores, free disk) before pulling a model:

| Tier (`UNVERIFIED`) | Minimum RAM | Minimum CPU Cores | Minimum Free Disk | Execution Default |
|---|---|---|---|---|
| Compact 3B–4B (4-bit quantized) | 8 GB | 4 cores | 6 GB | CPU-only (`num_gpu: 0`) |
| Standard 7B–8B (4-bit quantized) | 16 GB | 8 cores | 10 GB | CPU-only (`num_gpu: 0`) |

- **CPU-only default:** FinAgent sends `options.num_gpu = 0` on every `/api/chat` request unless `FINAGENT_OLLAMA_GPU=true` is explicitly set on the host.
- **Time limits:** Set `FINAGENT_OLLAMA_PLAN_STEP_MS` (default 15,000 ms) and `FINAGENT_OLLAMA_PLAN_TOTAL_MS` (default 60,000 ms) in the FinAgent process environment. The packaged launcher forwards both settings. Each step shares its budget across the model policy check and chat, within the total deadline. Invalid values use the defaults. These CPU-oriented defaults are **UNVERIFIED** for a real model. Draft timeout behavior is unchanged.

## 2. Install Ollama, Disable Cloud Features (REQUIRED), and Pull a Local Model

Per Ollama's official documentation ([Ollama Cloud](https://docs.ollama.com/cloud) and [Ollama FAQ](https://docs.ollama.com/faq#how-do-i-disable-ollamas-cloud-features)), Ollama's local API can route cloud models to Ollama's cloud service unless cloud features are disabled.

1. Install Ollama for Windows on the **office host PC only** (staff workstations do not run Ollama).
2. **REQUIRED — Disable Ollama cloud features** so Ollama runs in local-only mode:
   ```powershell
   [Environment]::SetEnvironmentVariable('OLLAMA_NO_CLOUD', '1', 'Machine')
   ```
   Set this in the **Ollama daemon's environment**, or set `"disable_ollama_cloud": true` in `~/.ollama/server.json` for the account running Ollama. Restart the daemon and confirm its logs show `Ollama cloud disabled: true`.
3. Bind Ollama strictly to loopback so it is never exposed on the LAN:
   ```powershell
   [Environment]::SetEnvironmentVariable('OLLAMA_HOST', '127.0.0.1:11434', 'Machine')
   ```
   Restart the Ollama service/tray app after changing environment variables.
4. Pull a **local** (non-cloud) quantized model and verify it appears in Ollama's local tags:
   ```powershell
   ollama pull <local-model-tag>
   ollama list
   ```
   - FinAgent rejects `:cloud` and `-cloud` model names and configured tags with remote metadata before sending a draft or planning prompt. Readiness and both dispatch paths use the same check. Both paths fall back when the configured model is absent from the bounded tags response. The `remote_host`, `remote_model`, and `cloud` fields are **UNVERIFIED** against a live daemon.
5. Configure the selected model in the **FinAgent process environment**. Set these variables for the account launching the packaged office host, then restart FinAgent. For a start from the current PowerShell session:
   ```powershell
   $env:FINAGENT_OLLAMA_MODEL = '<local-model-tag>'
   $env:FINAGENT_OLLAMA_URL = 'http://127.0.0.1:11434'
   $env:FINAGENT_OLLAMA_GPU = 'false'
   ```
   The packaged launcher forwards these settings and both planner time limits. For scheduled startup, set them in the scheduled host account's environment. Set `OLLAMA_NO_CLOUD` and `OLLAMA_HOST` on the Ollama side. The gateway forces `allowlist: ''` and `redirect: 'error'` on app dispatch, so non-loopback `FINAGENT_OLLAMA_URL` hosts and HTTP redirects are rejected (`non_loopback_ollama_denied`).

## 3. Firewall Configuration (Loopback Only)

- Do **not** open inbound TCP port `11434` in Windows Defender Firewall.
- Verify Ollama listens only on `127.0.0.1:11434` (not `0.0.0.0:11434`):
  ```powershell
  netstat -ano | findstr :11434
  ```
- **Verify Ollama daemon egress (`UNVERIFIED` until run with real Ollama):**
  1. Add an outbound block rule in Windows Defender Firewall for the Ollama daemon executable (`ollama.exe` / `ollama app.exe`) after pulling your local model:
     ```powershell
     New-NetFirewallRule -DisplayName "Block Ollama Outbound" -Direction Outbound -Program "C:\Users\<user>\AppData\Local\Programs\Ollama\ollama.exe" -Action Block
     ```
  2. Trigger a grounded draft via `GET /api/v1/communication/draft` and check active non-loopback connections:
     ```powershell
     Get-NetTCPConnection -State Established | Where-Object { $_.RemoteAddress -notin @('127.0.0.1','::1') }
     ```

## 4. Enable `local` Mode in FinAgent

1. Sign in as a **CA reviewer or firm administrator** (including administrators with an associate case role) and open **Settings -> AI Policy** (associates see a read-only view).
2. Select **Local Ollama (loopback only)** and click **Save policy** (`POST /api/v1/ai-policy`; `GET /api/v1/ai-policy` reads the policy, `GET /api/v1/ready` reads general readiness).
3. When active mode is `local`, click **Test local readiness** to call `GET /api/v1/local-ready`.
   - `GET /api/v1/local-ready` proves `/api/tags` reachability only (it does not run a model prompt or prove zero Ollama daemon egress).
   - Grounded draft generation runs via `GET /api/v1/communication/draft` with `local-model` provenance when Ollama returns valid placeholders.

## 5. Automated Transport & Grounding Verification

What is proven in automated tests:
- FinAgent sends `local`-mode requests **only to loopback (`127.0.0.1` / `localhost` / `::1`)** with `allowlist: ''` and `redirect: 'error'`, and never reads or calls Cloud Gemini when `mode === 'local'`.
- A fake loopback server completed a five-step run and exercised malformed, forbidden and timed-out replies and mixed fallback. Real model quality, latency and Ollama daemon egress remain **UNVERIFIED**.

Run the automated suite:
```sh
node --test tests/agent/ollama-local-provider.test.cjs tests/agent/provider-policy.test.cjs
```

## 6. Missing-Model & Failure Recovery

- If the configured model is missing, is a cloud/remote model, or Ollama is stopped, FinAgent **never** falls back to Cloud Gemini when `mode === 'local'`. Drafts fall back to `template` (`source: 'template'`) and investigations run deterministic `rules` (`source: 'rules'`).
- To recover a missing model:
  1. Run `ollama list` on the office host to inspect installed tags.
  2. Re-pull or restore the local model (`ollama pull <local-model-tag>`).
  3. Confirm `curl.exe -sS http://127.0.0.1:11434/api/tags` returns the expected local model name, then re-check **Settings -> AI Policy**.
