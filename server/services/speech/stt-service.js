const { execFile, spawn } = require('node:child_process');
const { closeSync, openSync, statSync } = require('node:fs');
const path = require('node:path');
const { promisify } = require('node:util');
const { getPythonExecutable } = require('../../config/env');
const { validateWebmStructure, validateOggStructure } = require('./audio-containers');

const exec = promisify(execFile);

const MAX_AUDIO_BYTES = 4 * 1024 * 1024;
const MAX_DURATION_SECONDS = 60;
const DEFAULT_TIMEOUT_MS = 25000;
const DEFAULT_MAX_CONCURRENT = 2;
const DEFAULT_MAX_QUEUE = 2;
const READINESS_TTL_MS = 10_000;
const SUPPORTED_LANGUAGES = new Set(['auto', 'en', 'hi']);
const REQUIRED_MODEL_FILES = ['model.bin', 'config.json'];
const VOCAB_FILES = ['tokenizer.json', 'vocabulary.json', 'vocabulary.txt'];

const ALLOWED_AUDIO = {
  '.webm': ['audio/webm', 'video/webm', 'application/octet-stream'],
  '.ogg': ['audio/ogg', 'audio/opus', 'application/ogg', 'application/octet-stream'],
  '.opus': ['audio/opus', 'audio/ogg', 'application/octet-stream'],
  '.wav': ['audio/wav', 'audio/x-wav', 'audio/wave', 'audio/vnd.wave', 'application/octet-stream'],
  '.mp3': ['audio/mpeg', 'audio/mp3', 'application/octet-stream'],
  '.m4a': ['audio/mp4', 'audio/x-m4a', 'audio/m4a', 'application/octet-stream'],
};

const MIME_TO_EXT = {
  'audio/webm': '.webm',
  'video/webm': '.webm',
  'audio/ogg': '.ogg',
  'audio/opus': '.opus',
  'application/ogg': '.ogg',
  'audio/wav': '.wav',
  'audio/x-wav': '.wav',
  'audio/wave': '.wav',
  'audio/vnd.wave': '.wav',
  'audio/mpeg': '.mp3',
  'audio/mp3': '.mp3',
  'audio/mp4': '.m4a',
  'audio/x-m4a': '.m4a',
  'audio/m4a': '.m4a',
};

class SpeechError extends Error {
  constructor(message, status = 400, code = 'SPEECH_ERROR', extra = {}) {
    super(message);
    this.status = status;
    this.code = code;
    if (extra.retryAfterSeconds != null) this.retryAfterSeconds = extra.retryAfterSeconds;
  }
}

function normalizeMime(mimetype) {
  return String(mimetype || 'application/octet-stream').split(';')[0].trim().toLowerCase();
}

function resolveExtension(file) {
  const fromName = path.extname(String(file?.originalname || '')).toLowerCase();
  const mime = normalizeMime(file?.mimetype);
  if (fromName) {
    if (!ALLOWED_AUDIO[fromName]) {
      throw new SpeechError('Unsupported audio file extension. Use WebM, OGG/Opus, WAV, MP3, or M4A.', 415, 'UNSUPPORTED_AUDIO');
    }
    return { ext: fromName, mime };
  }
  const fromMime = MIME_TO_EXT[mime];
  if (fromMime) return { ext: fromMime, mime };
  throw new SpeechError('Unsupported audio format. Use WebM, OGG/Opus, WAV, MP3, or M4A.', 415, 'UNSUPPORTED_AUDIO');
}

