import { createSectionPdf, renderPdf } from '../reports/reports.mjs';
import { brand } from '../../shared/brand.mjs';
import { formatPaise, taxHeads } from './gstr3b-check.mjs';

const display = value => value == null || value === '' ? 'Unavailable' : String(value);
const readable = value => display(value).replaceAll('_', ' ').toLowerCase();
const rupees = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const currency = value => Number.isFinite(value) ? rupees.format(value) : 'Unavailable';
const utc = value => value != null && Number.isFinite(new Date(value).getTime()) ? new Date(value).toISOString() : 'Unavailable';
const fields = (label, value) => `${label}: ${display(value)}`;

export async function verifySignedClosePack(record) {
  const pack = record?.payload;
  if (!pack?.assignment || !pack.summary || !Number.isSafeInteger(record.version) ||
      record.version < 1 || !record.signer || !Number.isFinite(Date.parse(record.signed_at)) ||
      ![pack.inputs, pack.rows, pack.cases, pack.unresolved].every(Array.isArray) ||
      pack.row_count !== pack.rows.length) {
    throw new Error('The saved close pack is incomplete.');
  }
  if (!globalThis.crypto?.subtle) throw new Error('Open the app over HTTPS or on localhost to verify the saved close pack.');
  const bytes = new TextEncoder().encode(JSON.stringify(pack));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  if (hex !== record.digest) throw new Error('The close pack does not match its saved digest.');
}

export function closePackSections(pack) {
  const gstr3b = pack.gstr3b;
  return [
    ['Source imports', pack.inputs.map(input => [
      fields(input.kind === 'pr' ? 'Purchase register' : 'GSTR-2B statement', input.id),
      fields('Committed UTC', utc(input.committed_at)),
      fields('Original SHA-256', input.report?.source_document?.sha256),
    ])],
    ...(gstr3b ? [['GSTR-3B Table 4(A)(5) cross-check', [[
      `Reviewer-entered ${gstr3b.return_status} return | ${gstr3b.source_reference}`,
      `Recorded by ${gstr3b.recorded_by} | ${utc(gstr3b.recorded_at)}`,
      ...gstr3b.entries.map(entry => `${taxHeads[entry.head]} | Portal ${formatPaise(entry.portal_paise)} | ` +
        `Return ${formatPaise(entry.return_paise)} | Difference ${formatPaise(entry.difference_paise)}`),
      ...(gstr3b.note ? [fields('Reason', gstr3b.note)] : []),
    ]]]] : []),
    ['Unresolved work', pack.unresolved.map(item => [
      `${display(item.invoice_number)} | ${readable(item.reason)} | Owner ${display(item.owner_user_id)}`,
      fields('Reconciliation ID', item.reconciliation_id),
    ])],
    ['Case decisions and correspondence', pack.cases.map(work => [
      `${display(work.evidence?.at(-1)?.record.invoice_number)} | Owner ${display(work.owner_user_id)}`,
      fields('Case ID', work.id),
      ...(work.evidence ?? []).flatMap(entry => [
        `Evidence ${entry.version} | ${readable(entry.record.flag_type || entry.record.mismatch_type)}`,
        ...(entry.record.case_resolution === 'duplicate_removed' ?
          [fields('Duplicate removed. Remaining reconciliation', entry.record.canonical_reconciliation_id)] : []),
        fields('PR row', entry.record.invoice_id),
        fields('2B row', entry.record.gstr2b_id),
      ]),
      ...(work.signoffs ?? []).map(signoff =>
        `Evidence ${signoff.evidence_version} approved by ${display(signoff.actor_user_id)} | ${utc(signoff.signed_at)}`),
      ...(work.handoffs ?? []).map(handoff =>
        `Handoff to ${display(handoff.next_owner)} by ${display(handoff.actor_user_id)} | ${utc(handoff.changed_at)} | ${display(handoff.note)}`),
      ...(work.outreach ? [fields('Approved recipient', work.outreach.recipient), fields('Subject', work.outreach.subject)] : []),
      ...(work.messages ?? []).flatMap(message => [
        `${message.kind === 'first' ? 'First email' : 'Reminder'} | ${readable(message.state)} | Scheduled ${utc(message.due_at)}`,
        display(message.body),
      ]),
      ...(work.events ?? []).flatMap(event => {
        const { message_kind, state, action, reason, steps, reference } = event.details ?? {};
        const headline = [`Event ${event.event_number}`, utc(event.recorded_at),
          message_kind === 'first' ? 'first email' : readable(message_kind || event.kind),
          ...[state, action, reason].filter(Boolean).map(readable)].join(' | ');
        const stepLines = Array.isArray(steps) ? steps.map(entry =>
          `  Step ${entry.step} | ${readable(entry.tool)} | ${entry.source || ''} | ${display(entry.summary)}`) : [];
        return [headline, ...(reference ? [fields('Firm mailbox reference', reference)] : []), ...stepLines];
      }),
    ])],
    ['Reconciliation rows', pack.rows.map(row => [
      `${display(row.invoice_number)} | ${display(row.vendor_gstin)} | ${readable(row.flag_type || row.mismatch_type || (row.is_credit_adjustment ? 'credit or adjustment' : null))}`,
      `PR ITC ${currency(row.pr_total_itc_claimed)} | 2B ITC ${row.adjustment_itc_paise != null
        ? formatPaise(row.adjustment_itc_paise)
        : currency(row.document_section === 'B2BA' && !row.flag_type && typeof row.b_itc_available === 'string'
          ? Number(row.b_itc_available) : row.b_itc_available)} | ` +
        (row.flag_type || row.is_credit_adjustment ? 'Excluded from exposure' : `ITC at risk ${currency(row.itc_at_risk)}`),
      fields('PR row', row.invoice_id),
      fields('2B row', row.gstr2b_id),
      ...(row.original_gstr2b_id ? [fields('Superseded 2B row', row.original_gstr2b_id)] : []),
      ...(row.document_section && row.validation_error ? [fields('Quarantine reason', row.validation_error)] : []),
      fields('Reconciliation ID', row.reconciliation_id),
    ])],
  ];
}

