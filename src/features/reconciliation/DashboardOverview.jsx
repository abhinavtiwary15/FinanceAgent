import { useState } from 'react';
import { ArrowRight, ChevronDown } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { api, safeFloat, safeInt, safeStr } from '../../shared/api';
import { useScopedData } from '../../shared/useScopedData';
import { useAppData } from '../../shared/AppDataContext';
import { SkeletonCard } from '../../shared/Skeleton';
import { filingMonth, formatCount, formatINR, isFilingMonth, WorkspaceHeader } from '../../shared/FinancialView';
import { pageHash } from '../../shared/routes.mjs';

const categories = [
  ['Missing in GSTR-2B', 'missing_in_2b_count', 'var(--color-muted-red)'],
  ['Amount mismatch', 'amount_mismatch_count', 'var(--ws-warning)'],
  ['Timing difference', 'timing_difference_count', 'var(--color-series)'],
  ['Duplicate claim', 'duplicate_claim_count', 'var(--ws-info)'],
  ['Missing in register', 'missing_in_register_count', 'var(--df-chart-unrated)'],
];
const trendColors = { matches: 'var(--color-series)', mismatches: 'var(--ws-critical)' };

function TrendTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return <div className="ws-chart-tip">
    <strong>{filingMonth(row.period)}</strong>
    <div>Clean matches · {formatCount(row.matches)}</div>
    <div>Mismatches · {formatCount(row.mismatches)}</div>
    <div>ITC at risk · {formatINR(row.exposure)}</div>
  </div>;
}

function TrendPanel({ trend }) {
  const rows = trend.data || [];
  const dated = rows.filter(row => isFilingMonth(row.filing_period)).map(row => ({
    period: safeStr(row.filing_period),
    matches: Math.max(0, safeInt(row.total_invoices) - safeInt(row.mismatch_count)),
    mismatches: safeInt(row.mismatch_count),
    exposure: row.total_itc_at_risk,
  })).sort((a, b) => a.period.localeCompare(b.period));
  const undated = rows.filter(row => !isFilingMonth(row.filing_period));
  return <section className="ws-panel" aria-labelledby="overview-trend">
    <header className="ws-panel-heading">
      <div><h2 id="overview-trend">Reconciliation trends</h2><p className="ws-text">Invoice counts by GSTR-2B filing month</p></div>
      <div className="ws-chart-key">
        <span><i aria-hidden="true" style={{ '--swatch': trendColors.matches }} />Clean matches</span>
        <span><i aria-hidden="true" style={{ '--swatch': trendColors.mismatches }} />Mismatches</span>
      </div>
    </header>
    {trend.loading ? <p className="ws-state" role="status">Loading trend data…</p>
      : trend.error ? <p className="ws-state" role="alert">Trend data unavailable.</p>
      : !dated.length ? <p className="ws-state">No dated filing periods for this scope.</p>
      : <div className="ws-panel-body">
        <div className="ws-chart">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={dated} barGap={3} barCategoryGap="26%" margin={{ top: 9, right: 6, left: 0, bottom: 0 }}>
              <CartesianGrid horizontal vertical={false} stroke="var(--ws-rule)" />
              <XAxis dataKey="period" tickFormatter={filingMonth} tickLine={false} axisLine={false} tickMargin={9} minTickGap={16} tick={{ fill: 'var(--ws-muted)', fontSize: 10 }} />
              <YAxis allowDecimals={false} width={32} tickLine={false} axisLine={false} tick={{ fill: 'var(--ws-muted)', fontSize: 10 }} />
              <Tooltip content={<TrendTooltip />} cursor={{ fill: 'var(--df-chart-cursor)' }} />
              <Bar dataKey="matches" fill={trendColors.matches} isAnimationActive={false} />
              <Bar dataKey="mismatches" fill={trendColors.mismatches} isAnimationActive={false} />
            </BarChart>
          </ResponsiveContainer>
        </div>
        <details className="ws-chart-data">
          <summary>Filing-month values</summary>
          <div className="ws-table-wrap" tabIndex={0} role="region" aria-label="Filing-month values">
            <table className="ws-table">
              <thead><tr><th scope="col">Period</th><th scope="col" className="ws-number">Clean</th><th scope="col" className="ws-number">Mismatch</th><th scope="col" className="ws-number">ITC at risk</th></tr></thead>
              <tbody>{dated.map(row => <tr key={row.period}><th scope="row">{filingMonth(row.period)}</th><td className="ws-number">{formatCount(row.matches)}</td><td className="ws-number">{formatCount(row.mismatches)}</td><td className="ws-number">{formatINR(row.exposure)}</td></tr>)}</tbody>
            </table>
          </div>
        </details>
      </div>}
    {undated.map((row, index) => <div className="ws-unfiled" key={safeStr(row.filing_period) + index}>
      <strong>{safeStr(row.filing_period) || 'Filing period unavailable'}</strong>
      <span className="ws-text">{formatCount(safeInt(row.mismatch_count))} mismatches · <span className="ws-mono">{formatINR(row.total_itc_at_risk)}</span> at risk</span>
    </div>)}
  </section>;
}