function validateWavStructure(buffer) {
  if (buffer.length < 44) return { ok: false, reason: 'Truncated WAV header.' };
  if (buffer.subarray(0, 4).toString('ascii') !== 'RIFF' || buffer.subarray(8, 12).toString('ascii') !== 'WAVE') {
    return { ok: false, reason: 'Invalid RIFF/WAVE header.' };
  }
  const riffSize = buffer.readUInt32LE(4);
  if (riffSize < 36 || buffer.length < 12) return { ok: false, reason: 'Truncated WAV container.' };

  let offset = 12;
  let fmt = null;
  let dataSize = null;
  let dataStart = null;
  while (offset + 8 <= buffer.length) {
    const id = buffer.subarray(offset, offset + 4).toString('ascii');
    const size = buffer.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    if (id === 'fmt ') {
      if (size < 16 || bodyStart + 16 > buffer.length) {
        return { ok: false, reason: 'Truncated WAV fmt chunk.' };
      }
      const channels = buffer.readUInt16LE(bodyStart + 2);
      const sampleRate = buffer.readUInt32LE(bodyStart + 4);
      const byteRate = buffer.readUInt32LE(bodyStart + 8);
      if (!channels || !sampleRate || !byteRate) {
        return { ok: false, reason: 'Invalid WAV audio parameters.' };
      }
      fmt = { channels, sampleRate, byteRate };
    } else if (id === 'data') {
      dataSize = size;
      dataStart = bodyStart;
      break;
    }
    offset = bodyStart + size + (size % 2);
  }

  if (!fmt || dataSize === null || dataStart === null) {
    return { ok: false, reason: 'WAV is missing fmt or data chunk.' };
  }
  if (dataSize === 0 || buffer.length < dataStart + dataSize) {
    return { ok: false, reason: 'WAV audio payload is empty or truncated.' };
  }
  const headerDuration = dataSize / fmt.byteRate;
  const actualDuration = (buffer.length - dataStart) / fmt.byteRate;
  return { ok: true, duration: Math.max(headerDuration, actualDuration) };
}

function validateAudioFile(file) {
  if (!file || !Buffer.isBuffer(file.buffer) || file.buffer.length === 0) {
    throw new SpeechError('Record or attach a non-empty audio clip.', 400, 'EMPTY_AUDIO');
  }
  if (file.buffer.length > MAX_AUDIO_BYTES) {
    throw new SpeechError(`Audio clip exceeds the ${Math.round(MAX_AUDIO_BYTES / (1024 * 1024))} MiB limit.`, 413, 'AUDIO_TOO_LARGE');
  }
  const { ext, mime } = resolveExtension(file);
  if (!ALLOWED_AUDIO[ext].includes(mime)) {
    throw new SpeechError('Audio MIME type does not match the file format.', 415, 'UNSUPPORTED_AUDIO');
  }

  if (ext === '.wav') {
    const wav = validateWavStructure(file.buffer);
    if (!wav.ok) throw new SpeechError(wav.reason, 415, 'INVALID_AUDIO');
    if (wav.duration > MAX_DURATION_SECONDS) {
      throw new SpeechError(`Audio clip exceeds the ${MAX_DURATION_SECONDS} second maximum.`, 422, 'AUDIO_TOO_LONG');
    }
    return ext;
  }

  if (ext === '.webm') {
    if (!validateWebmStructure(file.buffer)) {
      throw new SpeechError('WebM audio file is invalid or truncated.', 415, 'INVALID_AUDIO');
    }
    return ext;
  }

  if (ext === '.ogg' || ext === '.opus') {
    if (!validateOggStructure(file.buffer)) {
      throw new SpeechError('Ogg/Opus audio file is invalid or truncated.', 415, 'INVALID_AUDIO');
    }
    return ext;
  }

  if (ext === '.mp3') {
    const isId3 = file.buffer.length >= 32 && file.buffer.subarray(0, 3).toString('ascii') === 'ID3';
    const isFrame = file.buffer.length >= 32 && file.buffer[0] === 0xff && (file.buffer[1] & 0xe0) === 0xe0;
    if (!isId3 && !isFrame) throw new SpeechError('MP3 audio file is invalid or truncated.', 415, 'INVALID_AUDIO');
    return ext;
  }

  if (ext === '.m4a') {
    if (file.buffer.length < 32 || file.buffer.subarray(4, 8).toString('ascii') !== 'ftyp') {
      throw new SpeechError('M4A audio file is invalid or truncated.', 415, 'INVALID_AUDIO');
    }
    return ext;
  }

  throw new SpeechError('Unsupported audio format.', 415, 'UNSUPPORTED_AUDIO');
}

