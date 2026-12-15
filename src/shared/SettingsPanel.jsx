import React, { useState, useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useAppData } from './AppDataContext';
import { api, safeStr } from './api';

/**
 * Client-side GSTIN structural validator.
 * Mirrors the regex and checks in server.js POST /api/clients and
 * pipeline/validators.py _GSTIN_RE so the user gets instant feedback
 * without a server round-trip. The server still validates authoritatively.
 *
 * Returns null if valid, or a short error string if invalid.
 */
function validateGstin(raw) {
  const v = raw.trim().toUpperCase();
  if (v.length !== 15)
    return `GSTIN must be exactly 15 characters (got ${v.length}).`;
  const stateCode = parseInt(v.slice(0, 2), 10);
  if (!/^\d{2}$/.test(v.slice(0, 2)) || stateCode < 1 || stateCode > 37)
    return `State code '${v.slice(0, 2)}' is invalid — must be 01 to 37.`;
  if (!/^[A-Z]{5}$/.test(v.slice(2, 7)))
    return `PAN segment (positions 3–7) must be 5 uppercase letters; got '${v.slice(2, 7)}'.`;
  if (!/^\d{4}$/.test(v.slice(7, 11)))
    return `PAN segment (positions 8–11) must be 4 digits; got '${v.slice(7, 11)}'.`;
  if (!/^[A-Z]$/.test(v.slice(11, 12)))
    return `Position 12 must be 1 uppercase letter; got '${v.slice(11, 12)}'.`;
  if (!/^[1-9A-Z]$/.test(v.slice(12, 13)))
    return `Entity code (position 13) must be 1–9 or A–Z; got '${v.slice(12, 13)}'.`;
  if (v[13] !== 'Z')
    return `Position 14 must be the letter Z; got '${v[13]}'.`;
  if (!/^[0-9A-Z]$/.test(v.slice(14, 15)))
    return `Checksum (position 15) must be alphanumeric; got '${v.slice(14, 15)}'.`;
  return null; // valid
}