function QualityInvoice({ flag, canOpen }) {
  const label = safeStr(flag.invoice_number) || 'Statement';
  return canOpen && flag.flag_type === 'UNKNOWN_AMOUNT' && /^[a-f0-9]{64}$/.test(flag.reconciliation_id || '')
    ? <a className="ws-link" href={pageHash('invoice', flag.reconciliation_id)}>{label}</a>
    : label;
}

function QualityPanel({ quality, flags, canOpen, local }) {
  const [expanded, setExpanded] = useState(false);
  return <section className="ws-panel" aria-labelledby="overview-quality">
    <header className="ws-panel-heading">
      <div>
        <h2 id="overview-quality">{quality.coverage === 'local_only' ? 'Local import data quality' : 'Data quality flags'}</h2>
        <p className="ws-text">{quality.loading ? 'Checking data quality…' : quality.error ? 'Data quality flags could not be loaded.' : formatCount(flags.length) + ' flags in this scope.'}
          {local ? ' Imported records.' : quality.coverage === 'local_only' ? ' BigQuery data quality is unavailable.' : ''}</p>
      </div>
      <button type="button" className="df-button df-button-secondary" aria-expanded={expanded} aria-controls="overview-quality-list"
        onClick={() => setExpanded(value => !value)}>{expanded ? 'Collapse' : 'Expand List'} <ChevronDown size={14} aria-hidden="true" /></button>
    </header>
    <div id="overview-quality-list" hidden={!expanded}>
      {quality.loading ? <p role="status" className="ws-state">Loading data quality…</p>
        : quality.error ? <p role="alert" className="ws-state">Data quality unavailable.</p>
        : !flags.length ? <p className="ws-state">No data quality flags found.</p>
        : <div className="ws-table-wrap" role="region" aria-label="Data quality flags" tabIndex={0}>
          <table className="ws-table">
            <thead><tr>{['Invoice no.', 'Client GSTIN', 'Vendor GSTIN', 'Date', 'Source', 'Flag', 'Validation defect'].map(label => <th scope="col" key={label}>{label}</th>)}</tr></thead>
            <tbody>{flags.map(flag => <tr key={flag.reconciliation_id || flag.invoice_id}>
              <th scope="row"><QualityInvoice flag={flag} canOpen={canOpen} /></th>
              <td className="ws-mono">{safeStr(flag.client_gstin) || 'N/A'}</td><td className="ws-mono">{safeStr(flag.vendor_gstin)}</td>
              <td className="ws-mono">{safeStr(flag.invoice_date)}</td><td>{safeStr(flag.source).replaceAll('_', ' ')}</td>
              <td>{safeStr(flag.flag_type)}</td><td>{safeStr(flag.validation_error)}</td>
            </tr>)}</tbody>
          </table>
        </div>}
    </div>
  </section>;
}

