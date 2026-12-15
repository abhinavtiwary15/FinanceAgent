const { buildContent } = require('../ai/aiService');
const viewContract = require('../config/view-contract.json');
const { demoMode, unavailable } = require('../middleware/demo-guards');
const { demoIdentity, RISK_ORDER } = require('../middleware/read-cache');
const { isVercel } = require('../config/env');
const { createClientRegistryStore } = require('../stores/client-registry-store');

const columns = view => viewContract[view].join(', ');
const ORDER = "CASE risk_label WHEN 'CRITICAL' THEN 1 WHEN 'HIGH' THEN 2 WHEN 'MEDIUM' THEN 3 WHEN 'LOW' THEN 4 ELSE 5 END, itc_at_risk DESC, reconciliation_id";

const MOCK_CLIENTS = [
  { client_gstin: '07FTCJJ3204D7Z5', total_invoice_count: 2478, clean_match_count: 1203, timing_difference_count: 746, missing_in_2b_count: 259, amount_mismatch_count: 170, missing_in_register_count: 0, duplicate_claim_count: 100, invalid_gstin_count: 3, total_itc_at_risk: 3567438.79 },
  { client_gstin: '09LVEJR7606R4ZA', total_invoice_count: 2523, clean_match_count: 1228, timing_difference_count: 763, missing_in_2b_count: 254, amount_mismatch_count: 174, missing_in_register_count: 0, duplicate_claim_count: 104, invalid_gstin_count: 2, total_itc_at_risk: 3806975.66 },
  { client_gstin: '09TLPJZ1478E3ZR', total_invoice_count: 2315, clean_match_count: 1166, timing_difference_count: 678, missing_in_2b_count: 215, amount_mismatch_count: 168, missing_in_register_count: 0, duplicate_claim_count: 88,  invalid_gstin_count: 1, total_itc_at_risk: 3510076.90 },
  { client_gstin: '09VQWPS0220H2ZO', total_invoice_count: 2448, clean_match_count: 1171, timing_difference_count: 742, missing_in_2b_count: 263, amount_mismatch_count: 188, missing_in_register_count: 0, duplicate_claim_count: 84,  invalid_gstin_count: 0, total_itc_at_risk: 3415792.41 },
  { client_gstin: '19LMSRZ0438H4ZC', total_invoice_count: 2509, clean_match_count: 1221, timing_difference_count: 752, missing_in_2b_count: 258, amount_mismatch_count: 172, missing_in_register_count: 0, duplicate_claim_count: 106, invalid_gstin_count: 0, total_itc_at_risk: 3179785.51 },
];

