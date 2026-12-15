import { useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight } from 'lucide-react';
import { brand } from './shared/brand.mjs';
import BrandMark from './shared/BrandMark.jsx';
import { api, setAccessToken } from './shared/api';

const sessionKey = 'decisionforge_session_token';

export default function SessionGate({ children }) {
  const [session, setSession] = useState(null);
  const [token, setToken] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [checkingMode, setCheckingMode] = useState(true);
  const request = useRef(null);

  function signOut() {
    request.current?.abort();
    setAccessToken('');
    sessionStorage.removeItem(sessionKey);
    setSession(null);
    setToken('');
    setBusy(false);
    setCheckingMode(false);
  }

  async function signIn(value) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setAccessToken(value);
    setBusy(true);
    setError('');
    const result = await api.getSession(controller.signal);
    if (controller.signal.aborted) return;
    setBusy(false);
    if (result.error) {
      signOut();
      setError(result.error);
    } else {
      if (result.data?.mode === 'open') {
        setAccessToken('');
        sessionStorage.removeItem(sessionKey);
      } else {
        sessionStorage.setItem(sessionKey, value);
      }
      setSession(result.data);
      setToken('');
    }
  }

  useEffect(() => {
    const logout = () => {
      signOut();
      setError('Your access token expired or was rejected.');
    };
    window.addEventListener('decisionforge:unauthorized', logout);
    const controller = new AbortController();
    request.current = controller;
    async function restoreSession() {
      const saved = sessionStorage.getItem(sessionKey);
      if (saved) {
        void signIn(saved);
        setCheckingMode(false);
        return;
      }
      const health = await api.getHealth(controller.signal);
      if (controller.signal.aborted) return;
      if (health.data?.auth_mode === 'open') {
        setAccessToken('');
        sessionStorage.removeItem(sessionKey);
        const result = await api.getSession(controller.signal);
        if (controller.signal.aborted) return;
        if (result.data?.mode === 'open') setSession(result.data);
        else if (result.error) setError(result.error);
      }
      setCheckingMode(false);
    }
    void restoreSession();
    return () => {
      request.current?.abort();
      window.removeEventListener('decisionforge:unauthorized', logout);
    };
  }, []);

  if (session) return children(session, signOut);
  if (checkingMode) {
    return <main className="df-bootstrap grid place-items-center"><p role="status">Opening workspace…</p></main>;
  }
  return (
    <main className="df-signin">
      <div className="df-signin-identity">
        <div className="df-brand">
          <BrandMark shortName={brand.shortName} />
          <span>{brand.name}</span>
        </div>
        <p className="df-signin-display"><em>{brand.category}</em></p>
        <div className="df-signin-ruling" aria-hidden="true" />
      </div>
      <div className="df-signin-panel">
        <a href="/" className="df-return-link"><ArrowLeft size={16} aria-hidden="true" /> Back to {brand.name}</a>
        <form className="df-signin-form" aria-busy={busy}
          onSubmit={event => { event.preventDefault(); if (!busy) void signIn(token.trim()); }}>
          <h1 className="df-page-heading">Sign in to {brand.name}</h1>
          <p className="df-muted">Use the access token issued by your firm to open your workspace.</p>
          <label className="df-field-label" htmlFor="firm-access-token">Firm access token</label>
          <input id="firm-access-token" className="df-field df-identifier"
            type="password" autoComplete="current-password" required value={token}
            aria-invalid={error ? true : undefined} aria-describedby={error ? 'signin-error' : undefined}
            onChange={event => setToken(event.target.value)} />
          {error && <p id="signin-error" role="alert" className="df-notice" data-tone="error">{error}</p>}
          <button type="submit" className="df-button df-button-primary" disabled={busy || !token.trim()}>
            {busy ? 'Signing in…' : 'Sign in'} <ArrowRight size={17} aria-hidden="true" />
          </button>
        </form>
      </div>
    </main>
  );
}
