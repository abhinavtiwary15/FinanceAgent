import { benchmarkSeries } from './benchmark.mjs';
import React, { useState, useEffect, useRef } from 'react';
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, Legend, ResponsiveContainer,
  CartesianGrid, Cell, PieChart, Pie
} from 'recharts';
import { useScopedData } from '../../shared/useScopedData';
import { downloadFile, requireSnapshot } from './exports.mjs';
import { api, safeStr, safeFloat, safeInt } from '../../shared/api';
import { useAppData } from '../../shared/AppDataContext';
import { SkeletonCard } from '../../shared/Skeleton';
import { filingMonth, formatCount, formatINR, isFilingMonth, WorkspaceHeader } from '../../shared/FinancialView';
import { AlertCircle, AlertTriangle, CheckCircle2, Download, Hourglass } from 'lucide-react';

// ─── Colour tokens (match design system) ───────────────────────────────────
const C = {
  ink:    'var(--color-ink)',
  brass:  'var(--color-accent-ink)',
  paper:  'var(--color-paper)',
  red:    'var(--color-danger-ink)',
  ink45:  'var(--ws-muted)',
  grid:   'var(--ws-rule)',
  tooltip: { backgroundColor: 'var(--df-chart-tip)', borderColor: 'var(--df-control-line)', color: 'var(--df-chart-tip-ink)', borderRadius: '0px', fontSize: '11px', fontFamily: 'Manrope' },
  tooltipText: { color: 'var(--df-chart-tip-ink)' },
};

const INR = formatINR;
const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const tick = { fill: 'var(--ws-muted)', fontSize: 10 };
const categories = {
  CLEAN_MATCH: ['Clean matches', 'var(--ws-success)'],
  MISSING_IN_2B: ['Missing in GSTR-2B', 'var(--ws-critical)'],
  AMOUNT_MISMATCH: ['Amount mismatch', 'var(--ws-warning)'],
  TIMING_DIFFERENCE: ['Timing difference', 'var(--color-series)'],
  DUPLICATE_CLAIM: ['Duplicate claim', 'var(--ws-info)'],
  MISSING_IN_REGISTER: ['Missing in register', 'var(--df-chart-unrated)'],
};

function FilingTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return <div className="ws-chart-tip"><strong>{filingMonth(row.filing_period)}</strong>
    <div>ITC at risk · {formatINR(row.total_itc_at_risk)}</div>
    <div>Mismatches · {formatCount(safeInt(row.mismatch_count))}</div>
  </div>;
}

function FilingExposureChart({ rows }) {
  const dated = rows.filter(row => isFilingMonth(row.filing_period)).sort((a, b) => a.filing_period.localeCompare(b.filing_period));
  const undated = rows.filter(row => !isFilingMonth(row.filing_period));
  return <>
    {dated.length ? <div className="ws-panel-body">
      <div className="ws-chart">
        <ResponsiveContainer width="100%" height="100%">
          <BarChart data={dated} margin={{ top: 4, right: 10, left: 5, bottom: 2 }} barCategoryGap="30%">
            <CartesianGrid vertical={false} stroke="var(--ws-rule)" />
            <XAxis dataKey="filing_period" tickFormatter={filingMonth} tick={tick} minTickGap={16} tickLine={false} axisLine={false} />
            <YAxis tickFormatter={value => '₹' + compact.format(value)} width={48} tick={tick} tickLine={false} axisLine={false} />
            <Tooltip content={<FilingTooltip />} cursor={{ fill: 'var(--df-chart-cursor)' }} />
            <Bar isAnimationActive={false} dataKey="total_itc_at_risk" fill="var(--color-series)" maxBarSize={56} />
          </BarChart>
        </ResponsiveContainer>
      </div>
      <div className="ws-report-months" aria-label="Filing period values">{dated.map(row => <div key={row.filing_period}>
        <span className="ws-label">{filingMonth(row.filing_period)}</span>
        <span className="ws-mono">{formatINR(row.total_itc_at_risk)}</span>
        <small className="ws-text">{formatCount(safeInt(row.mismatch_count))} mismatches</small>
      </div>)}</div>
    </div> : <p className="ws-state">No dated filing periods in this scope.</p>}
    {undated.map((row, index) => <div className="ws-unfiled" key={safeStr(row.filing_period) + index}>
      <strong>{safeStr(row.filing_period) || 'Filing period unavailable'}</strong>
      <span className="ws-text">{formatCount(safeInt(row.mismatch_count))} mismatches · {formatINR(row.total_itc_at_risk)} at risk</span>
    </div>)}
  </>;
}