const MOCK_RECONCILIATION = demoIdentity([
  { invoice_id: 'pr-1', client_gstin: '07FTCJJ3204D7Z5', vendor_gstin: '27AAAAA1234A1Z1', vendor_name: 'Synthetic Supplier 01',    invoice_number: 'INV-2026-001', pr_invoice_date: '2026-03-10', b_invoice_date: null,         pr_taxable_value: 500000, b_taxable_value: null,   pr_cgst: 45000, b_cgst: null,  pr_sgst: 45000, b_sgst: null,  pr_igst: 0, b_igst: null, pr_total_itc_claimed: 90000, b_itc_available: null,  filing_period: null,      mismatch_type: 'MISSING_IN_2B',    itc_at_risk: 90000, risk_label: 'CRITICAL', explanation: 'Invoice INV-2026-001 claims Rs.90,000 ITC for client 07FTCJJ3204D7Z5 but has no corresponding entry in vendor GSTR-2B filing.' },
  { invoice_id: 'pr-2', client_gstin: '07FTCJJ3204D7Z5', vendor_gstin: '27BBBBB5678B1Z2', vendor_name: 'Synthetic Supplier 02', invoice_number: 'TCS-99812',    pr_invoice_date: '2026-03-12', b_invoice_date: null,         pr_taxable_value: 300000, b_taxable_value: null,   pr_cgst: 27000, b_cgst: null,  pr_sgst: 27000, b_sgst: null,  pr_igst: 0, b_igst: null, pr_total_itc_claimed: 54000, b_itc_available: null,  filing_period: null,      mismatch_type: 'MISSING_IN_2B',    itc_at_risk: 54000, risk_label: 'CRITICAL', explanation: 'Invoice TCS-99812 claims Rs.54,000 ITC but has no corresponding entry in vendor GSTR-2B filing.' },
  { invoice_id: 'pr-3', client_gstin: '07FTCJJ3204D7Z5', vendor_gstin: '29CCCCC2222C1Z8', vendor_name: 'Synthetic Supplier 03',            invoice_number: 'INF-8871',    pr_invoice_date: '2026-03-15', b_invoice_date: '2026-03-15', pr_taxable_value: 200000, b_taxable_value: 200000, pr_cgst: 18000, b_cgst: 15000, pr_sgst: 18000, b_sgst: 15000, pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 36000, b_itc_available: 30000, filing_period: '2026-03', mismatch_type: 'AMOUNT_MISMATCH',   itc_at_risk: 36000, risk_label: 'HIGH',     explanation: 'Amount mismatch: PR claims Rs.36,000 tax but GSTR-2B reports Rs.30,000 available. Difference: Rs.6,000.' },
  { invoice_id: 'pr-4', client_gstin: '07FTCJJ3204D7Z5', vendor_gstin: '24DDDDD3333D1Z9', vendor_name: 'Synthetic Supplier 04',          invoice_number: 'ADA-091A',    pr_invoice_date: '2026-03-18', b_invoice_date: '2026-03-18', pr_taxable_value: 150000, b_taxable_value: 150000, pr_cgst: 13500, b_cgst: 13500, pr_sgst: 13500, b_sgst: 13500, pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 27000, b_itc_available: 27000, filing_period: '2026-04', mismatch_type: 'TIMING_DIFFERENCE', itc_at_risk: 0,     risk_label: 'LOW',      explanation: 'Invoice ADA-091A was filed in GSTR-2B under period 2026-04 instead of 2026-03 (1 month timing difference).' },
  { invoice_id: 'pr-5', client_gstin: '07FTCJJ3204D7Z5', vendor_gstin: '27EEEEE4444E1Z4', vendor_name: 'Synthetic Supplier 05',             invoice_number: 'HDF-7761',    pr_invoice_date: '2026-03-20', b_invoice_date: '2026-03-20', pr_taxable_value: 80000,  b_taxable_value: 80000,  pr_cgst: 7200,  b_cgst: 7200,  pr_sgst: 7200,  b_sgst: 7200,  pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 14400, b_itc_available: 14400, filing_period: '2026-03', mismatch_type: 'CLEAN_MATCH',       itc_at_risk: 0,     risk_label: 'NONE',     explanation: 'Invoice HDF-7761 from vendor 27EEEEE4444E1Z4 reconciles perfectly.' },
  { invoice_id: 'pr-6', client_gstin: '07FTCJJ3204D7Z5', vendor_gstin: '27EEEEE4444E1Z4', vendor_name: 'Synthetic Supplier 05',             invoice_number: 'HDF-7761',    pr_invoice_date: '2026-03-20', b_invoice_date: '2026-03-20', pr_taxable_value: 80000,  b_taxable_value: 80000,  pr_cgst: 7200,  b_cgst: 7200,  pr_sgst: 7200,  b_sgst: 7200,  pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 14400, b_itc_available: 14400, filing_period: '2026-03', mismatch_type: 'DUPLICATE_CLAIM',   itc_at_risk: 14400, risk_label: 'MEDIUM',   explanation: 'Invoice number HDF-7761 is claimed multiple times in the Purchase Register.' },
  { invoice_id: 'pr-7', client_gstin: '09LVEJR7606R4ZA', vendor_gstin: '06FFFFF5555F1Z3', vendor_name: 'Synthetic Supplier 06',         invoice_number: 'WIP-33201',   pr_invoice_date: '2026-03-08', b_invoice_date: null,         pr_taxable_value: 420000, b_taxable_value: null,   pr_cgst: 37800, b_cgst: null,  pr_sgst: 37800, b_sgst: null,  pr_igst: 0, b_igst: null, pr_total_itc_claimed: 75600, b_itc_available: null,  filing_period: null,      mismatch_type: 'MISSING_IN_2B',    itc_at_risk: 75600, risk_label: 'CRITICAL', explanation: 'Invoice WIP-33201 claims Rs.75,600 ITC but vendor has not filed GSTR-1 for this period.' },
  { invoice_id: 'pr-8', client_gstin: '09LVEJR7606R4ZA', vendor_gstin: '07GGGGG6666G1Z8', vendor_name: 'Synthetic Supplier 07',       invoice_number: 'LTF-0092',    pr_invoice_date: '2026-03-11', b_invoice_date: '2026-03-11', pr_taxable_value: 350000, b_taxable_value: 340000, pr_cgst: 31500, b_cgst: 30600, pr_sgst: 31500, b_sgst: 30600, pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 63000, b_itc_available: 61200, filing_period: '2026-03', mismatch_type: 'AMOUNT_MISMATCH',   itc_at_risk: 63000, risk_label: 'HIGH',     explanation: 'Amount mismatch: PR claims Rs.63,000 tax, GSTR-2B reports Rs.61,200. Difference: Rs.1,800.' },
  { invoice_id: 'pr-9', client_gstin: '09TLPJZ1478E3ZR', vendor_gstin: '19HHHHH7777H1Z2', vendor_name: 'Synthetic Supplier 08',        invoice_number: 'SBI-44110',   pr_invoice_date: '2026-03-09', b_invoice_date: null,         pr_taxable_value: 280000, b_taxable_value: null,   pr_cgst: 25200, b_cgst: null,  pr_sgst: 25200, b_sgst: null,  pr_igst: 0, b_igst: null, pr_total_itc_claimed: 50400, b_itc_available: null,  filing_period: null,      mismatch_type: 'MISSING_IN_2B',    itc_at_risk: 50400, risk_label: 'CRITICAL', explanation: 'Invoice SBI-44110 claims Rs.50,400 ITC but vendor SBI Cards has not filed the corresponding GSTR-1.' },
  { invoice_id: 'pr-10', client_gstin: '09VQWPS0220H2ZO', vendor_gstin: '24IIIII8888I1Z7', vendor_name: 'Synthetic Supplier 09',         invoice_number: 'BAJ-6612',    pr_invoice_date: '2026-03-14', b_invoice_date: '2026-03-14', pr_taxable_value: 190000, b_taxable_value: 190000, pr_cgst: 17100, b_cgst: 17100, pr_sgst: 17100, b_sgst: 17100, pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 34200, b_itc_available: 34200, filing_period: '2026-03', mismatch_type: 'CLEAN_MATCH',       itc_at_risk: 0,     risk_label: 'NONE',     explanation: 'Invoice BAJ-6612 reconciles perfectly.' },
  { invoice_id: 'pr-11', client_gstin: '19LMSRZ0438H4ZC', vendor_gstin: '29JJJJJ9999J1Z1', vendor_name: 'Synthetic Supplier 10',       invoice_number: 'MM-9900',     pr_invoice_date: '2026-03-17', b_invoice_date: '2026-04-02', pr_taxable_value: 240000, b_taxable_value: 240000, pr_cgst: 21600, b_cgst: 21600, pr_sgst: 21600, b_sgst: 21600, pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 43200, b_itc_available: 43200, filing_period: '2026-04', mismatch_type: 'TIMING_DIFFERENCE', itc_at_risk: 0,     risk_label: 'LOW',      explanation: 'Invoice MM-9900 filed in GSTR-2B under 2026-04 instead of 2026-03. 16-day timing delay.' },
  { invoice_id: 'pr-12', client_gstin: '07FTCJJ3204D7Z5', vendor_gstin: '27KKKKK1111K1Z5', vendor_name: 'Synthetic Supplier 11',          invoice_number: 'AP-7712',     pr_invoice_date: '2026-03-21', b_invoice_date: null,         pr_taxable_value: 95000,  b_taxable_value: null,   pr_cgst: 8550,  b_cgst: null,  pr_sgst: 8550,  b_sgst: null,  pr_igst: 0, b_igst: null, pr_total_itc_claimed: 17100, b_itc_available: null,  filing_period: null,      mismatch_type: 'MISSING_IN_2B',    itc_at_risk: 17100, risk_label: 'HIGH',     explanation: 'Invoice AP-7712 claims Rs.17,100 ITC but no matching entry found in GSTR-2B.' },
  { invoice_id: 'pr-13', client_gstin: '09LVEJR7606R4ZA', vendor_gstin: '27LLLLL2222L1Z9', vendor_name: 'Synthetic Supplier 12',               invoice_number: 'ITC-0441',    pr_invoice_date: '2026-03-22', b_invoice_date: '2026-03-22', pr_taxable_value: 320000, b_taxable_value: 320000, pr_cgst: 28800, b_cgst: 28800, pr_sgst: 28800, b_sgst: 28800, pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 57600, b_itc_available: 57600, filing_period: '2026-03', mismatch_type: 'CLEAN_MATCH',       itc_at_risk: 0,     risk_label: 'NONE',     explanation: 'Invoice ITC-0441 reconciles perfectly.' },
  { invoice_id: 'pr-14', client_gstin: '09TLPJZ1478E3ZR', vendor_gstin: '19MMMMM3333M1Z4', vendor_name: 'Synthetic Supplier 13',             invoice_number: 'CIP-8871',    pr_invoice_date: '2026-03-25', b_invoice_date: '2026-03-25', pr_taxable_value: 160000, b_taxable_value: 155000, pr_cgst: 14400, b_cgst: 13950, pr_sgst: 14400, b_sgst: 13950, pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 28800, b_itc_available: 27900, filing_period: '2026-03', mismatch_type: 'AMOUNT_MISMATCH',   itc_at_risk: 28800, risk_label: 'HIGH',     explanation: 'Amount mismatch: PR claims Rs.28,800 tax, GSTR-2B reports Rs.27,900. Difference: Rs.900.' },
  { invoice_id: 'pr-15', client_gstin: '09VQWPS0220H2ZO', vendor_gstin: '24NNNNN4444N1Z6', vendor_name: 'Synthetic Supplier 14',      invoice_number: 'SP-1190',     pr_invoice_date: '2026-03-28', b_invoice_date: null,         pr_taxable_value: 450000, b_taxable_value: null,   pr_cgst: 40500, b_cgst: null,  pr_sgst: 40500, b_sgst: null,  pr_igst: 0, b_igst: null, pr_total_itc_claimed: 81000, b_itc_available: null,  filing_period: null,      mismatch_type: 'MISSING_IN_2B',    itc_at_risk: 81000, risk_label: 'CRITICAL', explanation: 'Invoice SP-1190 claims Rs.81,000 ITC but vendor Sun Pharma has not filed GSTR-1 for this transaction.' },
  { invoice_id: 'pr-16', client_gstin: '19LMSRZ0438H4ZC', vendor_gstin: '29OOOOO5555O1Z3', vendor_name: 'Synthetic Supplier 15',          invoice_number: 'HCL-4412',    pr_invoice_date: '2026-03-30', b_invoice_date: '2026-03-30', pr_taxable_value: 275000, b_taxable_value: 275000, pr_cgst: 24750, b_cgst: 24750, pr_sgst: 24750, b_sgst: 24750, pr_igst: 0, b_igst: 0,    pr_total_itc_claimed: 49500, b_itc_available: 49500, filing_period: '2026-03', mismatch_type: 'CLEAN_MATCH',       itc_at_risk: 0,     risk_label: 'NONE',     explanation: 'Invoice HCL-4412 reconciles perfectly.' },
]);

