# Local speech-to-text setup (faster-whisper on CPU)

**Status:** The T-057 trial below stopped at Windows Application Control. A later human session observed real inference in a specific host configuration. T-064 verifies the encoding fix with synthetic workers. Real inference through the fixed route remains **UNVERIFIED**.

## T-057 Windows smoke test on 12 December 2026

This source-host trial used an Intel Core Ultra 5 225H (14 physical and 14 logical cores), 16,640,237,568 bytes of RAM (15.5 GiB), Python 3.12.7 and faster-whisper 1.2.1. The dedicated environment had PyAV 19.1.0 and CTranslate2 4.9.2. The operator copied the existing multilingual CTranslate2 small snapshot at revision 536b0662742c02347bc0e980a01041f333bce120. Its four files total 486,212,372 bytes. The trial used no new model download.

The source host takes an absolute virtual environment Python executable from the process variable DECISIONFORGE_PYTHON and an absolute model directory from FINAGENT_WHISPER_MODEL_DIR. The packaged office launcher supplies its own bundled Python path. This trial did not alter that launcher or change system policy.

Windows Application Control denied the PyAV native module before inference. Windows Code Integrity recorded events 3077 and 3033. In the named Office instance, the readiness route returned ready false and the synthetic English WAV request returned HTTP 502. The server logged 257.63 ms and the instrumented client measured 308 ms including its final network sample. These are failure timings. The model never loaded. A compatible wheel approved by the PC administrator, or an approved test host, is needed before collecting accuracy or latency results.

### Known limits

- The synthetic test fixture is English. English and Hindi inference, human or synthetic WER, timing variance, model load time, and transcription time remain **UNVERIFIED**.
- The real office browser fake-device and live-microphone transcripts remain **UNVERIFIED**. Existing automated browser coverage does not establish real inference.
- Hinglish is outside this smoke test. These results do not estimate accuracy for any language.
- Web requests during a failed load cannot establish native-library egress behavior during inference. Operating-system isolation and native egress remain **UNVERIFIED**.

## Transcript encoding and word error rate

The speech service sets `PYTHONUTF8=1` and `PYTHONIOENCODING=utf-8` for the worker. Python configures UTF-8 stdout and emits ASCII-escaped JSON. The service decodes stdout as UTF-8 across pipe chunks, preserving Devanagari and supplementary characters without changing transcript text.

`scripts/word-error-rate.cjs` applies NFC Unicode normalization and Unicode lowercasing for case-insensitive Latin comparisons. Each consecutive run of letters, combining marks or digits is one word. Whitespace and punctuation, including the Devanagari sentence-ending danda (।), separate words without adding words themselves. WER is the minimum number of word substitutions, insertions and deletions divided by the reference word count. An empty normalized reference is rejected.

The human trial on 14 December 2026 (Session 8) recorded **one-clip data points only**: WER 0.733 (11 edits over 15 reference words) for one Hindi clip transcribed directly with the CTranslate2 small model and UTF-8 enabled. The HTTP route failed in that session before the T-064 UTF-8 fix. This one-clip data point provides no estimate of general English or Hindi accuracy, no Hindi support is claimed, and Hindi dictation is not supported in the UI. T-064 did not rerun the model or the recording.

## Browser-only scope and packaged desktop host

- Local speech-to-text is **browser-only** in this release. The packaged Windows desktop shell (`desktop/main.cjs`) denies all Chromium permission requests (including microphone) and `desktop/package-office-host.ps1` does **not** bundle `faster-whisper`, `ctranslate2`, or Whisper model weights.
- Open, demo, and Electron sessions omit speech controls and status requests. An eligible browser shows the reason when speech is unavailable or a status request fails, with a retry action.
- Feature flag: set `FINAGENT_SPEECH_ENABLED=false` to disable the speech endpoint even if a model directory exists.
- Approximate footprint (UNVERIFIED until packaged): `ctranslate2` + `faster-whisper` Python wheels plus a CTranslate2 `small` int8 model (~250–500 MB on disk) or `base` int8 model (~150 MB on disk).

