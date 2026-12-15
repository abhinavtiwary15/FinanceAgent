import { ArrowRight } from 'lucide-react';
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { benchmarkSeries } from '../reports/benchmark.mjs';
import { api, safeStr, safeFloat } from '../../shared/api';
import { useScopedData } from '../../shared/useScopedData';
import { useAppData } from '../../shared/AppDataContext';
import { SkeletonCard } from '../../shared/Skeleton';
import { formatCount, formatINR, RiskLabel, WorkspaceHeader } from '../../shared/FinancialView';

const compact = new Intl.NumberFormat('en-IN', { notation: 'compact', maximumFractionDigits: 1 });
const tick = { fill: 'var(--ws-muted)', fontSize: 10 };
const severity = [
  ['CRITICAL', 'Critical', 'var(--ws-critical)'],
  ['HIGH', 'High', 'var(--df-chart-high)'],
  ['MEDIUM', 'Medium', 'var(--color-series)'],
  ['LOW', 'Low', 'var(--df-chart-low)'],
  ['NONE', 'None', 'var(--df-chart-clear)'],
];

function ExposureTooltip({ active, payload }) {
  if (!active || !payload?.length) return null;
  const row = payload[0].payload;
  return <div className="ws-chart-tip"><strong>{row.gstin}</strong>ITC at risk · {formatINR(row.exposure)}</div>;
}

