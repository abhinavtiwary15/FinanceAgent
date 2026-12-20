import { renderPdf } from '../reports/reports.mjs';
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
          `  Step ${entry.step} | ${readable(entry.tool)} | ${entry.source || ''}${entry.fallback_reason ? ` (${readable(entry.fallback_reason)})` : ''} | ${display(entry.summary)}`) : [];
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

  const title = qualification ? 'Qualified close working paper' : 'Signed close working paper';
  const footer = `${brand.name} | ${display(assignment.client_gstin)} | ${display(assignment.filing_period)} | Version ${record.version}`;
  const sections = closePackSections(record.payload);
  const left = 40;
  const pageWidth = 515;
  const doc = new PDFDocument({ size: 'A4', margin: left, autoFirstPage: false, font,
    bufferPages: true, info: { Title: title } });
  doc.addPage();

  function write(text, x, options) {
    const devanagari = /\p{Script=Devanagari}/u.test(text);
    if (devanagari) doc.markContent('Span', { actual: text });
    if (x !== undefined) doc.text(text, x, doc.y, options);
    else doc.text(text, options);
    if (devanagari) doc.endMarkedContent();
  }

  function rule(y, color = '#D5CFC2', width = 0.75) {
    doc.save().lineWidth(width).strokeColor(color).moveTo(left, y).lineTo(left + pageWidth, y).stroke().restore();
  }

  doc.fillColor('#1B1811').fontSize(18).text(brand.name, left);
  doc.fontSize(14).text(title, left);
  doc.moveDown(0.35);
  rule(doc.y, '#1B1811', 1);
  doc.moveDown(0.5);

  const bottomLimit = 785;
  const coverWidth = pageWidth - 20;
  doc.fontSize(8.5);
  const maxCoverTextHeight = 600;
  const coverLines = [];
  for (const raw of cover) {
    for (const part of String(raw).split(/\r?\n/)) {
      const line = part === '' ? ' ' : part;
      if (doc.heightOfString(line, { width: coverWidth }) <= maxCoverTextHeight) {
        coverLines.push(line);
        continue;
      }
      // Split an oversized single line so every chunk fits within one page.
      let remaining = line;
      while (remaining.length > 0) {
        let low = 1;
        let high = remaining.length;
        let best = 1;
        while (low <= high) {
          const mid = Math.floor((low + high) / 2);
          if (doc.heightOfString(remaining.slice(0, mid), { width: coverWidth }) <= maxCoverTextHeight) {
            best = mid;
            low = mid + 1;
          } else {
            high = mid - 1;
          }
        }
        let splitAt = best;
        if (best < remaining.length) {
          const spaceAt = remaining.lastIndexOf(' ', best);
          if (spaceAt > 0) splitAt = spaceAt;
        }
        coverLines.push(remaining.slice(0, splitAt).trimEnd() || remaining.slice(0, splitAt));
        remaining = remaining.slice(splitAt).trimStart();
      }
    }
  }

  let coverIdx = 0;
  while (coverIdx < coverLines.length) {
    if (coverIdx > 0) {
      doc.addPage();
      doc.fillColor('#514F47').fontSize(11).text(title + ' (continued)', left);
      rule(doc.y + 2, '#D5CFC2', 0.5);
      doc.moveDown(0.5);
    }
    const coverTop = doc.y;
    const avail = Math.max(40, bottomLimit - coverTop - 14);
    doc.fontSize(8.5);
    let usedHeight = 0;
    const batch = [];
    while (coverIdx < coverLines.length) {
      const line = coverLines[coverIdx];
      const h = doc.heightOfString(line, { width: coverWidth });
      if (batch.length > 0 && usedHeight + h > avail) break;
      batch.push(line);
      usedHeight += h;
      coverIdx++;
    }
    const coverHeight = usedHeight + 14;
    doc.save().fillColor('#F7F5F0').strokeColor('#D5CFC2').lineWidth(0.75)
      .rect(left, coverTop, pageWidth, coverHeight).fillAndStroke().restore();
    doc.save().fillColor('#1B1811').rect(left, coverTop, 3, coverHeight).fill().restore();
    doc.y = coverTop + 7;
    doc.fillColor('#3F3C34').fontSize(8.5);
    batch.forEach(line => write(line, left + 12, { width: coverWidth }));
    doc.y = coverTop + coverHeight + 14;
  }

  for (const [heading, records] of sections) {
    if (doc.y > 700) doc.addPage();
    doc.fillColor('#1B1811').fontSize(13).text(heading, left);
    rule(doc.y + 2, '#C8C2B4', 0.75);
    doc.moveDown(0.55);
    if (!records.length) {
      doc.fillColor('#514F47').fontSize(8.5).text('No items in this section.', left + 12, doc.y, { width: pageWidth - 12 });
      doc.moveDown(0.5);
    }
    for (const lines of records) {
      lines.forEach((line, index) => {
        const isHeadline = index === 0;
        const isStep = !isHeadline && line.startsWith('  Step ');
        const x = isHeadline ? left : isStep ? left + 22 : left + 12;
        const width = pageWidth - (x - left);
        const fontSize = isHeadline ? 9.5 : 8.5;
        const color = isHeadline ? '#1B1811' : isStep ? '#514F47' : '#3F3C34';
        doc.fontSize(fontSize);
        if (doc.y + doc.heightOfString(line, { width }) > 785) {
          doc.addPage();
          doc.fillColor('#514F47').fontSize(11).text(heading + ' (continued)', left);
          rule(doc.y + 2, '#D5CFC2', 0.5);
          doc.moveDown(0.5);
          doc.fontSize(fontSize);
        }
        doc.fillColor(color);
        write(line, x, { width });
      });
      doc.moveDown(0.45);
    }
    doc.moveDown(0.6);
  }

  const { start, count } = doc.bufferedPageRange();
  for (let index = start; index < start + count; index++) {
    doc.switchToPage(index);
    rule(doc.page.height - 40, '#D5CFC2', 0.5);
    doc.fontSize(8).fillColor('#514F47').text(`${footer} | Page ${index + 1} of ${count}`,
      left, doc.page.height - 30, { lineBreak: false });
  }
  return doc;
}

export async function renderSignedClosePack(record, signal) {
  await verifySignedClosePack(record);
  signal?.throwIfAborted();
  return renderPdf(createClosePackPdf, record, signal);
}
