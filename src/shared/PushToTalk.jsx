import { useEffect, useRef, useState } from 'react';
import { Mic, Square, X } from 'lucide-react';
import { api } from './api';

const MAX_RECORD_SECONDS = 60;

function extensionForMime(mimeType) {
  const mime = String(mimeType || '').split(';')[0].trim().toLowerCase();
  if (mime === 'audio/ogg' || mime === 'audio/opus') return '.ogg';
  if (mime === 'audio/wav' || mime === 'audio/x-wav') return '.wav';
  if (mime === 'audio/mp4' || mime === 'audio/x-m4a') return '.m4a';
  if (mime === 'audio/mpeg' || mime === 'audio/mp3') return '.mp3';
  return '.webm';
}

export default function PushToTalk({ onInsertDraft, disabled = false }) {
  const [language, setLanguage] = useState('auto');
  const [phase, setPhase] = useState('idle'); // 'idle' | 'requesting' | 'recording' | 'transcribing' | 'review'
  const [seconds, setSeconds] = useState(0);
  const [transcript, setTranscript] = useState('');
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState('');

  const activeSession = useRef(null);

  function closeCapture(session) {
    clearInterval(session.timer);
    const { recorder, stream } = session;
    session.recorder = null;
    session.stream = null;
    if (recorder && recorder.state !== 'inactive') {
      try { recorder.stop(); } catch { /* already shutting down */ }
    }
    stream?.getTracks().forEach(track => track.stop());
  }

  function discardSession() {
    const session = activeSession.current;
    activeSession.current = null;
    if (!session) return;
    session.request?.abort();
    closeCapture(session);
  }

  useEffect(() => discardSession, []);

  async function startRecording() {
    setError('');
    setMeta(null);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setError('Microphone recording is not supported in this browser.');
      return;
    }

    const session = { chunks: [], seconds: 0 };
    activeSession.current = session;
    setPhase('requesting');

    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      if (activeSession.current !== session) return;
      discardSession();
      setPhase('idle');
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setError('Microphone permission was denied. Allow microphone access and try again.');
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setError('No microphone device was found on this workstation.');
      } else {
        setError('Could not access the microphone.');
      }
      return;
    }

    if (activeSession.current !== session) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    session.stream = stream;

    try {
      const recorder = new MediaRecorder(stream);
      session.recorder = recorder;
      const ownsRecorder = () => activeSession.current === session && session.recorder === recorder;

      recorder.ondataavailable = event => {
        if (ownsRecorder() && event.data?.size) session.chunks.push(event.data);
      };

      recorder.onerror = () => {
        if (!ownsRecorder()) return;
        discardSession();
        setPhase('idle');
        setError('Could not record audio. Try again.');
      };

      recorder.onstop = async () => {
        if (!ownsRecorder()) return;
        const mimeType = recorder.mimeType || session.chunks[0]?.type || 'audio/webm';
        closeCapture(session);
        const blob = new Blob(session.chunks, { type: mimeType });
        session.chunks = [];
        if (!blob.size) {
          discardSession();
          setPhase('idle');
          setError('No audio was captured. Hold and speak before stopping.');
          return;
        }

        setPhase('transcribing');
        const controller = new AbortController();
        session.request = controller;
        const form = new FormData();
        form.append('audio', blob, `voice-draft${extensionForMime(mimeType)}`);
        const result = await api.transcribeSpeech(form, language, controller.signal);
        if (activeSession.current !== session || controller.signal.aborted) return;
        activeSession.current = null;
        if (result.error || !result.data) {
          setPhase('idle');
          setError(result.error || 'Local speech transcription failed.');
          return;
        }
        setTranscript(result.data.text || '');
        setMeta({
          language: result.data.language,
          duration_seconds: result.data.duration_seconds,
        });
        setPhase('review');
      };

      recorder.start();
      setSeconds(0);
      setPhase('recording');
      session.timer = setInterval(() => {
        if (!ownsRecorder()) return;
        session.seconds++;
        setSeconds(session.seconds);
        if (session.seconds >= MAX_RECORD_SECONDS && recorder.state === 'recording') recorder.stop();
      }, 1000);
    } catch {
      discardSession();
      setPhase('idle');
      setError('Could not start audio recorder.');
    }
  }

  function finishRecording() {
    const recorder = activeSession.current?.recorder;
    if (recorder && recorder.state !== 'inactive') recorder.stop();
  }

  function cancelRecording() {
    discardSession();
    setPhase('idle');
    setSeconds(0);
    setError('');
  }

  function handleInsert() {
    const clean = transcript.trim();
    if (!clean) return;
    onInsertDraft?.(clean);
    setTranscript('');
    setMeta(null);
    setPhase('idle');
  }

  return (
    <div className="ws-panel-body space-y-2 border border-ink/15 p-3" aria-label="Local voice dictation">
      <div className="ws-actions flex-wrap items-center gap-2">
        <label className="flex items-center gap-2 text-xs">
          <span>Dictation language</span>
          <select
            aria-label="Dictation language"
            value={language}
            disabled={disabled || phase === 'requesting' || phase === 'recording' || phase === 'transcribing'}
            onChange={e => setLanguage(e.target.value)}
            className="ws-field"
          >
            <option value="auto">Auto-detect</option>
            <option value="en">English</option>
          </select>
        </label>

        {phase === 'idle' || phase === 'review' ? (
          <button
            type="button"
            disabled={disabled}
            onClick={startRecording}
            className="df-button df-button-secondary"
          >
            <Mic size={14} aria-hidden="true" /> Push to talk
          </button>
        ) : null}

        {phase === 'requesting' && (
          <>
            <span role="status" className="ws-status" data-tone="info">
              Waiting for microphone…
            </span>
            <button type="button" onClick={cancelRecording} className="df-button df-button-secondary">
              <X size={14} aria-hidden="true" /> Cancel
            </button>
          </>
        )}

        {phase === 'recording' && (
          <>
            <span role="status" className="ws-status" data-tone="warning">
              Recording… {seconds}s / {MAX_RECORD_SECONDS}s
            </span>
            <button type="button" onClick={finishRecording} className="df-button ws-dark">
              <Square size={14} aria-hidden="true" /> Stop &amp; transcribe
            </button>
            <button type="button" onClick={cancelRecording} className="df-button df-button-secondary">
              <X size={14} aria-hidden="true" /> Cancel
            </button>
          </>
        )}

        {phase === 'transcribing' && (
          <span role="status" className="ws-status" data-tone="info">
            Transcribing locally…
          </span>
        )}
      </div>

      <p className="ws-text text-xs">
        Experimental · Draft-only — accuracy is unverified and Hindi dictation is not supported. Review and edit the transcript before inserting. Voice never triggers approvals, sends, or sign-off.
      </p>

      {error && (
        <p role="alert" className="case-message" data-tone="error">
          {error}
        </p>
      )}

      {phase === 'review' && (
        <div className="space-y-2">
          <label className="block text-xs">
            <span>
              Editable transcript draft
              {meta ? ` · Detected ${meta.language} · ${meta.duration_seconds}s` : ''}
            </span>
            <textarea
              aria-label="Voice transcript draft"
              value={transcript}
              onChange={e => setTranscript(e.target.value)}
              rows={3}
              className="ws-field block w-full"
            />
          </label>
          <div className="ws-actions">
            <button
              type="button"
              onClick={handleInsert}
              disabled={!transcript.trim()}
              className="df-button ws-dark"
            >
              Insert into draft
            </button>
            <button
              type="button"
              onClick={() => {
                setTranscript('');
                setMeta(null);
                setPhase('idle');
              }}
              className="df-button df-button-secondary"
            >
              Discard
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
