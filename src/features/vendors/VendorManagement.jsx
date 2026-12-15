import { useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { api, safeStr, safeFloat } from '../../shared/api';
import { useScopedData } from '../../shared/useScopedData';
import { useAppData } from '../../shared/AppDataContext';
import { SkeletonTable } from '../../shared/Skeleton';
import { formatCount, formatINR, WorkspaceHeader } from '../../shared/FinancialView';
import { pageHash } from '../../shared/routes.mjs';

const tiers = {
  EXCELLENT: { label: 'Excellent', tone: 'success' },
  ATTENTION: { label: 'Needs attention', tone: 'warning' },
  INTERVENTION: { label: 'Intervention required', tone: 'critical' },
};

function getTier(matchRate) {
  if (matchRate >= 95) return 'EXCELLENT';
  if (matchRate >= 80) return 'ATTENTION';
  return 'INTERVENTION';
}

export default function VendorManagement() {
  const { bigqueryAvailable, source } = useAppData();
  const preferredSource = bigqueryAvailable ? undefined : 'local';
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const result = useScopedData(preferredSource || 'default', signal => api.getVendorSummary('', signal, preferredSource));
  const records = (result.data || []).map(vendor => ({ ...vendor, tier: getTier(safeFloat(vendor.match_rate)) }));
  const visible = records.filter(vendor =>
    (!status || vendor.tier === status) &&
    [vendor.vendor_name, vendor.vendor_gstin].some(value => safeStr(value).toLowerCase().includes(search.trim().toLowerCase())));
  const sourceLabel = source === 'demo' ? 'Synthetic fixtures' : preferredSource === 'local' ? 'Imported locally' : 'BigQuery (cloud)';

  return <div className="ws-page ws-vendors">
    <WorkspaceHeader title="Vendor Compliance Registry" description="Review supplier reconciliation, match rates and aggregate input tax credit exposure." />
    {!result.loading && !result.error && <dl className="ws-mini-strip" aria-label="Supplier summary">
      <div><dt>Suppliers in source</dt><dd>{formatCount(records.length)}</dd></div>
      <div><dt>Intervention required</dt><dd>{formatCount(records.filter(vendor => vendor.tier === 'INTERVENTION').length)}</dd></div>
      <div><dt>Aggregate ITC at risk</dt><dd>{formatINR(records.reduce((sum, vendor) => sum + safeFloat(vendor.total_itc_at_risk), 0))}</dd></div>
    </dl>}
    <div className="ws-toolbar">
      <label className="ws-search"><span className="ws-label">Search supplier</span>
        <input className="ws-field" type="search" placeholder="Search by name or GSTIN..." value={search} onChange={event => setSearch(event.target.value)} />
      </label>
      <label><span className="ws-label">Compliance filter</span>
        <select className="ws-field" value={status} onChange={event => setStatus(event.target.value)}>
          <option value="">All tiers</option>
          <option value="EXCELLENT">Excellent (95% and above)</option>
          <option value="ATTENTION">Needs attention (80% to below 95%)</option>
          <option value="INTERVENTION">Intervention required (below 80%)</option>
        </select>
      </label>
      <div className="ws-context"><span className="ws-label">Data source</span><span className="ws-source-value">{sourceLabel}</span></div>
    </div>
    <section className="ws-panel">
      <header className="ws-panel-heading">
        <div><h2>Supplier exposures</h2><p className="ws-text">Open a supplier’s invoices in the ledger.</p></div>
        <span className="ws-text ws-mono">{result.loading ? 'Loading suppliers…' : result.error ? 'Unavailable' : formatCount(visible.length) + ' suppliers shown'}</span>
      </header>
      {result.error ? <p role="alert" className="ws-state">Could not load vendor data: {result.error}</p>
        : result.loading ? <SkeletonTable rows={7} cols={8} />
        : <div className="ws-table-wrap" tabIndex={0} role="region" aria-label="Supplier exposures table">
          <table className="ws-table ws-vendor-table">
            <thead><tr>
              <th scope="col">Supplier name</th><th scope="col">GSTIN</th>
              {['Invoices', 'Clean matches', 'Missing in 2B', 'ITC at risk', 'Match rate'].map(label => <th key={label} scope="col" className="ws-number">{label}</th>)}
              <th scope="col">Compliance rating</th>
            </tr></thead>
            <tbody>{!visible.length ? <tr><td colSpan={8} className="ws-state">No suppliers found matching the criteria.</td></tr> : visible.map(vendor => (
              <tr key={vendor.vendor_gstin}>
                <th scope="row">{/^[0-9A-Z]{15}$/.test(vendor.vendor_gstin || '') ? <a href={pageHash('ledger', vendor.vendor_gstin)} className="ws-link">
                  {safeStr(vendor.vendor_name) || 'Supplier name unavailable'} <ArrowRight size={13} aria-hidden="true" />
                </a> : safeStr(vendor.vendor_name) || 'Supplier name unavailable'}</th>
                <td className="ws-table-id">{safeStr(vendor.vendor_gstin)}</td>
                <td className="ws-number">{formatCount(Number(vendor.total_invoices || 0))}</td>
                <td className="ws-number">{formatCount(Number(vendor.clean_matches || 0))}</td>
                <td className="ws-number">{formatCount(Number(vendor.missing_in_2b || 0))}</td>
                <td className={'ws-number ' + (safeFloat(vendor.total_itc_at_risk) > 0 ? 'ws-risk-money' : '')}>{formatINR(vendor.total_itc_at_risk)}</td>
                <td className="ws-number">{safeFloat(vendor.match_rate).toFixed(1)}%</td>
                <td><span className="ws-status" data-tone={tiers[vendor.tier].tone}>{tiers[vendor.tier].label}</span></td>
              </tr>
            ))}</tbody>
          </table>
        </div>}
    </section>
  </div>;
}