function resolveModelDir(config = {}) {
  const configured = process.env.FINAGENT_WHISPER_MODEL_DIR || config.modelDir;
  if (configured) return path.resolve(configured);
  if (config.dataDir) return path.join(config.dataDir, 'models', 'whisper');
  return '';
}

function isReadableFile(filename) {
  try {
    if (!statSync(filename).isFile()) return false;
    closeSync(openSync(filename, 'r'));
    return true;
  } catch {
    return false;
  }
}

function validateModelDirFiles(modelDir) {
  try {
    if (!modelDir || !statSync(modelDir).isDirectory()) {
      return { present: false, valid: false, reason: 'Configured speech model path is not a directory.' };
    }
  } catch {
    return { present: false, valid: false, reason: 'Local speech model directory is missing or unreadable.' };
  }
  for (const name of REQUIRED_MODEL_FILES) {
    if (!isReadableFile(path.join(modelDir, name))) {
      return { present: true, valid: false, reason: `Local speech model directory needs a readable ${name} file.` };
    }
  }
  if (!VOCAB_FILES.some(name => isReadableFile(path.join(modelDir, name)))) {
    return { present: true, valid: false, reason: 'Local speech model directory needs a readable tokenizer/vocabulary file.' };
  }
  return { present: true, valid: true, reason: null };
}

function isSpeechEnabled(config = {}) {
  if (process.env.FINAGENT_SPEECH_ENABLED === 'false') return false;
  if (typeof config.enabled === 'boolean') return config.enabled;
  return true;
}

function minimalChildEnv() {
  const env = {
    HF_HUB_OFFLINE: '1',
    TRANSFORMERS_OFFLINE: '1',
    HF_HUB_DISABLE_TELEMETRY: '1',
    PYTHONUTF8: '1',
    PYTHONIOENCODING: 'utf-8',
  };
  for (const key of ['PATH', 'PATHEXT', 'SYSTEMROOT', 'WINDIR', 'TEMP', 'TMP', 'TMPDIR']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  return env;
}

async function killProcessTree(child) {
  if (!child || !child.pid) return;
  if (process.platform === 'win32') {
    await exec('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).catch(() => {});
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* ignore */ }
  }
}

async function checkPythonFasterWhisper(executable, env) {
  try {
    await exec(executable, ['-c', 'import faster_whisper'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 5000,
      env,
    });
    return { available: true, reason: null };
  } catch {
    return { available: false, reason: 'faster-whisper Python package is not installed on this host.' };
  }
}

async function defaultRunTranscriber({ audioBuffer, modelDir, language, maxDurationSeconds, timeoutMs, signal }) {
  const script = path.resolve(__dirname, '../../../pipeline/transcribe_audio.py');
  const args = [script, '--stdin'];
  args.push('--model-dir', modelDir, '--language', language, '--max-duration', String(maxDurationSeconds), '--max-bytes', String(MAX_AUDIO_BYTES));

  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      return reject(new SpeechError('Client disconnected.', 499, 'CLIENT_ABORTED'));
    }

    const child = spawn(getPythonExecutable(), args, {
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: minimalChildEnv(),
      stdio: ['pipe', 'pipe', 'pipe'],
    });

    let stdout = '';
    let settled = false;
    let timedOut = false;
    let aborted = false;

    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) reject(err);
      else resolve(value);
    };

    const onAbort = () => {
      aborted = true;
      killProcessTree(child).finally(() => finish(new SpeechError('Client disconnected.', 499, 'CLIENT_ABORTED')));
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child).finally(() => finish(new SpeechError('Speech transcription timed out.', 504, 'SPEECH_TIMEOUT')));
    }, timeoutMs);

    signal?.addEventListener('abort', onAbort, { once: true });

    // Decode the stream so a UTF-8 code point can span more than one pipe chunk.
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (stdout.length < 1024 * 1024) stdout += chunk;
    });
    child.stderr.resume();

    child.on('error', error => {
      if (error.code === 'ENOENT') {
        return finish(new SpeechError('Local Python speech runtime is unavailable.', 503, 'SPEECH_UNAVAILABLE'));
      }
      return finish(new SpeechError('Speech transcription failed.', 422, 'SPEECH_FAILED'));
    });

    child.on('close', () => {
      if (settled || timedOut || aborted) return;
      let parsed;
      try {
        parsed = JSON.parse(stdout.trim());
      } catch {
        return finish(new SpeechError('Speech worker returned an invalid response.', 502, 'SPEECH_INVALID_OUTPUT'));
      }
      if (!parsed || typeof parsed !== 'object') {
        return finish(new SpeechError('Speech worker returned an empty response.', 502, 'SPEECH_INVALID_OUTPUT'));
      }
      if (!parsed.ok) {
        return finish(new SpeechError(
          parsed.error || 'Speech transcription failed.',
          parsed.unavailable ? 503 : (parsed.status || 422),
          parsed.unavailable ? 'SPEECH_UNAVAILABLE' : 'SPEECH_FAILED',
        ));
      }
      return finish(null, parsed);
    });

    child.stdin.on('error', () => {});
    child.stdin.end(audioBuffer);
  });
}

