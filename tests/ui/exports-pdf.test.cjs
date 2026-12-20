const assert = require('node:assert/strict');
const { parse } = require('csv-parse/sync');
const fs = require('node:fs');
const test = require('node:test');
const devanagariFont = 'public/fonts/NotoSansDevanagari.ttf';
const { createHash } = require('node:crypto');
const PDFDocument = require('pdfkit');

test('signed working paper verifies the saved digest and retains every source row and case decision', async t => {
  const { verifySignedClosePack, closePackSections, createClosePackPdf } = await import('../../src/features/close/close-pack-pdf.mjs');
  const rows = Array.from({ length: 28 }, (_, index) => ({
    invoice_number: 'IN-' + index, vendor_gstin: '07AAAAA0000A1Z5',
    invoice_id: 'register-row-' + index, gstr2b_id: 'statement-row-' + index, mismatch_type: 'CLEAN_MATCH',
    pr_total_itc_claimed: 180, b_itc_available: 180, itc_at_risk: 0,
  }));
  const payload = {
    assignment: { client_gstin: '29BBBBB1111B2Z6', filing_period: '2026-03' },
    gstr3b: { source_reference: 'Synthetic portal computation', return_status: 'draft', recorded_by: 'partner',
      recorded_at: '2026-04-01T08:00:00.000Z', note: 'Variance investigated.', entries: [
        { head: 'igst', portal_paise: -450, return_paise: -449, difference_paise: 1 },
      ] },
    reconciled_at: '2026-04-01T08:00:00.000Z',
    row_count: rows.length, rows, summary: { clean_matches: rows.length, adjustments: 0, itc_at_risk_cents: 0 },
    inputs: [{ id: 'fixture-register', kind: 'pr', committed_at: 1775030400000 }],
    unresolved: [{ invoice_number: 'UNMATCHED', reason: 'MISSING_IN_2B', owner_user_id: 'partner' }],
    cases: [{ id: 'case-fixture', owner_user_id: 'partner', evidence: [{ version: 1, record: rows[0] }],
      signoffs: [{ evidence_version: 1, actor_user_id: 'partner', signed_at: '2026-04-01T09:00:00Z' }],
      messages: [{ kind: 'first', state: 'sent', body: 'कृपया विवरण जाँचें।' }],
      events: [{ event_number: 1, kind: 'supplier_reply', recorded_at: '2026-04-01T08:30:00.000Z', details: {} }],
    }],
  };
  const record = { version: 1, signer: 'partner', signed_at: '2026-04-01T09:00:00Z',
    carry_period: '2026-04', disposition: 'Carry this item forward.',
    digest: createHash('sha256').update(JSON.stringify(payload)).digest('hex'), payload,
  };
  await verifySignedClosePack(record);
  await assert.rejects(verifySignedClosePack({ ...record, payload: { ...payload, rows: rows.slice(1) } }), /incomplete/);
  await assert.rejects(verifySignedClosePack({ ...record, payload: { ...payload, reconciled_at: 'changed' } }), /digest/);
  const sections = new Map(closePackSections(payload));
  assert.equal(sections.get('Reconciliation rows').length, rows.length);
  assert.match(sections.get('Reconciliation rows').at(-1).join(' '), /register-row-27.*statement-row-27/);
  assert.match(sections.get('Case decisions and correspondence')[0].join(' '), /supplier reply/);

  await t.test('Signed working paper embeds the font and prints qualifications', async () => {
    const font = fs.readFileSync(devanagariFont);
    const doc = createClosePackPdf(PDFDocument, font, record);
    const chunks = [];
    const pdf = new Promise((resolve, reject) => {
      doc.on('data', chunk => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    doc.end();
    assert.match((await pdf).toString('binary'), /%PDF-.*\n[\s\S]*\/FontFile2\b/);
    const printed = [];
    class InspectablePdf extends PDFDocument {
      text(value, ...args) {
        printed.push(String(value));
        return super.text(value, ...args);
      }
    }
    const qualified = createClosePackPdf(InspectablePdf, font, {
      ...record, carry_period: null, disposition: 'Review the excluded supplier document manually.',
      payload: { ...payload, coverage_qualification: { unsupported_rows: 1, description: 'One unsupported source row excluded' } },
    });
    qualified.resume();
    qualified.end();
    assert.match(printed.join('\n'), /Qualified close working paper[\s\S]*One unsupported source row excluded[\s\S]*Review the excluded supplier document manually/);
    assert.match(printed.join('\n'), /GSTR-3B Table 4\(A\)\(5\) cross-check[\s\S]*Synthetic portal computation[\s\S]*Difference ₹0\.01[\s\S]*Variance investigated/);
    console.log('Signed working paper: verified digest | retained all 28 rows and case evidence | embedded font');
  });

  await t.test('ISS-009 close-pack PDF has clear visual hierarchy, embeds Hindi font, and preserves digest', async () => {
    class UncompressedPdf extends PDFDocument {
      constructor(options) { super({ ...options, compress: false }); }
    }
    const font = fs.readFileSync(devanagariFont);
    const snapshot = JSON.stringify(record);
    const calls = [];
    class HierarchyPdf extends UncompressedPdf {
      fontSize(size) {
        this._trackedFontSize = size;
        return super.fontSize(size);
      }
      text(value, x, y, options) {
        const text = String(value);
        const textX = typeof x === 'number' ? x : this.x;
        calls.push({ text, fontSize: this._trackedFontSize, x: textX });
        return super.text(value, x, y, options);
      }
    }
    const doc = createClosePackPdf(HierarchyPdf, font, record);
    const chunks = [];
    const binary = new Promise((resolve, reject) => {
      doc.on('data', chunk => chunks.push(chunk));
      doc.on('end', () => resolve(Buffer.concat(chunks).toString('binary')));
      doc.on('error', reject);
    });
    doc.end();
    const pdfText = await binary;
    assert.match(pdfText, /\/FontFile2\b/);
    assert.match(pdfText, /\/ToUnicode\b/);
    assert.match(pdfText, /\/ActualText\b/);
    assert.equal(JSON.stringify(record), snapshot);
    await verifySignedClosePack(record);

    const sectionCall = calls.find(c => c.text === 'Case decisions and correspondence');
    const headlineCall = calls.find(c => c.text.includes('IN-0 | Owner partner'));
    const detailCall = calls.find(c => c.text.startsWith('Case ID: case-fixture'));
    assert.ok(sectionCall && headlineCall && detailCall, 'Expected section, headline, and detail calls');
    assert.ok(sectionCall.fontSize > headlineCall.fontSize, `Expected section fontSize (${sectionCall.fontSize}) > headline (${headlineCall.fontSize})`);
    assert.ok(headlineCall.fontSize > detailCall.fontSize, `Expected headline fontSize (${headlineCall.fontSize}) > detail (${detailCall.fontSize})`);
    assert.ok(detailCall.x > headlineCall.x, `Expected detail x (${detailCall.x}) > headline x (${headlineCall.x})`);

    // Edge case: empty sections & multi-line Devanagari text still render and verify digest
    const emptyPayload = {
      ...payload, row_count: 0, rows: [], cases: [], unresolved: [],
      summary: { clean_matches: 0, mismatches: 0, data_quality: 0, adjustments: 0, itc_at_risk_cents: 0 },
    };
    const emptyRecord = {
      ...record, disposition: 'कृपया सभी विवरण पुनः जाँचें।\nLine 2',
      digest: createHash('sha256').update(JSON.stringify(emptyPayload)).digest('hex'),
      payload: emptyPayload,
    };
    await verifySignedClosePack(emptyRecord);
    const emptyDoc = createClosePackPdf(UncompressedPdf, font, emptyRecord);
    const emptyChunks = [];
    const emptyPdf = new Promise((resolve, reject) => {
      emptyDoc.on('data', chunk => emptyChunks.push(chunk));
      emptyDoc.on('end', () => resolve(Buffer.concat(emptyChunks).toString('binary')));
      emptyDoc.on('error', reject);
    });
    emptyDoc.end();
    assert.match(await emptyPdf, /\/ActualText\b/);
  });

  await t.test('ISS-009 close-pack PDF paginates a 959-char multiline English and Hindi disposition within A4 bounds', async () => {
    class UncompressedPdf extends PDFDocument {
      constructor(options) { super({ ...options, compress: false }); }
    }
    const font = fs.readFileSync(devanagariFont);
    const longEnglish = Array.from({ length: 120 }, (_, i) => `L${i + 1}: ok`).join('\n').slice(0, 959);
    const longHindi = Array.from({ length: 100 }, (_, i) => `प${i + 1}: ठीक`).join('\n').slice(0, 959);
    const unbroken = 'X'.repeat(959);
    for (const [label, disposition, minPages] of [['English', longEnglish, 2], ['Hindi', longHindi, 2], ['Unbroken', unbroken, 1]]) {
      const rects = [];
      const texts = [];
      let pageIndex = 0;
      class BoundedPdf extends UncompressedPdf {
        addPage(...args) {
          pageIndex++;
          return super.addPage(...args);
        }
        rect(x, y, w, h) {
          rects.push({ page: pageIndex, x, y, w, h });
          return super.rect(x, y, w, h);
        }
        text(value, x, y, options) {
          const str = String(value);
          const textX = typeof x === 'number' ? x : this.x;
          const textY = typeof y === 'number' ? y : this.y;
          const h = this.heightOfString(str, options);
          if (!str.includes('| Page ')) {
            texts.push({ page: pageIndex, text: str, x: textX, y: textY, h });
          }
          return super.text(value, x, y, options);
        }
      }
      const longRecord = {
        ...record,
        disposition,
        digest: createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
      };
      await verifySignedClosePack(longRecord);
      const doc = createClosePackPdf(BoundedPdf, font, longRecord);
      const chunks = [];
      const pdf = new Promise((resolve, reject) => {
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks).toString('binary')));
        doc.on('error', reject);
      });
      doc.end();
      const binary = await pdf;
      assert.match(binary, /\/FontFile2\b/);
      assert.ok(pageIndex >= minPages, `Expected ${label} 959-char disposition to use >=${minPages} page(s), got ${pageIndex}`);
      for (const r of rects) {
        assert.ok(r.y >= 40 && r.y + r.h <= 800, `${label} rect out of A4 bounds on page ${r.page}: y=${r.y}, h=${r.h}`);
      }
      for (const item of texts) {
        assert.ok(item.y >= 40 && item.y + item.h <= 800, `${label} text out of A4 bounds on page ${item.page}: y=${item.y}, h=${item.h}`);
      }
    }
  });
});