const MOCK_DATA_QUALITY_FLAGS = [
  { invoice_id: 'dq-1', client_gstin: '07FTCJJ3204D7Z5', vendor_gstin: '99XXXZZ1234A1ZA', invoice_number: 'INV/2026/0921', validation_error: "State code '99' is out of the valid range 01-37.", source: 'purchase_register', invoice_date: '2026-03-12' },
  { invoice_id: 'dq-2', client_gstin: '09LVEJR7606R4ZA', vendor_gstin: '27ABCDE1234K1Y9', invoice_number: 'TX-9988',       validation_error: "Position 14 must be the letter Z; got 'Y'.",                               source: 'purchase_register', invoice_date: '2026-03-14' },
  { invoice_id: 'dq-3', client_gstin: '09TLPJZ1478E3ZR', vendor_gstin: '09AAA1234A1Z',    invoice_number: 'INV-456',        validation_error: 'GSTIN must be exactly 15 characters; got 12. Raw value: 09AAA1234A1Z', source: 'gstr2b',            invoice_date: '2026-03-15' },
];

function formatBqRow(row) {
  if (!row) return row;
  const formatted = { ...row };
  for (const key in formatted) {
    const val = formatted[key];
    if (val !== null && typeof val === 'object' && val.value !== undefined) formatted[key] = val.value;
  }
  return formatted;
}

