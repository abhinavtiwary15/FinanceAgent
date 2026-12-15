const fs = require('node:fs');
const { parse } = require('csv-parse/sync');

const MAX_ROWS = 10000;
const MAX_COLUMNS = 128;
const REQUIRED = ['invoice_number', 'vendor_gstin', 'taxable_value'];
const FIELDS = [...REQUIRED, 'invoice_date', 'vendor_name', 'cgst', 'sgst', 'igst', 'total_itc_claimed'];
const GSTIN = /^(0[1-9]|[12][0-9]|3[0-7])[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
const DECIMAL = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})+,\d{3})(?:\.\d+)?$/;

function validateTable(headers, rows) {
  if (!headers.length || headers.length > MAX_COLUMNS || rows.length > MAX_ROWS) {
    throw new Error('Files must have at most 10,000 rows and 128 columns.');
  }
  const columns = headers.filter(Boolean);
  if (!columns.length || new Set(columns.map(column => column.toLowerCase())).size !== columns.length) {
    throw new Error('File headers are empty or duplicated.');
  }
  if (!rows.length) throw new Error('The file contains headers but no invoice rows.');
  return { headers, rows };
}

function parseCsv(buffer) {
  const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text) || /^\s*(?:<|\{|\[|%PDF-)/.test(text)) {
    throw new Error('A UTF-8 CSV file is required.');
  }
  let count = 0;
  const [header, ...rows] = parse(text, {
    bom: true, skip_empty_lines: true, max_record_size: 262144,
    on_record(record) {
      if (record.length > MAX_COLUMNS || ++count > MAX_ROWS + 1) {
        throw new Error('Files must have at most 10,000 rows and 128 columns.');
      }
      return record;
    },
  });
  if (!header) throw new Error('The CSV file is empty.');
  return validateTable(header.map(value => value.trim()), rows);
}

function checkedMapping(headers, mapping) {
  if (!mapping || typeof mapping !== 'object' || Array.isArray(mapping)) throw new Error('A column mapping is required.');
  const entries = Object.entries(mapping).filter(([, column]) => column !== '');
  if (entries.some(([field, column]) => !FIELDS.includes(field) || typeof column !== 'string' || !headers.includes(column))) {
    throw new Error('The mapping references an unknown field or file column.');
  }
  const selected = Object.fromEntries(entries);
  if (REQUIRED.some(field => !Object.hasOwn(selected, field))) throw new Error('Required mapping: invoice number, vendor GSTIN and taxable value.');
  if (new Set(Object.values(selected)).size !== entries.length) throw new Error('Map each source column to at most one field.');
  return selected;
}

function dateValue(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  const indian = /^(\d{2})([/-])(\d{2})\2(\d{4})$/.exec(text);
  if (!iso && !indian) throw new Error('Expected DD-MM-YYYY, DD/MM/YYYY or YYYY-MM-DD.');
  const candidate = iso ? text : `${indian[4]}-${indian[3]}-${indian[1]}`;
  const parsed = new Date(candidate + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || candidate.startsWith('0000') || parsed.toISOString().slice(0, 10) !== candidate) {
    throw new Error('The date is not a valid calendar date.');
  }
  return candidate;
}

function amount(value) {
  const text = String(value ?? '').trim();
  if (!text) return null;
  const numeric = typeof value === 'number' ? value : Number(text.replaceAll(',', ''));
  if ((!DECIMAL.test(text) && typeof value !== 'number') || !Number.isFinite(numeric)) {
    throw new Error('Expected a finite decimal amount.');
  }
  return numeric;
}

function normalizeRows(table, mapping) {
  const selected = checkedMapping(table.headers, mapping);
  const positions = Object.fromEntries(Object.entries(selected).map(([field, column]) => [field, table.headers.indexOf(column)]));
  const records = [];
  const flagged_records = [];
  const data_quality_flags = [];
  const issues = [];
  for (const [index, row] of table.rows.entries()) {
    if (row.every(value => !String(value ?? '').trim())) continue;
    const get = field => row[positions[field]];
    const invoice_number = String(get('invoice_number') ?? '').trim().toUpperCase() || null;
    const vendor_gstin = String(get('vendor_gstin') ?? '').trim().toUpperCase() || null;
    const sourceRow = table.source_rows?.[index] ?? index + 1;
    const issue = (field, problem) => issues.push({ row: table.source_rows ? sourceRow : index + 2, invoice_number, field, problem });
    const record = {
      source_row_number: sourceRow, invoice_number, vendor_gstin,
      vendor_name: String(get('vendor_name') ?? '').trim() || null,
      ...(table.source_ids ? { source_voucher_id: table.source_ids[index] } : {}),
    };
    const initialIssues = issues.length;
    for (const field of ['invoice_date', 'taxable_value', 'cgst', 'sgst', 'igst', 'total_itc_claimed']) {
      try {
        record[field] = (field === 'invoice_date' ? dateValue : amount)(get(field));
      } catch (error) {
        issue(field, error.message);
      }
    }
    if (issues.length !== initialIssues) continue;
    if (!selected.total_itc_claimed) {
      const components = [record.cgst, record.sgst, record.igst].filter(value => value !== null);
      record.total_itc_claimed = components.length ? Math.round(components.reduce((sum, value) => sum + value, 0) * 100) / 100 : null;
    }
    if (!GSTIN.test(vendor_gstin ?? '')) {
      const flag_detail = 'Invalid vendor GSTIN.';
      issue('vendor_gstin', flag_detail);
      data_quality_flags.push({ ...record, flag_type: 'INVALID_GSTIN', flag_detail });
      flagged_records.push(record);
    } else {
      records.push(record);
    }
  }
  const total = table.rows.filter(row => row.some(value => String(value ?? '').trim())).length;
  return { records, flagged_records, data_quality_flags, issues, summary: {
    total, clean: records.length, flagged: flagged_records.length,
    skipped: total - records.length - flagged_records.length, issues_count: issues.length,
  } };
}

function ingestPurchaseRegisterJs(filePath, mapping) {
  return normalizeRows(parseCsv(fs.readFileSync(filePath)), mapping);
}

module.exports = { parseCsv, validateTable, checkedMapping, normalizeRows, ingestPurchaseRegisterJs };