// ─── Custom Tooltip ──────────────────────────────────────────────────────────
function CustomTooltip({ active, payload, label, currency }) {
  if (!active || !payload || !payload.length) return null;
  return (
    <div className="ws-chart-tip">
      <p className="font-mono font-bold mb-1">{label}</p>
      {payload.map((p, i) => (
        <p key={i}>
          {p.name}: {currency ? INR(p.value) : Number(p.value).toLocaleString('en-IN')}
        </p>
      ))}
    </div>
  );
}

// ─── Main Component ──────────────────────────────────────────────────────────
export default function ReportsAnalytics() {
  const context = useAppData();
  const bigqueryAvailable = context.bigqueryAvailable !== false;
  const [dataSource, setDataSource] = useState(bigqueryAvailable ? 'bigquery' : 'local');
  const activeSource = bigqueryAvailable ? dataSource : 'local';
  const sourceControl = context.session.imports_enabled && <label className="ws-field-group ws-report-source">
    <span className="ws-label">Reports source</span>
    <select className="ws-field" value={activeSource} onChange={event => setDataSource(event.target.value)}>
      {bigqueryAvailable && <option value="bigquery">BigQuery (cloud)</option>}
      <option value="local">Imported locally</option>
    </select>
  </label>;
  return activeSource === "local" ? <LocalReports context={context} sourceControl={sourceControl} /> : <CloudReports sourceControl={sourceControl} />;
}