function normalizeClientRow(row) {
  if (!row) return row;
  const mapped = { ...formatBqRow(row) };
  if (mapped.total_invoices !== undefined) mapped.total_invoice_count = mapped.total_invoices;
  if (mapped.clean_matches !== undefined) mapped.clean_match_count = mapped.clean_matches;
  if (mapped.timing_differences !== undefined) mapped.timing_difference_count = mapped.timing_differences;
  if (mapped.missing_in_2b !== undefined) mapped.missing_in_2b_count = mapped.missing_in_2b;
  if (mapped.amount_mismatches !== undefined) mapped.amount_mismatch_count = mapped.amount_mismatches;
  if (mapped.missing_in_register !== undefined) mapped.missing_in_register_count = mapped.missing_in_register;
  if (mapped.duplicate_claims !== undefined) mapped.duplicate_claim_count = mapped.duplicate_claims;
  if (mapped.invalid_gstins !== undefined) mapped.invalid_gstin_count = mapped.invalid_gstins;
  return mapped;
}

function summarizeClients(rows, quality = []) {
  const byClient = new Map();
  const ensure = gstin => {
    if (!byClient.has(gstin)) {
      byClient.set(gstin, {
        client_gstin: gstin, total_invoice_count: 0, risk_count: 0, total_itc_at_risk: 0,
        missing_in_2b_count: 0, amount_mismatch_count: 0, timing_difference_count: 0,
        duplicate_claim_count: 0, missing_in_register_count: 0, clean_match_count: 0,
        invalid_gstin_count: 0,
      });
    }
    return byClient.get(gstin);
  };
  const countMap = {
    CLEAN_MATCH: 'clean_match_count',
    TIMING_DIFFERENCE: 'timing_difference_count',
    MISSING_IN_2B: 'missing_in_2b_count',
    AMOUNT_MISMATCH: 'amount_mismatch_count',
    MISSING_IN_REGISTER: 'missing_in_register_count',
    DUPLICATE_CLAIM: 'duplicate_claim_count',
  };
  for (const r of rows) {
    if (!r.client_gstin || !r.risk_label) continue;
    const summary = ensure(r.client_gstin);
    summary.total_invoice_count++;
    const field = countMap[r.mismatch_type];
    if (field) summary[field]++;
    if (['CRITICAL', 'HIGH'].includes(r.risk_label)) summary.risk_count++;
    summary.total_itc_at_risk += parseFloat(r.itc_at_risk) || 0;
  }
  for (const flag of quality) {
    if (!flag.client_gstin) continue;
    ensure(flag.client_gstin).invalid_gstin_count++;
  }
  return [...byClient.values()].map(c => ({ ...c, total_itc_at_risk: Math.round(c.total_itc_at_risk * 100) / 100 }));
}