test('G03 hash routes round-trip screen and reconciliation identity', async () => {
  const { pageHash, parseRoute } = await import('../../src/shared/routes.mjs');
  const id = 'a'.repeat(64);
  assert.deepEqual(parseRoute(pageHash('invoice', id)), { page: 'invoice', id });
  assert.deepEqual(parseRoute('#/ledger'), { page: 'ledger' });
  const gstin = '07FTCJJ3204D7Z5';
  assert.deepEqual(parseRoute(pageHash('ledger', gstin)), { page: 'ledger', ledgerVendor: gstin });
  assert.deepEqual(parseRoute('#/invoice/invalid'), { page: 'dashboard' });
  console.log('Hash routes:', pageHash('ledger'), pageHash('invoice', id));
});

test('H08 exports the captured snapshot with BOM, formula escaping and no mislabeled snapshots', async () => {
  const { ledgerCsv, requireSnapshot } = await import('../../src/features/reports/exports.mjs');
  const filters = { client_gstin: '29BBBBB1111B2Z6', search: 'in', risk_label: 'HIGH' };
  const rows = Array.from({ length: 107 }, (_, index) => ({
    reconciliation_id: String(index), invoice_number: index === 0 ? '=X' : 'IN-' + index,
    vendor_name: '+A\nहिन्दी "कंपनी"', vendor_gstin: ' @unsafe', client_gstin: filters.client_gstin,
    mismatch_type: '-value', itc_at_risk: -7,
  }));
  const at = '2026-11-28T08:00:00.000Z';
  const result = requireSnapshot({ data: { data: { rows }, snapshot_at: at, total: rows.length, source: 'bigquery' } });
  const csv = ledgerCsv(result.data.rows, result);
  assert.equal(csv[0], '\uFEFF');
  const records = parse(csv, { columns: true, bom: true });
  assert.equal(records.length, 107);
  assert.equal(records[0].invoice_number, "'=X");
  assert.equal(records[0].vendor_name, "'+A\nहिन्दी \"कंपनी\"");
  assert.equal(records[0].vendor_gstin, "' @unsafe");
  assert.equal(records[0].mismatch_type, "'-value");
  assert.equal(records[0].itc_at_risk, '-7');
  assert.equal(records[0].snapshot_at, at);
  assert.equal(records[0].snapshot_total, '107');
  assert.throws(() => requireSnapshot({ source: 'demo' }), /Demo exports/);
  assert.throws(() => requireSnapshot({ data: { ...result, total: 108 } }), /incomplete/);
  console.log('CSV:', records.length, 'rows | snapshot time:', at, '| escaped:', JSON.stringify(records[0].vendor_name));

});