function createSpeechService(options = {}) {
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const maxConcurrent = Number(options.maxConcurrent) > 0 ? Number(options.maxConcurrent) : DEFAULT_MAX_CONCURRENT;
  const maxQueue = Number(options.maxQueue) >= 0 ? Number(options.maxQueue) : DEFAULT_MAX_QUEUE;
  const runTranscriber = typeof options.runTranscriber === 'function' ? options.runTranscriber : defaultRunTranscriber;
  const hasCustomRunner = typeof options.runTranscriber === 'function';

  let inflight = 0;
  const queue = [];
  let cachedPyCheck = null;

  function dependencyStatus(modelDir) {
    const executable = getPythonExecutable();
    const env = minimalChildEnv();
    const key = JSON.stringify([modelDir, executable, env]);
    if (!cachedPyCheck || cachedPyCheck.key !== key || Date.now() >= cachedPyCheck.expiresAt) {
      const entry = { key, expiresAt: Infinity };
      entry.promise = checkPythonFasterWhisper(executable, env).finally(() => {
        entry.expiresAt = Date.now() + READINESS_TTL_MS;
      });
      cachedPyCheck = entry;
    }
    return cachedPyCheck.promise;
  }

  function acquireSlot(signal) {
    if (signal?.aborted) {
      return Promise.reject(new SpeechError('Client disconnected.', 499, 'CLIENT_ABORTED'));
    }
    if (inflight < maxConcurrent) {
      inflight++;
      return Promise.resolve();
    }
    if (queue.length >= maxQueue) {
      return Promise.reject(new SpeechError(
        'Speech transcription service is busy. Try again shortly.',
        429,
        'SPEECH_BUSY',
        { retryAfterSeconds: 5 },
      ));
    }
    return new Promise((resolve, reject) => {
      const entry = { resolve, reject, signal, onAbort: null };
      entry.onAbort = () => {
        const idx = queue.indexOf(entry);
        if (idx !== -1) queue.splice(idx, 1);
        reject(new SpeechError('Client disconnected.', 499, 'CLIENT_ABORTED'));
      };
      signal?.addEventListener('abort', entry.onAbort, { once: true });
      queue.push(entry);
    });
  }

  function releaseSlot() {
    while (queue.length > 0) {
      const next = queue.shift();
      next.onAbort && next.signal?.removeEventListener?.('abort', next.onAbort);
      next.resolve();
      return;
    }
    inflight = Math.max(0, inflight - 1);
  }

  async function getStatus() {
    const enabled = isSpeechEnabled(options);
    const modelDir = resolveModelDir(options);
    const modelCheck = hasCustomRunner
      ? { present: true, valid: true, reason: null }
      : validateModelDirFiles(modelDir);

    let pyCheck = { available: false, reason: null };
    if (!enabled || !modelCheck.valid || options.ready === false) {
      cachedPyCheck = null;
    } else if (hasCustomRunner) {
      pyCheck.available = options.pythonAvailable !== false;
    } else {
      pyCheck = await dependencyStatus(modelDir);
    }

    let reason = null;
    if (!enabled) reason = 'Local speech transcription is disabled on this host.';
    else if (!modelCheck.valid) reason = modelCheck.reason;
    else if (!pyCheck.available) reason = pyCheck.reason;

    const ready = Boolean(enabled && modelCheck.valid && pyCheck.available && options.ready !== false);
    if (!ready && !reason && options.reason) reason = options.reason;

    return {
      enabled,
      ready,
      reason,
      model_configured: Boolean(modelDir),
      model_dir_present: modelCheck.present,
      model_files_valid: modelCheck.valid,
      python_dependency_available: pyCheck.available,
      inflight,
      queued: queue.length,
      max_concurrent: maxConcurrent,
      max_queue: maxQueue,
      max_bytes: MAX_AUDIO_BYTES,
      max_duration_seconds: MAX_DURATION_SECONDS,
      supported_languages: ['auto', 'en', 'hi'],
      offline_flags_enforced: true,
      native_egress_verified: false,
      draft_only: true,
      storage_policy: 'FinAgent passes audio through memory and worker stdin without creating an audio file.',
    };
  }

  async function transcribe({ file, language = 'auto', signal } = {}) {
    if (!isSpeechEnabled(options)) {
      throw new SpeechError('Local speech transcription is disabled on this host.', 503, 'SPEECH_DISABLED');
    }
    const normalizedLang = String(language || 'auto').trim().toLowerCase();
    if (!SUPPORTED_LANGUAGES.has(normalizedLang)) {
      throw new SpeechError('Language must be auto, en, or hi.', 400, 'INVALID_LANGUAGE');
    }

    const modelDir = resolveModelDir(options);
    if (!hasCustomRunner) {
      const modelCheck = validateModelDirFiles(modelDir);
      if (!modelCheck.valid) {
        throw new SpeechError(modelCheck.reason, 503, 'SPEECH_MODEL_MISSING');
      }
    }

    validateAudioFile(file);
    await acquireSlot(signal);

    try {
      const result = await runTranscriber({
        audioBuffer: file.buffer,
        modelDir,
        language: normalizedLang,
        maxDurationSeconds: MAX_DURATION_SECONDS,
        timeoutMs,
        signal,
      });

      const duration = Number(result.duration_seconds ?? 0);
      if (Number.isFinite(duration) && duration > MAX_DURATION_SECONDS) {
        throw new SpeechError(`Audio clip exceeds the ${MAX_DURATION_SECONDS} second maximum.`, 422, 'AUDIO_TOO_LONG');
      }
      return {
        text: String(result.text || '').trim(),
        language: String(result.language || normalizedLang),
        duration_seconds: Number.isFinite(duration) ? duration : 0,
        provenance: 'local-speech-to-text',
        draft_only: true,
      };
    } finally {
      releaseSlot();
    }
  }

  return {
    getStatus,
    transcribe,
    killProcessTree,
    minimalChildEnv,
    MAX_AUDIO_BYTES,
    MAX_DURATION_SECONDS,
  };
}

module.exports = {
  SpeechError,
  createSpeechService,
  MAX_AUDIO_BYTES,
  MAX_DURATION_SECONDS,
  validateAudioFile,
  validateModelDirFiles,
  minimalChildEnv,
  killProcessTree,
};