function ExposureDirectory({ clients, onClient }) {
  return <section className="ws-panel" aria-labelledby="overview-directory">
    <header className="ws-panel-heading"><div><h2 id="overview-directory">Client Exposure Directory</h2><p className="ws-text">Select a GSTIN to review its reconciliation scope.</p></div></header>
    <div className="ws-table-wrap" role="region" aria-label="Client exposure directory" tabIndex={0}>
      <table className="ws-table ws-exposure-table">
        <thead><tr>
          <th scope="col">Client GSTIN</th>
          {['Invoices', 'Clean matches', 'Timing diff.', 'Missing in 2B', 'Amt mismatch', 'Duplicates', 'ITC at risk'].map(label =>
            <th key={label} scope="col" className="ws-number">{label}</th>)}
        </tr></thead>
        <tbody>{!clients.length ? <tr><td colSpan={8} className="ws-state">No client data available for this scope.</td></tr> :
          clients.filter(client => client.client_gstin).map(client => {
            const clean = safeInt(client.clean_match_count);
            const total = safeInt(client.total_invoice_count);
            return <tr key={client.client_gstin}>
              <th scope="row"><button type="button" className="ws-table-action ws-mono" onClick={() => onClient(client.client_gstin)}>{client.client_gstin}</button>
                {client.client_name && <small className="ws-table-secondary">{client.client_name}</small>}</th>
              <td className="ws-number">{formatCount(total)}</td>
              <td className="ws-number">{formatCount(clean)}{total > 0 && ' (' + (100 * clean / total).toFixed(0) + '%)'}</td>
              <td className="ws-number">{formatCount(safeInt(client.timing_difference_count))}</td>
              <td className="ws-number">{formatCount(safeInt(client.missing_in_2b_count))}</td>
              <td className="ws-number">{formatCount(safeInt(client.amount_mismatch_count))}</td>
              <td className="ws-number">{formatCount(safeInt(client.duplicate_claim_count))}</td>
              <td className="ws-number">{formatINR(client.total_itc_at_risk)}</td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
  </section>;
}

export default function DashboardOverview({ setCurrentPage, setSelectedInvoice }) {
  const context = useAppData();
  const [requestedSource, setRequestedSource] = useState(null);
  const [selectedClient, setSelectedClient] = useState('');
  const canSelect = context.session.imports_enabled && context.source !== 'demo';
  const useAlternate = canSelect && context.bigqueryAvailable && requestedSource === 'local';
  const apiSource = useAlternate || !context.bigqueryAvailable ? 'local' : undefined;
  const sourceValue = context.source === 'demo' || context.session.demo_mode ? 'Synthetic fixtures'
    : apiSource === 'local' ? 'Imported locally' : 'BigQuery (cloud)';
  const alternate = useScopedData(useAlternate, signal => useAlternate ? api.getClients(signal, 'local') : Promise.resolve({ data: null }));
  const clients = useAlternate ? alternate.data || [] : context.clients || [];
  const clientError = useAlternate ? alternate.error : context.sourceError;
  const clientsLoading = !context.prefetchDone || (useAlternate && alternate.loading);

  const scope = JSON.stringify([selectedClient, apiSource]);
  const critical = useScopedData(scope, signal => api.getReconciliation({
    client_gstin: selectedClient, risk_label: 'CRITICAL', limit: 5, source: apiSource,
  }, signal));
  const quality = useScopedData(scope, signal => api.getDataQuality(selectedClient, signal, apiSource));
  const trend = useScopedData(scope, signal => api.getAnalyticsTrend(selectedClient, signal, apiSource));
  const displayed = selectedClient ? clients.filter(client => client.client_gstin === selectedClient) : clients;
  const flags = (quality.data || []).filter(flag => !selectedClient || flag.client_gstin === selectedClient);
  const distribution = categories.map(([label, key, color]) => ({ label, color, count: displayed.reduce((sum, client) => sum + safeInt(client[key]), 0) }));
  const mismatches = distribution.reduce((sum, category) => sum + category.count, 0);
  const clean = displayed.reduce((sum, client) => sum + safeInt(client.clean_match_count), 0);
  const exposure = displayed.reduce((sum, client) => sum + safeFloat(client.total_itc_at_risk), 0);
  const adjustments = displayed.reduce((sum, client) => sum + safeInt(client.credit_adjustment_count), 0);
  const registerCredits = displayed.reduce((sum, client) => sum + safeFloat(client.pr_adjustment_itc), 0);
  const statementCredits = displayed.reduce((sum, client) => sum + safeFloat(client.b_adjustment_itc), 0);
  const recent = critical.data?.data || [];
  const errors = [...new Set([clientError, critical.error, quality.error].filter(Boolean))];
  const criticalCount = trend.data?.length && trend.data.every(row => row.critical_count != null)
    ? trend.data.reduce((sum, row) => sum + safeInt(row.critical_count), 0) : null;
  const highCount = trend.data?.length && trend.data.every(row => row.high_count != null)
    ? trend.data.reduce((sum, row) => sum + safeInt(row.high_count), 0) : null;

  return <div className="ws-page ws-dashboard">
    <WorkspaceHeader title="GST Reconciliation Console" description="Review input tax credit exposure, filing activity and discrepancies across your client scope.">
      <button type="button" className="df-button df-button-secondary" onClick={() => setCurrentPage('ledger')}>Open ledger</button>
      <button type="button" className="df-button ws-dark" onClick={() => setCurrentPage('mismatch')}>Review mismatches <ArrowRight size={15} aria-hidden="true" /></button>
    </WorkspaceHeader>

    <div className="ws-toolbar ws-dashboard-toolbar">
      <div className="ws-field-group">
        <label htmlFor="dashboard-client" className="ws-label">Client</label>
        <select id="dashboard-client" className="ws-field" value={selectedClient} disabled={clientsLoading}
          onChange={event => setSelectedClient(event.target.value)}>
          <option value="">All Clients ({clients.length})</option>
          {clients.map(client => <option key={client.client_gstin} value={client.client_gstin}>
            {client.client_name ? client.client_name + ' (' + client.client_gstin + ')' : client.client_gstin}
          </option>)}
        </select>
      </div>
      {canSelect ? <label><span className="ws-label">Dashboard source</span>
        <select className="ws-field" value={apiSource || 'bigquery'} onChange={event => {
          setSelectedClient('');
          setRequestedSource(event.target.value);
        }}>
          {context.bigqueryAvailable && <option value="bigquery">BigQuery (cloud)</option>}
          <option value="local">Imported locally</option>
        </select>
      </label> : <div className="ws-context"><span className="ws-label">Data source</span><span className="ws-source-value">{sourceValue}</span></div>}
      {apiSource === 'local' && !context.bigqueryAvailable && <p className="ws-text ws-context">
        {context.session?.mode === 'office' ? 'Private office · Local data only' : 'BigQuery unavailable'}
      </p>}
    </div>

    {errors.length > 0 && <div className="df-notice ws-actions" role="alert" data-tone="error">
      <div><strong>Some data could not be loaded.</strong> {errors.join(' · ')}</div>
      <button type="button" className="df-button df-button-secondary" onClick={() => window.location.reload()}>Retry connection</button>
    </div>}
    {clientsLoading ? <SkeletonCard height={122} /> : clientError ? <p role="alert" className="ws-panel ws-state">Exposure summary unavailable for this source.</p> :
      <section className="ws-overview-score" aria-label="Reconciliation summary">
        <div className="ws-exposure">
          <h2 className="ws-label">Total ITC at risk</h2>
          <p className="ws-exposure-value">{displayed.length ? formatINR(exposure) : '—'}</p>
          <p className="ws-text">Across {formatCount(displayed.length)} active client {displayed.length === 1 ? 'profile' : 'profiles'}</p>
        </div>
        <dl className="ws-overnumbers">
          <div><dt>Clean match rate</dt><dd>{clean + mismatches ? (100 * clean / (clean + mismatches)).toFixed(1) + '%' : '—'}</dd><dd className="ws-text">{formatCount(clean)} clean matches</dd></div>
          <div><dt>Identified mismatches</dt><dd>{formatCount(mismatches)}</dd><dd className="ws-text">Across five categories</dd></div>
          <div><dt>Data quality flags</dt><dd>{quality.loading || quality.error ? '—' : formatCount(flags.length)}</dd><dd className="ws-text">{quality.error ? 'Unavailable' : 'In the selected scope'}</dd></div>
        </dl>
      </section>}
    {adjustments > 0 && <p className="ws-panel ws-panel-body ws-text">
      <strong>Credits and adjustments</strong> · {formatCount(adjustments)} entries excluded from risk totals.
      {' '}Purchase Register <span className="ws-mono">{formatINR(registerCredits)}</span> · GSTR-2B <span className="ws-mono">{formatINR(statementCredits)}</span>
    </p>}

    <div className="ws-overview-grid">
      <TrendPanel trend={trend} />
      <div className="ws-page">
        <section className="ws-panel" aria-labelledby="overview-critical">
          <header className="ws-panel-heading"><div><h2 id="overview-critical">Critical discrepancies</h2><p className="ws-text">Highest-priority invoices in this scope</p></div></header>
          {critical.loading ? <p role="status" className="ws-state">Loading critical mismatches…</p> :
            critical.error ? <p role="alert" className="ws-state">Critical mismatches unavailable.</p> :
            !recent.length ? <p className="ws-state">No critical mismatches found.</p> :
            <ul className="ws-inline-list">{recent.slice(0, 4).map(item => <li key={item.reconciliation_id}>
              <button type="button" className="ws-invoice-item" onClick={() => {
                setSelectedInvoice({ reconciliation_id: item.reconciliation_id });
                setCurrentPage('invoice');
              }}>
                <span><strong className="ws-mono">{safeStr(item.invoice_number)}</strong><small>{safeStr(item.vendor_name) || 'Supplier unavailable'} · {safeStr(item.pr_invoice_date) || safeStr(item.invoice_date, 'Date unavailable')}</small></span>
                <span className="ws-number ws-critical-text">{formatINR(item.itc_at_risk)}</span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </li>)}</ul>}
          <div className="ws-panel-footer"><button type="button" className="ws-link" onClick={() => setCurrentPage('mismatch')}>View mismatch queue <ArrowRight size={14} aria-hidden="true" /></button></div>
        </section>
        <section className="ws-panel" aria-labelledby="overview-distribution">
          <header className="ws-panel-heading"><div><h2 id="overview-distribution">Mismatch distribution</h2><p className="ws-text">{criticalCount != null && highCount != null
            ? formatCount(criticalCount) + ' critical · ' + formatCount(highCount) + ' high across the trend scope'
            : 'Reconciliation categories in this scope'}</p></div></header>
          <div className="ws-panel-body ws-share-list">
            {clientsLoading || clientError ? <p className="ws-text">Distribution unavailable.</p> :
              distribution.map(item => <div key={item.label} className="ws-share-row">
                <span>{item.label}</span><span className="ws-track" aria-hidden="true"><span style={{ width: (mismatches ? 100 * item.count / mismatches : 0) + '%', '--swatch': item.color }} /></span>
                <span className="ws-number">{formatCount(item.count)}</span>
              </div>)}
          </div>
        </section>
      </div>
    </div>
    <QualityPanel quality={quality} flags={flags} canOpen={context.session.imports_enabled} local={apiSource === 'local'} />
    <ExposureDirectory clients={displayed} onClient={client => {
      setSelectedClient(client);
      document.getElementById('dashboard-client')?.focus();
    }} />
  </div>;
}