function summarizeByClient(rows) {
  const byClient = {};
  rows.forEach(r => {
    const k = r.client_gstin || 'UNKNOWN';
    if (!byClient[k]) byClient[k] = { client_gstin: k, total_invoices: 0, risk_count: 0, total_itc_at_risk: 0, missing_in_2b: 0, amount_mismatch: 0, timing_diff: 0, duplicate: 0 };
    byClient[k].total_invoices++;
    if (['CRITICAL', 'HIGH'].includes(r.risk_label)) byClient[k].risk_count++;
    byClient[k].total_itc_at_risk += parseFloat(r.itc_at_risk) || 0;
    if (r.mismatch_type === 'MISSING_IN_2B') byClient[k].missing_in_2b++;
    if (r.mismatch_type === 'AMOUNT_MISMATCH') byClient[k].amount_mismatch++;
    if (r.mismatch_type === 'TIMING_DIFFERENCE') byClient[k].timing_diff++;
    if (r.mismatch_type === 'DUPLICATE_CLAIM') byClient[k].duplicate++;
  });
  return Object.values(byClient).map(c => ({ ...c, total_itc_at_risk: Math.round(c.total_itc_at_risk * 100) / 100 }))
    .sort((a, b) => b.total_itc_at_risk - a.total_itc_at_risk);
}

