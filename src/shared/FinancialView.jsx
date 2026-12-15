import { safeStr } from './api';

const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const integers = new Intl.NumberFormat('en-IN');
const month = new Intl.DateTimeFormat('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });

export function formatINR(value) {
  if (value == null || value === '' || !Number.isFinite(Number(value))) return '—';
  return currency.format(Number(value));
}

export function formatCount(value) {
  return integers.format(value);
}

export function isFilingMonth(value) {
  return /^\d{4}-(?:0[1-9]|1[0-2])$/.test(safeStr(value));
}

export function filingMonth(value) {
  return isFilingMonth(value) ? month.format(new Date(safeStr(value) + '-01T00:00:00Z')) : safeStr(value);
}

const reconciliationLabels = {
  CLEAN_MATCH: 'Clean match',
  MISSING_IN_2B: 'Missing in GSTR-2B',
  MISSING_IN_REGISTER: 'Missing in register',
  AMOUNT_MISMATCH: 'Amount mismatch',
  TIMING_DIFFERENCE: 'Timing difference',
  DUPLICATE_CLAIM: 'Duplicate claim',
};

export function reconciliationLabel(value) {
  return reconciliationLabels[value] || safeStr(value).replaceAll('_', ' ').toLowerCase();
}

const riskLabels = { CRITICAL: 'Critical', HIGH: 'High', MEDIUM: 'Medium', LOW: 'Low', NONE: 'None' };
const riskTones = { CRITICAL: 'critical', HIGH: 'warning', MEDIUM: 'info', LOW: 'neutral', NONE: 'neutral' };

export function RiskLabel({ risk }) {
  return <span className="ws-status" data-tone={riskTones[risk] || 'neutral'}>{riskLabels[risk] || risk || 'Unrated'}</span>;
}

export function WorkspaceHeader({ title, description, children }) {
  return <header className="ws-heading">
    <div><h1>{title}</h1>{description && <p>{description}</p>}</div>
    {children && <div className="ws-heading-actions">{children}</div>}
  </header>;
}
