const multer = require('multer');
const { MAX_AUDIO_BYTES, SpeechError } = require('../services/speech/stt-service');

function createAudioUploader() {
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: MAX_AUDIO_BYTES,
      files: 1,
      parts: 3,
      fields: 2,
      headerPairs: 30,
    },
  }).single('audio');

  return (req, res, next) => upload(req, res, error => {
    if (!error) return next();
    if (error.code === 'LIMIT_FILE_SIZE') {
      return res.status(413).json({
        error: `Audio clip exceeds the ${Math.round(MAX_AUDIO_BYTES / (1024 * 1024))} MiB limit.`,
        code: 'AUDIO_TOO_LARGE',
      });
    }
    return res.status(400).json({
      error: 'Send one audio file using the audio field.',
      code: 'INVALID_UPLOAD',
    });
  });
}

function requireNamedOfficeUser({ openMode = false, tenant = null } = {}) {
  return (req, res, next) => {
    if (openMode || !req.auth?.user_id || req.auth.user_id === 'public-demo') {
      return res.status(401).json({
        error: 'Named office authentication is required for speech transcription.',
        code: 'UNAUTHORIZED',
      });
    }
    if (tenant && req.auth.tenant !== tenant) {
      return res.status(403).json({
        error: 'Speech transcription is restricted to the active office tenant.',
        code: 'FORBIDDEN',
      });
    }
    return next();
  };
}

function createSpeechHandlers({ speech, openMode = false, tenant = null }) {
  const uploadAudio = createAudioUploader();
  const namedGuard = requireNamedOfficeUser({ openMode, tenant });

  return {
    getSpeechStatus: [
      namedGuard,
      async (_req, res, next) => {
        try {
          res.json(await speech.getStatus());
        } catch (error) {
          next(error);
        }
      },
    ],
    transcribeSpeech: [
      namedGuard,
      uploadAudio,
      async (req, res, next) => {
        const controller = new AbortController();
        const abort = () => controller.abort();
        req.on('aborted', abort);
        res.on('close', () => {
          if (!res.writableEnded) controller.abort();
        });

        try {
          const language = req.body?.language ?? req.query?.language ?? 'auto';
          const result = await speech.transcribe({
            file: req.file,
            language,
            signal: controller.signal,
          });
          if (res.destroyed || res.writableEnded) return undefined;
          return res.json(result);
        } catch (error) {
          if (res.destroyed || res.writableEnded) return undefined;
          if (error instanceof SpeechError) {
            if (error.retryAfterSeconds != null) {
              res.set('Retry-After', String(error.retryAfterSeconds));
            }
            return res.status(error.status).json({
              error: error.message,
              code: error.code,
            });
          }
          return next(error);
        } finally {
          req.off('aborted', abort);
        }
      },
    ],
  };
}

module.exports = { createSpeechHandlers, requireNamedOfficeUser };