test('H08 PDF embeds the font and report types preserve distinct data', async t => {
  const PDFDocument = require('pdfkit');
  const { reportSections, createReportPdf } = await import('../../src/features/reports/reports.mjs');
  const data = {
    clients: Array.from({ length: 11 }, () => ({ client_gstin: '29BBBBB1111B2Z6' })),
    trend: Array.from({ length: 13 }, () => ({ filing_period: '2025-11' })),
    distribution: [], rows: [{ invoice_number: 'IN-1', vendor_name: 'हिन्दी ग्राहक', validation_error: 'जानकारी जाँचें' }],
  };
  assert.deepEqual(reportSections('summary', data).slice(0, 2).map(([, list]) => list.length), [11, 13]);
  const types = ['summary', 'detailed', 'compliance', 'quality'];
  const titles = types.map(type => reportSections(type, data)[0][0]);
  assert.equal(new Set(titles).size, 4);

  await t.test('Report PDFs embed the font and retain Unicode text', async () => {
    class UncompressedPdf extends PDFDocument {
      constructor(options) { super({ ...options, compress: false }); }
    }
    const font = fs.readFileSync(devanagariFont);
    for (const type of types) {
      const doc = createReportPdf(UncompressedPdf, font, { type, data, profile: { name: 'श्रद्धा शर्मा' } });
      const chunks = [];
      const pdf = new Promise((resolve, reject) => {
        doc.on('data', chunk => chunks.push(chunk));
        doc.on('end', () => resolve(Buffer.concat(chunks).toString('binary')));
        doc.on('error', reject);
      });
      doc.end();
      const binary = await pdf;
      assert.ok(binary.startsWith('%PDF-'));
      assert.match(binary, /\/FontFile2\b/);
      assert.match(binary, /\/ToUnicode\b/);
      assert.match(binary, /\/ActualText\b/);
    }
    console.log('PDF:', titles.join(' | '), '| FontFile2 + ToUnicode + ActualText | 11 clients and 13 filing periods');
  });
});