export function createClosePackPdf(PDFDocument, font, record) {
  const { assignment, summary, row_count, reconciled_at } = record.payload;
  const cover = [
    `Client GSTIN ${display(assignment.client_gstin)} | Filing period ${display(assignment.filing_period)} | Version ${record.version}`,
    `${brand.name} approval by ${record.signer} | Signed UTC ${utc(record.signed_at)}`,
    fields('Payload SHA-256', record.digest),
    fields('Reconciled UTC', utc(reconciled_at)),
    `Rows ${row_count} | Clean matches ${display(summary.clean_matches)} | Mismatches ${display(summary.mismatches)} | Data quality flags ${display(summary.data_quality)}`,
    `Credits and adjustments ${display(summary.adjustments)} | ITC at risk ${currency(Number.isSafeInteger(summary.itc_at_risk_cents) ? summary.itc_at_risk_cents / 100 : null)}`,
  ];
  const qualification = record.payload.coverage_qualification;
  if (qualification) cover.push(fields('Coverage qualification', qualification.description));
  if (record.carry_period) cover.push(fields('Carry-forward period', record.carry_period));
  if (record.disposition) cover.push(fields('CA disposition', record.disposition));
  return createSectionPdf(PDFDocument, font, { title: qualification ? 'Qualified close working paper' : 'Signed close working paper', cover, flowRecords: true,
    footer: `${brand.name} | ${display(assignment.client_gstin)} | ${display(assignment.filing_period)} | Version ${record.version}`,
    sections: closePackSections(record.payload), emptyText: 'No items in this section.' });
}

export async function renderSignedClosePack(record, signal) {
  await verifySignedClosePack(record);
  signal?.throwIfAborted();
  return renderPdf(createClosePackPdf, record, signal);
}