export default function RiskAnalysis({ setCurrentPage, setSelectedInvoice }) {
  const context = useAppData();
  const preferredSource = context.bigqueryAvailable ? undefined : 'local';
  const recon = useScopedData(preferredSource || 'default', signal => api.getReconciliation({ limit: 100, source: preferredSource }, signal));
  const records = recon.data?.data || [];
  const rankedClients = [...(context.clients || [])].sort((a, b) => safeFloat(b.total_itc_at_risk) - safeFloat(a.total_itc_at_risk));
  const exposureRecords = records.filter(item => safeFloat(item.itc_at_risk) > 0).sort((a, b) => safeFloat(b.itc_at_risk) - safeFloat(a.itc_at_risk));
  const benchmark = benchmarkSeries(context.benchmark || []).at(-1);
  const topClients = rankedClients.filter(client => safeFloat(client.total_itc_at_risk) > 0).slice(0, 5).map(client => ({
    gstin: safeStr(client.client_gstin), exposure: safeFloat(client.total_itc_at_risk),
  }));
  const distribution = severity.map(([risk, label, color]) => ({ label, color, count: records.filter(row => row.risk_label === risk).length }));
  const unclassified = records.length - distribution.reduce((sum, item) => sum + item.count, 0);
  if (unclassified) distribution.push({ label: 'Unrated', color: 'var(--df-chart-unrated)', count: unclassified });

  return <div className="ws-page ws-risk">
    <WorkspaceHeader title="Risk & ITC Analysis Console" description="Compare client exposure, review risk severity and drill into high-exposure invoices.">
      <button type="button" className="df-button df-button-secondary" onClick={() => setCurrentPage('reports')}>Open reports</button>
      <button type="button" className="df-button ws-dark" onClick={() => setCurrentPage('mismatch')}>Review risk exceptions <ArrowRight size={15} aria-hidden="true" /></button>
    </WorkspaceHeader>
    <dl className="ws-mini-strip" aria-label="Risk summary">
      <div><dt>Total client ITC at risk</dt><dd>{context.prefetchDone && !context.sourceError && rankedClients.length
        ? formatINR(rankedClients.reduce((sum, client) => sum + safeFloat(client.total_itc_at_risk), 0)) : '—'}</dd></div>
      <div><dt>Clients with exposure</dt><dd>{context.prefetchDone && !context.sourceError ? formatCount(rankedClients.filter(client => safeFloat(client.total_itc_at_risk) > 0).length) : '—'}</dd></div>
      <div><dt>Source</dt><dd className="ws-source-summary">{context.source === 'demo' ? 'Synthetic fixtures' : preferredSource === 'local' ? 'Imported locally' : 'BigQuery (cloud)'}</dd></div>
    </dl>
    <div className="ws-overview-grid">
      <section className="ws-panel">
        <header className="ws-panel-heading"><div><h2>Client exposure concentration</h2><p className="ws-text">Top five clients by ITC at risk</p></div></header>
        {!context.prefetchDone ? <div className="ws-panel-body"><SkeletonCard height={210} /></div> :
          context.sourceError ? <p className="ws-state" role="alert">Client risk data unavailable.</p> :
          !topClients.length ? <p className="ws-state">No positive client exposure to chart.</p> :
          <div className="ws-panel-body ws-risk-chart">
            <div className="ws-chart">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topClients} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }} barCategoryGap="37%">
                  <CartesianGrid horizontal={false} stroke="var(--ws-rule)" />
                  <XAxis type="number" domain={[0, 'auto']} tickFormatter={value => '₹' + compact.format(value)} tick={tick} tickLine={false} axisLine={false} />
                  <YAxis type="category" dataKey="gstin" tick={tick} width={108} tickLine={false} axisLine={false} />
                  <Tooltip content={<ExposureTooltip />} cursor={{ fill: 'var(--df-chart-cursor)' }} />
                  <Bar dataKey="exposure" fill="var(--color-series)" isAnimationActive={false} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          </div>}
      </section>
      <section className="ws-panel">
        <header className="ws-panel-heading"><div><h2>Risk severity</h2><p className="ws-text">Distribution within the {formatCount(records.length)} loaded ledger records</p></div></header>
        {recon.loading ? <p className="ws-state" role="status">Loading risk labels…</p> :
          recon.error ? <p className="ws-state" role="alert">Risk severity unavailable.</p> :
          !records.length ? <p className="ws-state">No records to classify.</p> : <>
            <div className="ws-panel-body">
              <div className="ws-chart ws-severity-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={distribution} barCategoryGap="35%" margin={{ top: 7, right: 5, left: 0, bottom: 0 }}>
                    <CartesianGrid vertical={false} stroke="var(--ws-rule)" />
                    <XAxis dataKey="label" tick={tick} tickLine={false} axisLine={false} />
                    <YAxis allowDecimals={false} width={25} tick={tick} tickLine={false} axisLine={false} />
                    <Tooltip formatter={value => [formatCount(value), 'Invoices']} contentStyle={{ background: 'var(--df-chart-tip)', border: 0, color: 'var(--df-chart-tip-ink)', fontSize: 12 }} labelStyle={{ color: 'var(--df-chart-tip-ink)' }} itemStyle={{ color: 'var(--df-chart-tip-ink)' }} />
                    <Bar dataKey="count" isAnimationActive={false}>{distribution.map(item => <Cell key={item.label} fill={item.color} />)}</Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="ws-chart-key">{distribution.map(item => <span key={item.label}><i aria-hidden="true" style={{ '--swatch': item.color }} />{item.label} {formatCount(item.count)}</span>)}</div>
            </div>
          </>}
      </section>
    </div>
    <div className="ws-overview-grid">
      <section className="ws-panel">
        <header className="ws-panel-heading"><div><h2>Ranked Client ITC Exposure</h2><p className="ws-text">Total authorized client exposure</p></div></header>
        {context.sourceError ? <p className="ws-state" role="alert">Client risk data unavailable.</p> :
          !context.prefetchDone ? <p className="ws-state" role="status">Loading client risk data…</p> :
          !rankedClients.length ? <p className="ws-state">No client risk data available.</p> :
          <div className="ws-table-wrap" tabIndex={0} role="region" aria-label="Ranked client ITC exposure">
            <table className="ws-table">
              <thead><tr><th scope="col">Rank</th><th scope="col">Client GSTIN</th><th scope="col" className="ws-number">ITC at risk</th></tr></thead>
              <tbody>{rankedClients.map((client, index) => <tr key={client.client_gstin}>
                <td className="ws-mono">{formatCount(index + 1)}</td><th scope="row" className="ws-table-id">{safeStr(client.client_gstin)}</th>
                <td className="ws-number">{formatINR(client.total_itc_at_risk)}</td>
              </tr>)}</tbody>
            </table>
          </div>}
      </section>
      <div className="ws-page">
        <section className="ws-panel">
          <header className="ws-panel-heading"><div><h2>Top invoice exposures</h2>
            <p className="ws-text">{!recon.error && !recon.loading && formatCount(exposureRecords.length) + ' with exposure in ' + formatCount(records.length) + ' loaded records'}</p></div></header>
          {recon.error ? <p className="ws-state" role="alert">Invoice exposures unavailable.</p> :
            recon.loading ? <p className="ws-state" role="status">Loading invoice exposure…</p> :
            !exposureRecords.length ? <p className="ws-state">No high-exposure invoices found.</p> :
            <ul className="ws-inline-list">{exposureRecords.slice(0, 7).map(item => <li key={item.reconciliation_id}>
              <button type="button" className="ws-invoice-item" data-invoice-drilldown onClick={() => {
                setSelectedInvoice({ reconciliation_id: item.reconciliation_id });
                setCurrentPage('invoice');
              }}>
                <span><strong className="ws-mono">{safeStr(item.invoice_number)}</strong><small>{safeStr(item.vendor_name) || 'Supplier unavailable'}</small></span>
                <span className="ws-risk-value"><span className="ws-number">{formatINR(item.itc_at_risk)}</span><RiskLabel risk={item.risk_label} /></span>
                <ArrowRight size={15} aria-hidden="true" />
              </button>
            </li>)}</ul>}
          <div className="ws-panel-footer"><button type="button" className="ws-link" onClick={() => setCurrentPage('ledger')}>Open reconciliation ledger <ArrowRight size={14} aria-hidden="true" /></button></div>
        </section>
        <section className="ws-panel">
          <header className="ws-panel-heading"><div><h2>Risk scoring rules</h2><p className="ws-text">How reconciliation labels are assigned</p></div></header>
          <dl className="ws-panel-body ws-risk-rules">
            <div><dt>Critical Risk</dt><dd>Missing in GSTR-2B with claimed ITC above ₹50,000.</dd></div>
            <div><dt>High Risk</dt><dd>Other invoices missing in GSTR-2B, or amount mismatches with gross claimed ITC above ₹25,000.</dd></div>
            <div><dt>Medium / Low Risk</dt><dd>Medium covers duplicate claims and remaining amount mismatches. Low covers timing differences and invoices missing in the register.</dd></div>
          </dl>
        </section>
        <section className="ws-panel">
          <header className="ws-panel-heading"><div><h2>Benchmark results</h2><p className="ws-text">Historical pandas and cuDF results. Benchmark provenance is unverified.</p></div></header>
          {benchmark ? <div className="ws-panel-body">
            <dl className="ws-facts">
              <div><dt>cuDF GPU · {benchmark.scale}</dt><dd className="ws-mono">{benchmark.cudf.toFixed(2)} s</dd></div>
              <div><dt>Pandas CPU</dt><dd className="ws-mono">{benchmark.pandas.toFixed(2)} s</dd></div>
              <div><dt>Ratio of historical, unverified benchmark timings</dt><dd className="ws-mono">{(benchmark.pandas / benchmark.cudf).toFixed(2)}×</dd></div>
            </dl>
            {benchmark.unverified && <p className="ws-text">Unverified provenance · benchmark_results.csv</p>}
          </div> : <p className="ws-state">Benchmark unavailable.</p>}
        </section>
      </div>
    </div>
  </div>;
}