function summarizeTrend(rows) {
  const byPeriod = {};
  rows.forEach(r => {
    const k = r.filing_period || 'No GSTR-2B record';
    if (!byPeriod[k]) byPeriod[k] = { filing_period: k, total_invoices: 0, mismatch_count: 0, total_itc_at_risk: 0, critical_count: 0, high_count: 0 };
    byPeriod[k].total_invoices++;
    if (r.mismatch_type !== 'CLEAN_MATCH') byPeriod[k].mismatch_count++;
    byPeriod[k].total_itc_at_risk += parseFloat(r.itc_at_risk) || 0;
    if (r.risk_label === 'CRITICAL') byPeriod[k].critical_count++;
    if (r.risk_label === 'HIGH') byPeriod[k].high_count++;
  });
  return Object.values(byPeriod).map(p => ({ ...p, total_itc_at_risk: Math.round(p.total_itc_at_risk * 100) / 100 }))
    .sort((a, b) => String(a.filing_period).localeCompare(String(b.filing_period)));
}

function summarizeVendors(rows) {
  const byVendor = {};
  rows.forEach(r => {
    const k = r.vendor_gstin;
    if (!k) return;
    if (!byVendor[k]) {
      byVendor[k] = {
        vendor_gstin: k, vendor_name: r.vendor_name || k, total_invoices: 0, clean_matches: 0,
        missing_in_2b: 0, amount_mismatches: 0, timing_differences: 0, duplicate_claims: 0, total_itc_at_risk: 0,
      };
    }
    const v = byVendor[k];
    v.total_invoices++;
    if (r.mismatch_type === 'CLEAN_MATCH') v.clean_matches++;
    else if (r.mismatch_type === 'MISSING_IN_2B') v.missing_in_2b++;
    else if (r.mismatch_type === 'AMOUNT_MISMATCH') v.amount_mismatches++;
    else if (r.mismatch_type === 'TIMING_DIFFERENCE') v.timing_differences++;
    else if (r.mismatch_type === 'DUPLICATE_CLAIM') v.duplicate_claims++;
    v.total_itc_at_risk += parseFloat(r.itc_at_risk) || 0;
  });
  return Object.values(byVendor).map(v => ({
    ...v,
    total_itc_at_risk: Math.round(v.total_itc_at_risk * 100) / 100,
    match_rate: v.total_invoices > 0 ? Math.round((v.clean_matches / v.total_invoices) * 1000) / 10 : 0,
  })).sort((a, b) => b.total_itc_at_risk - a.total_itc_at_risk || a.vendor_gstin.localeCompare(b.vendor_gstin));
}

