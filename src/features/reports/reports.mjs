import { brand } from '../../shared/brand.mjs';

const reportTitles = {
  summary: 'Summary risk report',
  detailed: 'Detailed mismatch audit log',
  compliance: 'Vendor compliance assessment',
  quality: 'Data quality defect list',
};

const display = value => value == null || value === '' ? 'Unavailable' : String(value);
const inr = value => value == null || !Number.isFinite(Number(value)) ? 'Unavailable' :
  Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' });

export function reportSections(type, data) {
  switch (type) {
    case 'summary':
      return [
        ['Client ITC exposure', data.clients.map(row => [
          display(row.client_gstin), `Invoices ${display(row.total_invoices)} | Critical or high ${display(row.risk_count)} | ITC at risk ${inr(row.total_itc_at_risk)}`,
        ])],
        ['Filing periods', data.trend.map(row => [
          display(row.filing_period), `Mismatches ${display(row.mismatch_count)} | ITC at risk ${inr(row.total_itc_at_risk)}`,
        ])],
        ['Mismatch distribution', data.distribution.map(row => [row.name, String(row.value)])],
      ];
    case 'detailed':
      return [['Mismatch records', data.rows.map(row => [
        `${display(row.invoice_number)} | ${display(row.vendor_name || row.vendor_gstin)}`,
        `${display(row.client_gstin)} | ${display(row.vendor_gstin)} | ${display(row.mismatch_type)} | ${display(row.risk_label)}`,
        `PR ITC ${inr(row.pr_total_itc_claimed)} | 2B ITC ${inr(row.b_itc_available)} | ITC at risk ${inr(row.itc_at_risk)}`,
        display(row.reconciliation_id),
      ])]];
    case 'compliance':
      return [['Vendor filing compliance', data.rows.map(row => [
        `${display(row.vendor_name)} | ${display(row.vendor_gstin)}`,
        `Invoices ${display(row.total_invoices)} | Clean ${display(row.clean_matches)} | Missing in 2B ${display(row.missing_in_2b)}`,
        `Match rate ${row.match_rate == null ? 'Unavailable' : row.match_rate + '%'} | ITC at risk ${inr(row.total_itc_at_risk)}`,
      ])]];
    case 'quality':
      return [['Data quality flags', data.rows.map(row => [
        `${display(row.invoice_number)} | ${display(row.client_gstin)} | ${display(row.vendor_gstin)}`,
        `${display(row.flag_type)} | ${display(row.source)} | ${display(row.validation_error)}`,
      ])]];
    default:
      throw new Error('Unknown report type.');
  }
}

export function createSectionPdf(PDFDocument, font, { title, cover, sections, footer, flowRecords = false,
  emptyText = 'No records in this scope.' }) {
  const doc = new PDFDocument({ size: 'A4', margin: 40, autoFirstPage: false, font,
    bufferPages: Boolean(footer), info: { Title: title } });
  doc.addPage();
  doc.fillColor('#1B1811');
  function write(text) {
    const devanagari = /\p{Script=Devanagari}/u.test(text);
    if (devanagari) doc.markContent('Span', { actual: text });
    doc.text(text);
    if (devanagari) doc.endMarkedContent();
  }
  doc.fontSize(20).text(brand.name);
  doc.fontSize(14).text(title);
  doc.fontSize(9);
  cover.forEach(write);
  doc.moveDown();
  for (const [heading, records] of sections) {
    if (doc.y > 735) doc.addPage();
    doc.fontSize(13).text(heading);
    doc.moveDown(0.4);
    doc.fontSize(9);
    if (!records.length) doc.text(emptyText);
    for (const lines of records) {
      if (flowRecords) {
        for (const line of lines) {
          if (doc.y + doc.heightOfString(line) > 790) {
            doc.addPage().fontSize(12).text(heading + ' (continued)');
            doc.moveDown(0.4).fontSize(9);
          }
          write(line);
        }
      } else {
        if (doc.y + lines.reduce((total, line) => total + doc.heightOfString(line), 0) > 790) doc.addPage();
        lines.forEach(write);
      }
      doc.moveDown(0.5);
    }
    doc.moveDown();
  }
  if (footer) {
    const { start, count } = doc.bufferedPageRange();
    for (let index = start; index < start + count; index++) {
      doc.switchToPage(index);
      doc.fontSize(8).fillColor('#514F47').text(`${footer} | Page ${index + 1} of ${count}`,
        40, doc.page.height - 30, { lineBreak: false });
    }
  }
  return doc;
}

export function createReportPdf(PDFDocument, font, { type, client, profile, data, snapshot }) {
  const cover = [`Client scope: ${client || 'All authorized clients'}`];
  if (snapshot) cover.push(`Source: ${snapshot.source === 'imported_locally' ? 'Imported locally' : 'BigQuery'} | Snapshot: ${snapshot.snapshot_at} | Total: ${snapshot.total}`);
  if (profile?.name?.trim()) {
    cover.push(`Prepared by: ${profile.name.trim()}`);
    if (profile.firm?.trim()) cover.push(profile.firm.trim());
    if (profile.license?.trim()) cover.push(profile.license.trim());
  }
  return createSectionPdf(PDFDocument, font, { title: reportTitles[type], cover, sections: reportSections(type, data),
    emptyText: type === 'quality' ? 'No data quality defects in this scope.' : undefined });
}

export async function renderPdf(createDocument, options, signal) {
  const [{ default: PDFDocument }, response] = await Promise.all([
    import('pdfkit'),
    fetch('/fonts/NotoSansDevanagari.ttf', { signal }),
  ]);
  if (!response.ok) throw new Error('The report font could not be loaded.');
  const font = await response.arrayBuffer();
  signal?.throwIfAborted();
  const doc = createDocument(PDFDocument, font, options);
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(new Blob(chunks, { type: 'application/pdf' })));
    doc.end();
  });
}

export function renderReport(options, signal) {
  return renderPdf(createReportPdf, options, signal);
}