## Access control and worker concurrency

- **Eligible roles:** Any authenticated **named office user** (`ca`, `associate`, or `administrator`) in the active office tenant may call `GET /api/v1/speech/status` and `POST /api/v1/speech/transcribe`. Unauthenticated callers and anonymous/open-mode sessions are rejected (`401`) before multipart parsing; cross-tenant callers are rejected (`403`).
- **Concurrency:** In-flight workers are capped (`max_concurrent: 2`) with a bounded queue (`max_queue: 2`). Requests arriving when the queue is full receive `429` with `Retry-After: 5`.

## Accepted and rejected audio formats

- **Accepted:** `.webm` (`audio/webm`, `video/webm`), `.ogg` / `.opus` (`audio/ogg`, `audio/opus`, `application/ogg`), `.wav` (`audio/wav`, `audio/x-wav`, `audio/wave`), `.mp3` (`audio/mpeg`, `audio/mp3`), `.m4a` (`audio/mp4`, `audio/x-m4a`), up to **4 MiB** and **60 seconds**.
- **Rejected:** Unknown file extensions (even when paired with an accepted MIME type), empty or truncated headers (for example bare 4-byte signatures, missing WAV `fmt `/`data` chunks, or truncated Ogg segment tables), WAV headers or byte lengths exceeding 60 seconds, and audio exceeding the decoded sample budget. WebM requires an EBML header, Segment and Cluster with media bytes. Ogg page payload lengths must match their lacing tables. The Python worker checks cumulative samples while decoding and stops before inference when the budget is exceeded.

## Operator installation and model download

Models are **never** downloaded at runtime and **never** in CI. An operator prepares the office host ahead of time:

1. In the host Python environment, install `faster-whisper` (CPU `int8` inference).
2. Download a CTranslate2-compatible Whisper model (for example `Systran/faster-whisper-small` or `Systran/faster-whisper-base`) into the office model directory, containing `model.bin`, `config.json`, and `tokenizer.json` (or `vocabulary.json` / `vocabulary.txt`):
   - Default path: `<data>\models\whisper` (where `<data>` is `DECISIONFORGE_DATA_DIR`), or
   - Explicit override: set `FINAGENT_WHISPER_MODEL_DIR` to the absolute model directory path.
3. Verify `GET /api/v1/speech/status` returns `ready: true`, `model_files_valid: true`, and `python_dependency_available: true`. Readiness opens the required regular files for reading and checks that the configured Python can import the package. A shared probe caches that import result for 10 seconds and invalidates it when configuration changes. Disabled or invalid configurations skip the import. Readiness does not load the model or validate the file contents, inference, egress, or transcription quality.

## Runtime privacy, offline flags, and UNVERIFIED boundaries

- **Offline flags and minimal environment (enforced):** `server/services/speech/stt-service.js` spawns `pipeline/transcribe_audio.py` with a minimal environment (stripping proxy variables, API tokens, and credentials) and enforces `HF_HUB_OFFLINE=1`, `TRANSFORMERS_OFFLINE=1`, `HF_HUB_DISABLE_TELEMETRY=1`, and `WhisperModel(..., device="cpu", compute_type="int8", local_files_only=True)`.
- **UNVERIFIED egress boundaries:** Native decoder (`PyAV` / `ctranslate2`) egress and OS-level firewall/process isolation are **UNVERIFIED** (`native_egress_verified: false` in `/api/v1/speech/status`).
- **Memory-only audio and process-tree cancellation:** FinAgent keeps uploaded audio in memory and streams it to Python stdin. The worker decodes a BytesIO stream. FinAgent creates no audio file. The speech endpoint neither logs audio or transcripts nor stores them in SQLite. Synthetic tests cover success, failure, and disconnect. Disconnect and timeout still stop the worker tree. OS-level swap and native/Python dependency internals are UNVERIFIED.
- **Draft text only:** Transcripts are returned with `draft_only: true` and inserted into an editable draft box in the UI for review before use. Voice input never triggers approvals, sends, sign-off, or any state change.