export default function SettingsPanel({ onClose }) {
  const { profile: contextProfile, updateProfile, clients, setClients, session } = useAppData() || {};

  const [tab, setTab] = useState('profile'); // 'profile' | 'clients' | 'ai'
  const [aiPolicy, setAiPolicy] = useState(null);
  const [aiMode, setAiMode] = useState('rules');
  const [allowedCloud, setAllowedCloud] = useState(false);
  const [aiReadiness, setAiReadiness] = useState(null);
  const [aiStatusMsg, setAiStatusMsg] = useState('');
  const [aiError, setAiError] = useState('');
  const [aiBusy, setAiBusy] = useState(false);

  const [newGstin, setNewGstin] = useState('');
  const [newName, setNewName] = useState('');
  const [clientAddError, setClientAddError] = useState('');
  const [clientAddSuccess, setClientAddSuccess] = useState('');
  const [submittingClient, setSubmittingClient] = useState(false);

  const [profile, setProfile] = useState({ name: '', role: '', firm: '', license: '', email: '' });

  const [saveStatus, setSaveStatus] = useState(null); // null | 'success' | 'error'
  const saveTimer = useRef(null);

  // Sync profile from context
  useEffect(() => {
    if (contextProfile) setProfile(contextProfile);
  }, [contextProfile]);

  const dialog = useRef(null);
  const onboarding = useRef(null);
  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      onboarding.current?.abort();
      element.close();
      document.body.style.overflow = previousOverflow;
      clearTimeout(saveTimer.current);
      opener?.focus();
    };
  }, []);

  const handleSave = (section) => {
    if (section !== 'profile') return;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    const name = profile.name.trim();
    if (!name) {
      setSaveStatus('error');
      return;
    }
    updateProfile({ ...profile, name });
    setSaveStatus('success');
    saveTimer.current = setTimeout(() => setSaveStatus(null), 3000);
  };

  const clientList = Array.isArray(clients) ? clients : [];
  const canManageAiPolicy = session?.can_manage_ai_policy === true;
  const activeAiMode = aiPolicy?.mode || aiReadiness?.mode || 'rules';

  const tabs = [
    { id: 'profile', label: 'Profile' },
    { id: 'clients', label: 'Clients' },
    ...(session?.mode === 'office' ? [{ id: 'ai', label: 'AI Policy' }] : []),
  ];

  useEffect(() => {
    if (tab !== 'ai' || session?.mode !== 'office') return;
    const ctrl = new AbortController();
    setAiError('');
    Promise.all([api.getAiPolicy(ctrl.signal), api.getReady(ctrl.signal)]).then(([pol, rdy]) => {
      if (ctrl.signal.aborted) return;
      if (pol.data) {
        setAiPolicy(pol.data);
        setAiMode(pol.data.mode);
        setAllowedCloud(Boolean(pol.data.allowed_cloud));
      } else if (pol.error) setAiError(pol.error);
      if (rdy.data?.ai) setAiReadiness(rdy.data.ai);
    });
    return () => ctrl.abort();
  }, [tab, session?.mode]);

  async function saveAiPolicy(event) {
    event.preventDefault();
    setAiBusy(true);
    setAiError('');
    setAiStatusMsg('');
    const result = await api.updateAiPolicy({ mode: aiMode, allowed_cloud: aiMode === 'cloud' && allowedCloud });
    setAiBusy(false);
    if (result.error) { setAiError(result.error); return; }
    setAiPolicy(result.data);
    setAiMode(result.data.mode);
    setAllowedCloud(Boolean(result.data.allowed_cloud));
    setAiStatusMsg('AI policy updated.');
    const rdy = await api.getReady();
    if (rdy.data?.ai) setAiReadiness(rdy.data.ai);
  }

  async function testLocalModel() {
    if (activeAiMode !== 'local') return;
    setAiBusy(true);
    setAiError('');
    setAiStatusMsg('');
    const rdy = await api.getLocalReady();
    setAiBusy(false);
    if (rdy.error) { setAiError(rdy.error); return; }
    if (rdy.data?.ai) {
      setAiReadiness(rdy.data.ai);
      setAiStatusMsg(`Local readiness: ${rdy.data.ai.status} (reachable: ${String(rdy.data.ai.reachable)})`);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby="settings-title" className="df-settings"
      onCancel={event => { event.preventDefault(); onClose(); }}>
      <div className="df-settings-frame">
        <header className="df-settings-header">
          <h2 id="settings-title" className="df-section-heading">Settings</h2>
          <button type="button" onClick={onClose} className="df-icon-button" aria-label="Close settings" autoFocus>
            <X size={21} aria-hidden="true" />
          </button>
        </header>
        <div className="df-settings-tabs" role="group" aria-label="Settings sections">
          {tabs.map(item => (
            <button key={item.id} type="button" aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>
              {item.label}
            </button>
          ))}
        </div>
        <div className="df-settings-content">
          {tab === 'profile' && (
            <div className="space-y-4">
              <h3 className="df-section-heading">Preparer profile</h3>
              <p className="df-muted">These details appear on generated PDF reports.</p>
              <Field label="Full Name">
                <input type="text" required aria-label="Preparer name" value={profile.name}
                  onChange={e => setProfile({ ...profile, name: e.target.value })}
                  className="df-field" />
              </Field>
              <Field label="Role / Designation">
                <input type="text" value={profile.role}
                  onChange={e => setProfile({ ...profile, role: e.target.value })}
                  className="df-field" />
              </Field>
              <Field label="Firm / Organisation">
                <input type="text" value={profile.firm}
                  onChange={e => setProfile({ ...profile, firm: e.target.value })}
                  className="df-field" />
              </Field>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <Field label="ICA Licence No.">
                  <input type="text" value={profile.license}
                    onChange={e => setProfile({ ...profile, license: e.target.value })}
                    className="df-field df-identifier" />
                </Field>
                <Field label="Email">
                  <input type="email" value={profile.email}
                    onChange={e => setProfile({ ...profile, email: e.target.value })}
                    className="df-field" />
                </Field>
              </div>
              {saveStatus === 'error' && <p role="alert" className="df-notice" data-tone="error">Enter a preparer name before saving.</p>}
              <SaveRow status={saveStatus} onSave={() => handleSave('profile')} />
            </div>
          )}

          {/* ─── CLIENTS TAB ─── */}
          {tab === 'clients' && (
            <div className="space-y-4">
              <div className="df-panel">
                <h3 className="df-section-heading mb-3">Onboard New Client Entity</h3>
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    setClientAddError('');
                    setClientAddSuccess('');

                    // ── Client-side GSTIN validation (instant, no round-trip) ──
                    const gstinErr = validateGstin(newGstin);
                    if (gstinErr) {
                      setClientAddError(gstinErr);
                      return;
                    }

                    if (submittingClient) return;
                    setSubmittingClient(true);
                    const controller = new AbortController();
                    onboarding.current = controller;
                    const { signal } = controller;
                    const { error } = await api.addClient(newGstin, newName, signal);
                    if (signal.aborted) return;
                    setSubmittingClient(false);
                    if (error) {
                      setClientAddError(error);
                    } else {
                      setClientAddSuccess(`Client ${newGstin.trim().toUpperCase()} onboarded successfully!`);
                      setNewGstin('');
                      setNewName('');
                      // Refresh client list in AppDataContext
                      const { data: updatedClients } = await api.getClients(signal);
                      if (!signal.aborted && updatedClients && setClients) {
                        setClients(updatedClients);
                      }
                    }
                  }}
                  className="space-y-2 text-xs"
                >
                  <div>
                    <label htmlFor="settings-client-gstin" className="df-field-label mb-1">Client GSTIN *</label>
                    <input
                      type="text"
                      placeholder="e.g. 29AAAAA0000A1Z5"
                      id="settings-client-gstin" value={newGstin}
                      onChange={(e) => setNewGstin(e.target.value.toUpperCase())}
                      maxLength={15}
                      className="df-field df-identifier uppercase"
                      required
                    />
                  </div>
                  <div>
                    <label htmlFor="settings-client-name" className="df-field-label mb-1">Display / Company Name (Optional)</label>
                    <input
                      type="text"
                      placeholder="e.g. Acme Logistics Pvt Ltd"
                      id="settings-client-name" value={newName}
                      onChange={(e) => setNewName(e.target.value)}
                      className="df-field"
                    />
                  </div>

                  {clientAddError && (
                    <p role="alert" className="df-notice" data-tone="error"><strong>Onboarding Error</strong> {clientAddError}</p>
                  )}
                  {clientAddSuccess && <p role="status" className="df-notice" data-tone="success">{clientAddSuccess}</p>}

                  <button
                    type="submit"
                    disabled={submittingClient || !newGstin.trim()}
                    className="df-button df-button-primary"
                  >
                    {submittingClient ? 'Validating GSTIN…' : 'Register Client Entity'}
                  </button>
                </form>
              </div>

              <h3 className="df-section-heading">Registered Client Entities ({clientList.length})</h3>
              {clientList.length === 0 ? (
                <p className="df-empty">No clients onboarded yet.</p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="df-table">
                    <thead>
                      <tr><th scope="col">Client Entity</th><th scope="col" className="df-financial">Invoices</th><th scope="col" className="df-financial">ITC Risk</th></tr>
                    </thead>
                    <tbody>
                      {clientList.map(c => (
                        <tr key={c.client_gstin}>
                          <td className="break-all">
                            <span className="df-identifier font-semibold">{safeStr(c.client_gstin)}</span>
                            {c.client_name && c.client_name !== c.client_gstin && <p className="df-muted">{c.client_name}</p>}
                          </td>
                          <td className="df-financial">{Number(c.total_invoice_count || 0).toLocaleString('en-IN')}</td>
                          <td className="df-financial">₹{Number(c.total_itc_at_risk || 0).toLocaleString('en-IN', { maximumFractionDigits: 0 })}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
          {tab === 'ai' && (
            canManageAiPolicy ? (
              <form onSubmit={saveAiPolicy} className="space-y-4">
                <h3 className="df-section-heading">Office AI Policy</h3>
                <p className="df-muted">Choose how this office handles AI drafts and readiness. Local mode sends drafts and bounded investigation steps to loopback Ollama. The protocol was tested with a fake server. Real model behavior remains unverified.</p>
                {aiError && <p role="alert" className="df-status" data-tone="error">{aiError}</p>}
                {aiStatusMsg && <p role="status" className="df-status" data-tone="success">{aiStatusMsg}</p>}
                <Field label="AI Mode">
                  <select aria-label="AI Mode" className="df-field" value={aiMode} onChange={e => setAiMode(e.target.value)} disabled={aiBusy}>
                    <option value="rules">Rules (deterministic, zero network)</option>
                    <option value="local">Local Ollama (loopback only)</option>
                    <option value="cloud">Cloud Gemini (requires explicit consent)</option>
                  </select>
                </Field>
                {aiMode === 'cloud' && (
                  <div className="space-y-2 text-sm">
                    <p>Drafts send placeholders, language, audience and mismatch type, with instructions for using the placeholders.</p>
                    <p>Investigations can send the filing period, ITC-at-risk amount, aggregate vendor counts, case and prior-period status, and correspondence status.</p>
                    <p>Invoice numbers, vendor names and GSTINs are not sent.</p>
                    <label className="flex items-center gap-2">
                      <input type="checkbox" checked={allowedCloud} onChange={e => setAllowedCloud(e.target.checked)} disabled={aiBusy} />
                      Allow these requests to Cloud Gemini
                    </label>
                  </div>
                )}
                {aiPolicy?.set_by && (
                  <p className="df-muted text-xs">Last updated by {aiPolicy.set_by} at {aiPolicy.set_at}</p>
                )}
                {aiReadiness && (
                  <div className="rounded border border-ink/10 p-3 text-sm space-y-1">
                    <p><strong>Provider status:</strong> {aiReadiness.mode} · {aiReadiness.status}</p>
                    {Array.isArray(aiReadiness.models) && aiReadiness.models.length > 0 && (
                      <p><strong>Detected local models:</strong> {aiReadiness.models.join(', ')}</p>
                    )}
                  </div>
                )}
                <div className="flex flex-wrap gap-2 pt-2">
                  <button type="submit" className="df-button df-button-primary" disabled={aiBusy}>Save policy</button>
                  {activeAiMode === 'local' && (
                    <button type="button" className="df-button df-button-secondary" disabled={aiBusy} onClick={testLocalModel}>Test local readiness</button>
                  )}
                </div>
              </form>
            ) : (
              <div className="space-y-4">
                <h3 className="df-section-heading">Office AI Policy</h3>
                <p className="df-muted">Read-only view. Only a firm administrator or CA reviewer can change the office AI policy.</p>
                {aiError && <p role="alert" className="df-status" data-tone="error">{aiError}</p>}
                {aiStatusMsg && <p role="status" className="df-status" data-tone="success">{aiStatusMsg}</p>}
                <div className="rounded border border-ink/10 p-3 text-sm space-y-1">
                  <p><strong>Active mode:</strong> {activeAiMode}</p>
                  <p><strong>Cloud consent:</strong> {aiPolicy?.allowed_cloud ? 'Allowed' : 'Disabled'}</p>
                  {aiPolicy?.set_by && <p className="df-muted text-xs">Last updated by {aiPolicy.set_by} at {aiPolicy.set_at}</p>}
                  {aiReadiness && <p><strong>Provider status:</strong> {aiReadiness.mode} · {aiReadiness.status}</p>}
                </div>
                {activeAiMode === 'local' && (
                  <div className="flex flex-wrap gap-2 pt-2">
                    <button type="button" className="df-button df-button-secondary" disabled={aiBusy} onClick={testLocalModel}>Check local readiness</button>
                  </div>
                )}
              </div>
            )
          )}
        </div>
        <footer className="df-settings-footer">
          <button type="button" className="df-button df-button-secondary" onClick={onClose}>Close</button>
        </footer>
      </div>
    </dialog>
  );
}

function Field({ label, children }) {
  return (
    <label className="grid gap-1">
      <span className="df-field-label">{label}</span>
      {children}
    </label>
  );
}

function SaveRow({ status, onSave }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
      <div>
        {status === 'success' && <span role="status" className="df-status" data-tone="success">Saved successfully</span>}
      </div>
      <button type="button" onClick={onSave} className="df-button df-button-primary">SAVE</button>
    </div>
  );
}