function filterLocalRows(rows, { risk_label, mismatch_type, search, exclude_clean, type }) {
  return rows.filter(row => row.risk_label &&
    (!risk_label || row.risk_label === risk_label) &&
    (!mismatch_type || row.mismatch_type === mismatch_type) &&
    (!(exclude_clean || type === 'detailed') || row.mismatch_type !== 'CLEAN_MATCH') &&
    (!search || [row.invoice_number, row.vendor_gstin, row.vendor_name].some(value => value?.toLowerCase().includes(search))))
    .sort((a, b) => RISK_ORDER.indexOf(a.risk_label) - RISK_ORDER.indexOf(b.risk_label) ||
      b.itc_at_risk - a.itc_at_risk || a.reconciliation_id.localeCompare(b.reconciliation_id));
}

function withExplanation(row) {
  const content = buildContent(row, 'explanation', 'en');
  return {
    ...row,
    explanation: content.template.text,
    explanation_source: content.template.source,
    recommended_action: content.next_step,
  };
}

function createReconciliationService({ config, imports, sandbox, getArchivedEvidence, ai }) {
  const { project, dataset, credentials, tableName, rankedView } = config.bigquery;
  const scope = 'client_gstin IN UNNEST(@authorized_clients)';
  const paramsFor = (req, extra = {}) => ({ authorized_clients: req.auth.clients, ...extra });
  const fixtures = (req, rows) => rows.filter(row => req.auth.clients.includes(row.client_gstin) &&
    (!req.inputs?.client_gstin || row.client_gstin === req.inputs.client_gstin));
  const isBigQueryConfigured = Boolean(project) && !demoMode() && !sandbox && !(isVercel() && !credentials);

  let bigqueryClientInstance = null;
  function getBigQueryClient() {
    if (!project || demoMode() || sandbox) return null;
    if (bigqueryClientInstance) return bigqueryClientInstance;
    if (!credentials && isVercel()) return null;
    try {
      const { BigQuery } = require('@google-cloud/bigquery');
      const options = { projectId: project };
      if (credentials) options.credentials = JSON.parse(credentials);
      bigqueryClientInstance = new BigQuery(options);
      return bigqueryClientInstance;
    } catch {
      console.warn('BigQuery init failed:');
      return null;
    }
  }

  function readQuery(client, options) {
    return client.query({ maximumBytesBilled: '1073741824', jobTimeoutMs: 15000, ...options });
  }

  let bqReadyProbe;
  async function checkBigQueryReady() {
    if (!isBigQueryConfigured) return false;
    if (!bqReadyProbe || bqReadyProbe.expires <= Date.now()) {
      bqReadyProbe = {
        expires: Date.now() + 300_000,
        promise: (async () => {
          let timer;
          try {
            const bq = getBigQueryClient();
            if (!bq) return false;
            const [rows] = await Promise.race([
              readQuery(bq, {
                query: `SELECT table_name FROM \`${project}.${dataset}.INFORMATION_SCHEMA.TABLES\` WHERE table_name = 'reconciliation_risk_ranked' LIMIT 1`,
                jobTimeoutMs: 7500,
              }),
              new Promise((_, reject) => { timer = setTimeout(reject, 8000); }),
            ]);
            return Array.isArray(rows) && rows.length > 0;
          } catch {
            return false;
          } finally {
            clearTimeout(timer);
          }
        })(),
      };
    }
    return bqReadyProbe.promise;
  }

  const clientRegistry = createClientRegistryStore({
    dataDir: config.dirs.dataDir,
    getBigQueryClient,
    readQuery,
    tableName,
    scope,
    paramsFor,
    fixtures,
  });

  function reconciliationFilter(req) {
    const { client_gstin, risk_label, mismatch_type, search, exclude_clean, type } = req.inputs;
    const filters = [scope];
    const params = paramsFor(req);
    for (const [column, value] of Object.entries({ client_gstin, risk_label, mismatch_type })) {
      if (!value) continue;
      filters.push(`${column} = @${column}`);
      params[column] = value;
    }
    if (exclude_clean || type === 'detailed') filters.push("mismatch_type != 'CLEAN_MATCH'");
    if (search) {
      filters.push('(STRPOS(LOWER(invoice_number), @search) > 0 OR STRPOS(LOWER(vendor_name), @search) > 0 OR STRPOS(LOWER(vendor_gstin), @search) > 0)');
      params.search = search;
    }
    return { where: `WHERE ${filters.join(' AND ')}`, params };
  }

  async function findInvoice(req, reconciliation_id, { localOnly = false, includeQuality = false, includeArchived = false } = {}) {
    if (demoMode()) return fixtures(req, MOCK_RECONCILIATION).find(row => row.reconciliation_id === reconciliation_id);
    const local = imports.findLocalRow(req, reconciliation_id, { includeQuality });
    if (local) return local;
    if (includeArchived && getArchivedEvidence) {
      const archived = getArchivedEvidence(req, reconciliation_id);
      if (archived) return archived;
    }
    if (localOnly) return null;
    const bq = getBigQueryClient();
    if (!bq) throw new Error('BigQuery is not configured.');
    const [rows] = await readQuery(bq, {
      query: `SELECT ${columns('reconciliation_risk_ranked')} FROM ${rankedView} WHERE reconciliation_id = @reconciliation_id AND ${scope} LIMIT 2`,
      params: paramsFor(req, { reconciliation_id }),
    });
    if (rows.length > 1) throw new Error('Reconciliation ID is not unique.');
    if (rows.length) return req.auth.clients.includes(rows[0].client_gstin) ? formatBqRow(rows[0]) : null;
    if (!includeQuality) return null;
    const [quality] = await readQuery(bq, {
      query: `SELECT ${columns('reconciliation_risk_ranked')}, flag_type FROM ${tableName('reconciliation_matches')}
        WHERE reconciliation_id = @reconciliation_id AND ${scope} AND flag_type = 'UNKNOWN_AMOUNT' LIMIT 2`,
      params: paramsFor(req, { reconciliation_id }),
    });
    if (quality.length > 1) throw new Error('Reconciliation ID is not unique.');
    return quality.length && req.auth.clients.includes(quality[0].client_gstin) ? formatBqRow(quality[0]) : null;
  }

  async function hasStatement(req, invoice, period) {
    if (!period || !req.auth.clients.includes(invoice.client_gstin)) return false;
    if (invoice.data_source === 'imported_locally') return invoice.local_filing_period === period && Boolean(invoice.statement_import_id);
    const bq = getBigQueryClient();
    if (!bq) throw new Error('BigQuery is not configured.');
    const [rows] = await readQuery(bq, {
      query: `SELECT 1 FROM ${tableName('gstr2b_raw')}
        WHERE UPPER(TRIM(recipient_gstin)) = @client AND filing_period = @period LIMIT 1`,
      params: { client: invoice.client_gstin, period },
    });
    return rows.length > 0;
  }

  function localAnalyticsRows(req) {
    const rows = imports.completedRows(req);
    if (rows === null) return null;
    return fixtures(req, rows.filter(r => r.risk_label));
  }

  return {
    project,
    isBigQueryConfigured,
    scope,
    ORDER,
    columns,
    tableName,
    rankedView,
    paramsFor,
    fixtures,
    ai,
    getBigQueryClient,
    readQuery,
    checkBigQueryReady,
    reconciliationFilter,
    filterLocalRows,
    withExplanation,
    formatBqRow,
    normalizeClientRow,
    summarizeClients,
    summarizeByClient,
    summarizeTrend,
    summarizeVendors,
    localAnalyticsRows,
    findInvoice,
    hasStatement,
    clientRegistry,
    MOCK_CLIENTS,
    MOCK_RECONCILIATION,
    MOCK_DATA_QUALITY_FLAGS,
    unavailable,
  };
}

module.exports = { createReconciliationService };