function LocalReports({ context, sourceControl }) {
  const [client, setClient] = useState('');
  const [type, setType] = useState('summary');
  const [feedback, setFeedback] = useState(null);
  const request = useRef(null);
  const result = useScopedData(client, signal => api.getExportSnapshot({ type: 'summary', source: 'local', client_gstin: client }, signal));
  useEffect(() => () => request.current?.abort(), [client, type]);

  async function exportPdf(event) {
    event.preventDefault();
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    setFeedback({ busy: true });
    try {
      const snapshot = requireSnapshot(await api.getExportSnapshot({ type, source: 'local', client_gstin: client }, signal));
      const { renderReport } = await import('./reports.mjs');
      const pdf = await renderReport({ type, client, profile: context.profile, data: snapshot.data, snapshot }, signal);
      if (!signal.aborted) {
        downloadFile(pdf, `FinAgent_local_${type}.pdf`);
        setFeedback(null);
      }
    } catch (error) {
      if (!signal.aborted) setFeedback({ error: error.message });
    }
  }

  const snapshot = result.data;
  const clients = snapshot?.data?.clients || [];
  const trend = snapshot?.data?.trend || [];
  const distribution = snapshot?.data?.distribution || [];
  const distributed = distribution.reduce((sum, row) => sum + safeInt(row.value), 0);
  return <div className="ws-page ws-reports">
    <WorkspaceHeader title="Reports & Analytics · Imported locally" description="Inspect completed local runs and generate a PDF for the chosen client scope.">
      {sourceControl}
    </WorkspaceHeader>
    <div className="ws-overview-grid">
      <section className="ws-panel ws-report-summary">
        <header className="ws-panel-heading"><div><h2>Report snapshot</h2><p className="ws-text">Completed runs for the selected scope</p></div></header>
        {result.loading ? <p role="status" className="ws-state">Loading local reconciliation…</p> :
          result.error ? <p role="alert" className="ws-state">Local reconciliation unavailable. {result.error}</p> :
          snapshot?.total ? <div className="ws-panel-body">
            <p className="ws-report-total ws-mono">{formatINR(clients.reduce((sum, row) => sum + safeFloat(row.total_itc_at_risk), 0))}</p>
            <p className="ws-label">Total ITC at risk</p>
            <p className="ws-text">{formatCount(snapshot.total)} classified invoices · {formatCount(clients.length)} clients</p>
            <p className="ws-text">Snapshot · <time dateTime={snapshot.snapshot_at}>{new Date(snapshot.snapshot_at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</time></p>
          </div> : <p className="ws-state">No classified invoices in completed local runs for this scope.</p>}
      </section>
      <section className="ws-panel ws-report-controls">
        <header className="ws-panel-heading"><div><h2>Audit Report Builder</h2><p className="ws-text">Choose a client and the content to include.</p></div></header>
        <form className="ws-panel-body" onSubmit={exportPdf}>
          <label className="ws-field-group"><span className="ws-label">Client</span><select className="ws-field" value={client} onChange={event => { setFeedback(null); setClient(event.target.value); }}>
            <option value="">All authorized clients</option>
            {(context.session.clients || []).map(gstin => <option key={gstin} value={gstin}>{gstin}</option>)}
          </select></label>
          <label className="ws-field-group"><span className="ws-label">PDF report</span><select className="ws-field" value={type} onChange={event => { setFeedback(null); setType(event.target.value); }}>
            <option value="summary">Summary risk report</option><option value="detailed">Detailed mismatch audit log</option>
            <option value="compliance">Vendor compliance assessment</option><option value="quality">Data quality defect list</option>
          </select></label>
          <button className="df-button ws-dark" type="submit" disabled={feedback?.busy || result.loading || Boolean(result.error)}>
            <Download size={15} aria-hidden="true" /> {feedback?.busy ? "Generating…" : "Generate PDF"}
          </button>
          {feedback?.error && <p className="ws-text" role="alert">{feedback.error}</p>}
        </form>
      </section>
    </div>
    {snapshot?.total > 0 && <>
      <div className="ws-overview-grid">
        <section className="ws-panel">
          <header className="ws-panel-heading"><div><h2>Exposure by filing period</h2><p className="ws-text">ITC at risk in the selected snapshot</p></div></header>
          <FilingExposureChart rows={trend} />
        </section>
        <section className="ws-panel">
          <header className="ws-panel-heading"><div><h2>Reconciliation breakdown</h2><p className="ws-text">Invoice counts by outcome</p></div></header>
          <div className="ws-panel-body ws-share-list">{distribution.length ? distribution.map(row => {
            const [label, color] = categories[row.name] || [safeStr(row.name).replaceAll("_", " ") || "Unclassified", "var(--ws-muted)"];
            return <div className="ws-share-row" key={row.name}>
              <span>{label}</span><span className="ws-track" aria-hidden="true"><span style={{ width: (distributed ? 100 * row.value / distributed : 0) + "%", "--swatch": color }} /></span>
              <span className="ws-number">{formatCount(row.value)}</span>
            </div>;
          }) : <p className="ws-text">No outcome breakdown for this snapshot.</p>}</div>
        </section>
      </div>
      <section className="ws-panel">
        <header className="ws-panel-heading"><div><h2>Client summary</h2><p className="ws-text">Figures used for this local report scope</p></div></header>
        <div className="ws-table-wrap" tabIndex={0} role="region" aria-label="Local report client summary">
          <table className="ws-table"><thead><tr><th scope="col">Client GSTIN</th><th scope="col" className="ws-number">Invoices</th><th scope="col" className="ws-number">ITC at risk</th></tr></thead>
            <tbody>{clients.map(row => <tr key={row.client_gstin}><th scope="row" className="ws-table-id">{row.client_gstin}</th>
              <td className="ws-number">{formatCount(row.total_invoices)}</td><td className="ws-number">{formatINR(row.total_itc_at_risk)}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
    </>}
  </div>;
}

function CloudReports({ sourceControl }) {
  const contextData = useAppData();

  const benchmarkData = benchmarkSeries(contextData.benchmark || []);
  const clients = contextData.clients || [];
  const loading = !contextData.prefetchDone;
  const [reportType, setReportType] = useState('summary');
  const [selectedClient, setSelectedClient] = useState('');
  const [retry, setRetry] = useState(0);
  const risks = useScopedData(retry, signal => api.getAnalyticsRiskByClient(signal));
  const trend = useScopedData(JSON.stringify([selectedClient, retry]), signal => api.getAnalyticsTrend(selectedClient, signal));
  const riskByClient = risks.data || [];
  const trendData = trend.data || [];
  const analyticsLoading = risks.loading || trend.loading;
  const analyticsError = risks.error || trend.error;
  const fetchAnalytics = () => setRetry(value => value + 1);
  const reportKey = JSON.stringify([selectedClient, reportType]);
  const [feedback, setFeedback] = useState(null);
  const reportStatus = feedback?.key === reportKey ? feedback.status : null;
  const reportError = feedback?.key === reportKey ? feedback.error : '';
  const generation = useRef(null);
  useEffect(() => () => generation.current?.abort(), [reportKey]);

  // Dynamic mismatch distribution derived from selectedClient or all clients
  const activeClients = selectedClient
    ? clients.filter(c => c.client_gstin === selectedClient)
    : clients;

  const mismatchDistribution = [
    { name: 'Clean Matches',   value: activeClients.reduce((s, c) => s + safeInt(c.clean_match_count), 0), color: 'var(--ws-success)' },
    { name: 'Timing Diff',     value: activeClients.reduce((s, c) => s + safeInt(c.timing_difference_count), 0), color: 'var(--sculpture-ledger)' },
    { name: 'Missing in 2B',   value: activeClients.reduce((s, c) => s + safeInt(c.missing_in_2b_count), 0), color: C.red },
    { name: 'Amt Mismatch',    value: activeClients.reduce((s, c) => s + safeInt(c.amount_mismatch_count), 0), color: C.brass },
    { name: 'Duplicate',       value: activeClients.reduce((s, c) => s + safeInt(c.duplicate_claim_count), 0), color: 'var(--ws-warning)' },
    { name: 'Missing in Reg',  value: activeClients.reduce((s, c) => s + safeInt(c.missing_in_register_count), 0), color: 'var(--df-chart-unrated)' },
  ];
  const totalRows = mismatchDistribution.reduce((s, d) => s + d.value, 0);

  const targetScale = benchmarkData.at(-1);
  const speedup = targetScale && (targetScale.pandas / targetScale.cudf).toFixed(2);
  const demo = contextData?.source === 'demo';
  const quality = useScopedData(JSON.stringify([reportKey, demo]), signal =>
    reportType === 'quality' && !demo ? api.getDataQuality(selectedClient, signal) : Promise.resolve({}));
  const qualityReady = quality.coverage !== 'local_only' && !quality.error && quality.source !== 'demo' && Array.isArray(quality.data);
  const exportAllowed = contextData?.source === 'live' && (reportType === 'quality' ? qualityReady :
    reportType === 'summary' ? !contextData.sourceError && !analyticsLoading && !analyticsError : true);

  // ── Filtered risk-by-client for charts ──
  const displayRiskByClient = selectedClient
    ? riskByClient.filter(r => r.client_gstin === selectedClient)
    : riskByClient.slice(0, 10);

  // Abbreviate GSTIN for chart labels
  const riskChartData = displayRiskByClient.map(r => ({
    ...r,
    label: safeStr(r.client_gstin).slice(-6),
    total_itc_at_risk: safeFloat(r.total_itc_at_risk),
    risk_count: safeInt(r.risk_count),
    missing_in_2b: safeInt(r.missing_in_2b),
    amount_mismatch: safeInt(r.amount_mismatch),
    timing_diff: safeInt(r.timing_diff),
    duplicate: safeInt(r.duplicate),
  }));

  // ── PDF generation ──
  const handleGenerateReport = async (e) => {
    e.preventDefault();
    if (!exportAllowed) return;
    const controller = new AbortController();
    generation.current?.abort();
    generation.current = controller;
    const { signal } = controller;
    const store = (status, error) => setFeedback({ key: reportKey, status, error });
    store('generating');
    try {
      const snapshot = requireSnapshot(await api.getExportSnapshot({ type: reportType, client_gstin: selectedClient }, signal));
      const { renderReport } = await import('./reports.mjs');
      const pdf = await renderReport({ type: reportType, client: selectedClient, profile: contextData.profile,
        data: snapshot.data, snapshot }, signal);
      if (signal.aborted) return;
      const date = new Date().toISOString().slice(0, 10);
      downloadFile(pdf, `FinAgent_${reportType}_${selectedClient || 'ALL'}_${date}.pdf`);
      store('success');
    } catch (error) {
      if (!signal.aborted) store('error', error.message || 'Unknown error');
    }
  };

  if (loading) {
    return (
      <div className="space-y-6 font-sans">
        <div className="flex justify-between items-end border-b border-ink border-opacity-10 pb-4">
          <div>
            <h1 className="page-title opacity-25">Reports &amp; Analytics</h1>
            <p className="font-sans text-xs text-ink-45 mt-1">Loading analytics data…</p>
          </div>
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <SkeletonCard height={300} />
          <SkeletonCard height={300} />
          <SkeletonCard height={300} />
          <SkeletonCard height={300} />
        </div>
      </div>
    );
  }

  return (
    <div className="ws-page ws-reports">
      <WorkspaceHeader title="Reports & Analytics" description="Explore exposure, filing-period activity and audit exports for the selected client.">
        {sourceControl}
      </WorkspaceHeader>
        {/* Audit Report Builder */}
        <div className="ws-panel ws-panel-body ws-report-builder">
          <div>
            <h2 className="section-header mb-4">Audit Report Builder</h2>
            <form onSubmit={handleGenerateReport} className="space-y-4 text-xs text-ink font-sans">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="report-client" className="label-caps">Client GSTIN Profile</label>
                  <select id="report-client" value={selectedClient} onChange={(e) => setSelectedClient(e.target.value)}
                    className="ws-field text-xs">
                    <option value="">All Client Entities</option>
                    {(Array.isArray(clients) ? clients : []).map(c => (
                      <option key={safeStr(c.client_gstin)} value={safeStr(c.client_gstin)}>{safeStr(c.client_gstin)}</option>
                    ))}
                  </select>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="report-type" className="label-caps">Audit Scope</label>
                  <select id="report-type" value={reportType} onChange={(e) => { setReportType(e.target.value); setFeedback(null); }}
                    className="ws-field text-xs">
                    <option value="summary">Summary Risk Report</option>
                    <option value="detailed">Detailed Mismatch Audit Log</option>
                    <option value="compliance">Vendor Compliance Assessment</option>
                    <option value="quality">Data Quality Defect List</option>
                  </select>
                </div>
              </div>

              {reportType === 'quality' && !demo && !qualityReady && (
                quality.error || quality.coverage === 'local_only' ? <p role="alert">Data quality unavailable. PDF export is disabled.</p> :
                  <p role="status">Checking data quality availability…</p>
              )}
              {demo && <p>Exports are disabled for demo data.</p>}
              {/* Status feedback */}
              {reportStatus === 'success' && (
                <div className="flex items-center gap-2 bg-paper border border-brass border-opacity-60 px-3 py-2 text-xs text-brass font-sans">
                  <CheckCircle2 size={14} aria-hidden="true" />
                  PDF generated and downloaded successfully.
                </div>
              )}
              {reportStatus === 'error' && (
                <div className="df-notice flex items-center gap-2 px-3 py-2 text-xs font-sans" data-tone="error">
                  <AlertCircle size={14} aria-hidden="true" />
                  Report generation failed: {reportError || 'Unknown error'}
                </div>
              )}
              {reportStatus === 'generating' && (
                <div className="flex items-center gap-2 bg-paper border border-ink border-opacity-20 px-3 py-2 text-xs text-ink-45 font-sans animate-pulse">
                  <Hourglass size={14} aria-hidden="true" />
                  Building PDF…
                </div>
              )}

              <div className="flex items-end gap-3 pt-1">
                <button type="button"
                  onClick={() => { setSelectedClient(''); setReportType('summary'); setFeedback(null); }}
                  className="flex-1 border border-ink text-ink btn-outline-hover font-sans font-semibold text-xs py-2">
                  Reset
                </button>
                <button type="submit" disabled={!exportAllowed || reportStatus === 'generating'}
                  className="df-button ws-dark">
                  <Download size={15} aria-hidden="true" />
                  Generate PDF
                </button>
              </div>
            </form>
          </div>
          <p className="text-[10px] text-ink-45 mt-4 border-t border-ink border-opacity-10 pt-3">
            The PDF includes the selected report and client scope.
          </p>
        </div>
      {/* ── ROW 1: Risk by Client + Time Trend ── */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">

        {/* Risk by Client — ranked bar */}
        <div className="ws-panel p-4 flex flex-col">
          <div className="mb-3">
            <h2 className="section-header">ITC at Risk — by Client</h2>
            <p className="body-secondary mt-0.5">Total ITC exposure ranked by client entity (top 10)</p>
          </div>
          {analyticsLoading ? (
            <div className="h-[260px] flex items-center justify-center text-ink-45 text-xs font-mono animate-pulse">
              Loading analytics…
            </div>
          ) : analyticsError ? (
            <div className="h-[260px] flex flex-col items-center justify-center p-4 border border-vermillion border-opacity-30 text-center font-sans">
              <AlertTriangle size={24} className="text-vermillion mb-1" aria-hidden="true" />
              <p className="text-xs font-semibold text-vermillion mb-1">Failed to load analytics</p>
              <p className="text-[11px] font-mono text-ink-70 mb-3 max-w-xs">{analyticsError}</p>
              <button type="button" onClick={() => fetchAnalytics()} className="bg-brass text-ink px-3 py-1.5 text-xs font-semibold hover:bg-brass-hover">
                Retry Query
              </button>
            </div>
          ) : riskChartData.length === 0 ? (
            <div className="h-[260px] flex items-center justify-center text-ink-45 text-xs font-mono">
              No data available
            </div>
          ) : (
            <div className="h-[15rem] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={riskChartData} layout="vertical" margin={{ top: 0, right: 60, left: 10, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={C.grid} horizontal={false} />
                  <XAxis type="number" stroke={C.ink} style={{ fontSize: '9px', fontFamily: 'IBM Plex Mono' }} tickLine={false}
                    tickFormatter={v => v >= 1e5 ? `${(v / 1e5).toFixed(1)}L` : v >= 1000 ? `${(v / 1000).toFixed(0)}K` : v} />
                  <YAxis type="category" dataKey="label" stroke={C.ink} style={{ fontSize: '9px', fontFamily: 'IBM Plex Mono' }} tickLine={false} width={50} />
                  <Tooltip content={<CustomTooltip currency />} />
                  <Bar isAnimationActive={false} dataKey="total_itc_at_risk" name="ITC at Risk" radius={0} maxBarSize={16}>
                    {riskChartData.map((_, i) => (
                      <Cell key={i} fill={i === 0 ? C.brass : "var(--color-series)"} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
          {/* Mini table of top 3 */}
          {!analyticsLoading && !analyticsError && riskChartData.length > 0 && (
            <div className="mt-3 pt-3 border-t border-ink border-opacity-10 grid grid-cols-3 gap-2 text-[10px]">
              {riskChartData.slice(0, 3).map((r, i) => (
                <div key={i} className="flex flex-col gap-0.5">
                  <span className="font-mono text-brass">{['①', '②', '③'][i]} {safeStr(r.client_gstin).slice(-8)}</span>
                  <span className="font-semibold text-ink">{INR(r.total_itc_at_risk)}</span>
                  <span className="text-ink-45">{r.risk_count} risk invoices</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <section className="ws-panel">
          <header className="ws-panel-heading"><div><h2>Exposure by filing period</h2><p className="ws-text">Time series of dated GSTR-2B filing periods</p></div></header>
          {analyticsLoading ? <p role="status" className="ws-state">Loading trend data…</p> :
            analyticsError ? <div className="ws-state" role="alert"><p>{analyticsError}</p><button type="button" onClick={fetchAnalytics} className="df-button df-button-secondary mt-2">Retry Query</button></div> :
            <FilingExposureChart rows={trendData} />}
        </section>
      </div>

      {/* ── ROW 2: Mismatch-type breakdown by client + Mismatch distribution ── */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">

        {/* Mismatch-type breakdown stacked bar */}
        <div className="ws-panel p-4 flex flex-col">
          <div className="mb-3">
            <h2 className="section-header">Mismatch Breakdown — by Client</h2>
            <p className="body-secondary mt-0.5">Which clients have the most Missing-in-2B vs Amount-mismatch</p>
          </div>
          {analyticsLoading ? (
            <div className="h-[260px] flex items-center justify-center text-ink-45 text-xs font-mono animate-pulse">Loading…</div>
          ) : riskChartData.length === 0 ? (
            <div className="h-[260px] flex items-center justify-center text-ink-45 text-xs font-mono">No data</div>
          ) : (
            <div className="h-[15rem] w-full min-w-0">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={riskChartData} margin={{ top: 0, right: 10, left: -20, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke={C.grid} />
                  <XAxis dataKey="label" stroke={C.ink} style={{ fontSize: '9px', fontFamily: 'IBM Plex Mono' }} tickLine={false} />
                  <YAxis stroke={C.ink} style={{ fontSize: '9px', fontFamily: 'IBM Plex Mono' }} tickLine={false} axisLine={false} />
                  <Tooltip content={<CustomTooltip />} />
                  <Legend wrapperStyle={{ fontSize: '9px', fontFamily: 'Manrope' }} iconSize={8} />
                  <Bar isAnimationActive={false} dataKey="missing_in_2b"   name="Missing in 2B"   stackId="a" fill={C.red}    maxBarSize={28} />
                  <Bar isAnimationActive={false} dataKey="amount_mismatch" name="Amt Mismatch"    stackId="a" fill={C.brass}  maxBarSize={28} />
                  <Bar isAnimationActive={false} dataKey="timing_diff"     name="Timing Diff"     stackId="a" fill="var(--sculpture-ledger)"  maxBarSize={28} />
                  <Bar isAnimationActive={false} dataKey="duplicate"       name="Duplicate"       stackId="a" fill="var(--df-chart-unrated)"  maxBarSize={28} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>

        {/* Mismatch Distribution Donut */}
        <div className="ws-panel p-4 flex flex-col">
          <div className="mb-3">
            <h2 className="section-header">Mismatch Distribution</h2>
            <p className="body-secondary mt-0.5">Structural distribution of all reconciled transaction records</p>
          </div>
          {totalRows > 0 ? (
            <>
          <div className="flex items-center justify-center h-[13rem] relative">
            <ResponsiveContainer width="100%" height="100%">
              <PieChart>
                <Pie isAnimationActive={false} data={mismatchDistribution} cx="50%" cy="50%" innerRadius={55} outerRadius={80} paddingAngle={2} dataKey="value">
                  {mismatchDistribution.map((entry, index) => (
                    <Cell key={`cell-${index}`} fill={entry.color} fillOpacity={0.88} />
                  ))}
                </Pie>
                <Tooltip contentStyle={C.tooltip} labelStyle={C.tooltipText} itemStyle={C.tooltipText} formatter={(value) => [`${Number(value).toLocaleString()} rows`]} />
              </PieChart>
            </ResponsiveContainer>
            <div className="absolute flex flex-col items-center justify-center font-mono pointer-events-none">
              <span className="text-[10px] text-ink-45 uppercase font-sans">Total</span>
              <span className="text-sm font-bold text-ink">{totalRows.toLocaleString('en-IN')}</span>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-x-4 gap-y-1 text-[10px] font-sans text-ink mt-2">
            {mismatchDistribution.map((item) => (
              <div key={item.name} className="flex items-center gap-1.5 truncate">
                <span className="w-2 h-2 shrink-0" style={{ backgroundColor: item.color }} />
                <span className="truncate">{item.name} <span className="text-ink-45">({((item.value / totalRows) * 100).toFixed(0)}%)</span></span>
              </div>
            ))}
          </div>
            </>
          ) : <p>{contextData?.sourceError ? 'Mismatch distribution unavailable.' : 'No reconciliation data for the selected scope.'}</p>}
        </div>
      </div>

      {/* ── ROW 3: Compute Performance ── */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-4">
        <div className="ws-panel p-4 flex flex-col h-[300px]">
          <div className="mb-2">
            <h2 className="section-header">Historical benchmark results (unverified provenance)</h2>
            <p className="body-secondary mt-0.5 mb-2">Checked-in pandas and cuDF timing records. These are not current processing times.</p>
          </div>
          {targetScale ? (
            <>
          <div className="flex-1 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={benchmarkData} margin={{ top: 10, right: 10, left: -25, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke={C.grid} />
                <XAxis dataKey="scale" stroke={C.ink} style={{ fontSize: '9px', fontFamily: 'IBM Plex Mono' }} tickLine={false} />
                <YAxis stroke={C.ink} style={{ fontSize: '9px', fontFamily: 'IBM Plex Mono' }} tickLine={false} axisLine={false} />
                <Tooltip contentStyle={C.tooltip} labelStyle={C.tooltipText} itemStyle={C.tooltipText} formatter={(v) => [`${safeFloat(v).toFixed(4)} s`]} />
                <Legend wrapperStyle={{ fontSize: '9px', fontFamily: 'Manrope' }} iconSize={8} />
                <Bar isAnimationActive={false} dataKey="pandas" name="Pandas CPU" fill={C.ink} fillOpacity={0.65} />
                <Bar isAnimationActive={false} dataKey="cudf"   name="cuDF GPU"   fill={C.brass} />
              </BarChart>
            </ResponsiveContainer>
          </div>
              <p className="text-xs font-mono">{speedup}× CPU/GPU time ratio at {targetScale.scale}.</p>
              {benchmarkData.some(row => row.unverified) && <p className="text-xs">Unverified provenance · benchmark_results.csv</p>}
            </>
          ) : <p>Benchmark unavailable.</p>}
        </div>


      </div>
    </div>
  );
}
