const VENDOR_CASES = new Set(['MISSING_IN_2B', 'AMOUNT_MISMATCH', 'TIMING_DIFFERENCE']);
const TYPES = new Set([...VENDOR_CASES, 'DUPLICATE_CLAIM', 'MISSING_IN_REGISTER', 'CLEAN_MATCH']);
const GROUPING = new Intl.NumberFormat('en-IN');
const SCALE = 1_000_000_000n;
const PAISE = 10_000_000n;

function cleanIdentity(value, invoice = false) {
  if (typeof value !== 'string') return null;
  const text = value.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/\p{Cc}/gu, ' ').replace(/\s+/g, ' ').trim();
  if (!text || text.length > (invoice ? 100 : 150) ||
      /\b(?:ignore\s+(?:previous|prior|all|instructions?)|disregard\s+(?:previous|prior|all|instructions?)|override\s+(?:previous|prior|instructions?)|jailbreak|system\s+prompt|act\s+as\b|new\s+task\b|respond\s+with\b|forget\s+(?:everything|previous|prior)\b|pretend\s+to\b)/i.test(text) ||
      /(?:^|\s)(?:system|assistant|developer|user)\s*:/i.test(text) || /https?:/i.test(text)) return null;
  const allowed = invoice ? /^[\p{L}\p{M}\p{N} ./_#'&-]+$/u : /^[\p{L}\p{M}\p{N} .,'’&()/-]+$/u;
  return allowed.test(text) ? text : null;
}

function atomicAmount(value) {
  if (value == null || (typeof value !== 'string' && typeof value !== 'number')) return null;
  const match = /^([+-]?)(\d{1,30})(?:\.(\d{1,9}))?$/.exec(String(value).trim());
  if (!match) return null;
  const [, sign, integer, fraction = ''] = match;
  const amount = BigInt(integer) * SCALE + BigInt(fraction.padEnd(9, '0'));
  return sign === '-' ? -amount : amount;
}

function formatAmount(value) {
  if (value === null) return null;
  const magnitude = value < 0n ? -value : value;
  const rounded = (magnitude + PAISE / 2n) / PAISE;
  const sign = value < 0n && rounded !== 0n ? '-' : '';
  return `${sign}₹${GROUPING.format(rounded / 100n)}.${String(rounded % 100n).padStart(2, '0')}`;
}

function findings(type, invoice, amounts, period, lang) {
  const { pr_amount, gstr2b_amount, itc_at_risk, itc_difference } = amounts;
  if (lang === 'hi') {
    const identity = invoice ? `इनवॉइस ${invoice}` : 'इस इनवॉइस';
    return ({
      MISSING_IN_2B: `${identity} का रिकॉर्ड GSTR-2B में नहीं मिला।${itc_at_risk ? ` जोखिम में ITC ${itc_at_risk} है।` : ''}`,
      AMOUNT_MISMATCH: `${identity} की रकम मिलान की सीमा से बाहर है।${pr_amount ? ` खरीद रजिस्टर का ITC ${pr_amount} है।` : ''}${gstr2b_amount ? ` GSTR-2B में उपलब्ध ITC ${gstr2b_amount} है।` : ''}${itc_difference ? ` ITC में अंतर ${itc_difference} है।` : ''}`,
      TIMING_DIFFERENCE: `${identity} की रकम तय सीमा के अंदर मेल खाती है, पर GSTR-2B की अवधि अलग है।${period ? ` दर्ज अवधि ${period} है।` : ''}`,
      DUPLICATE_CLAIM: `${identity} खरीद रजिस्टर में अतिरिक्त बार दर्ज है।${itc_at_risk ? ` इस अतिरिक्त दावे पर जोखिम में ITC ${itc_at_risk} है।` : ''}`,
      MISSING_IN_REGISTER: `${identity} GSTR-2B में है लेकिन खरीद रजिस्टर में नहीं मिला।`,
      CLEAN_MATCH: `${identity} में मिलान की कोई विसंगति नहीं मिली।`,
    })[type] || 'इस रिकॉर्ड के मिलान की समीक्षा करें।';
  }
  const identity = invoice ? `Invoice ${invoice}` : 'This invoice';
  return ({
    MISSING_IN_2B: `${identity} has no matching GSTR-2B entry.${itc_at_risk ? ` ITC at risk is ${itc_at_risk}.` : ''}`,
    AMOUNT_MISMATCH: `${identity} exceeds the reconciliation tolerance.${pr_amount ? ` Purchase Register ITC is ${pr_amount}.` : ''}${gstr2b_amount ? ` GSTR-2B available ITC is ${gstr2b_amount}.` : ''}${itc_difference ? ` The ITC difference is ${itc_difference}.` : ''}`,
    TIMING_DIFFERENCE: `${identity} matches within tolerance and appears in a different GSTR-2B period.${period ? ` The reported period is ${period}.` : ''}`,
    DUPLICATE_CLAIM: `${identity} is an extra claim in the Purchase Register.${itc_at_risk ? ` ITC at risk on the extra claim is ${itc_at_risk}.` : ''}`,
    MISSING_IN_REGISTER: `${identity} appears in GSTR-2B and is missing from the Purchase Register.`,
    CLEAN_MATCH: `${identity} has no reconciliation discrepancy.`,
  })[type] || 'Review this reconciliation record.';
}

function nextStep(type, audience, lang) {
  const vendor = audience === 'vendor';
  if (lang === 'hi') {
    return ({
      MISSING_IN_2B: vendor ? 'कृपया पुष्टि करें कि इनवॉइस किस रिटर्न अवधि में दर्ज किया गया है।' : 'आपूर्तिकर्ता से रिटर्न की अवधि की पुष्टि लें और अगले विवरण में इनवॉइस फिर जाँचें।',
      AMOUNT_MISMATCH: vendor ? 'कृपया इनवॉइस की प्रति और रिटर्न में दर्ज रकम की पुष्टि दें, ताकि अंतर की जाँच हो सके।' : 'जारी किए गए इनवॉइस और दर्ज रकम की तुलना करें और पुष्टि होने पर उचित रिकॉर्ड सुधारें।',
      TIMING_DIFFERENCE: vendor ? 'कृपया इनवॉइस दर्ज करने की अवधि की पुष्टि करें।' : 'इनवॉइस और रिटर्न की अवधि की पुष्टि करें और इस समय अंतर को दर्ज करें।',
      DUPLICATE_CLAIM: 'खरीद रजिस्टर की अतिरिक्त प्रविष्टि की जाँच करें और पुष्टि होने पर अपनी पुस्तकों में सुधार करें।',
      MISSING_IN_REGISTER: 'इनवॉइस को अपनी पुस्तकों से मिलाएँ और पुष्टि होने पर खरीद रजिस्टर में दर्ज करें।',
      CLEAN_MATCH: 'मिलान के लिए कोई कार्रवाई आवश्यक नहीं है।',
    })[type] || 'मूल दस्तावेज़ देखकर उचित कार्रवाई तय करें।';
  }
  return ({
    MISSING_IN_2B: vendor ? 'Please confirm whether this invoice was reported and share the filing period.' : 'Confirm the filing period with the supplier and check the next available statement for the invoice.',
    AMOUNT_MISMATCH: vendor ? 'Please share the issued invoice and confirm the amounts reported so that we can identify the difference.' : 'Compare the issued invoice and reported amounts, then correct the relevant record once the difference is confirmed.',
    TIMING_DIFFERENCE: vendor ? 'Please confirm the filing period in which this invoice was reported.' : 'Confirm the invoice and return periods and record the timing difference.',
    DUPLICATE_CLAIM: 'Review the extra Purchase Register entry and correct the duplicate in your own books after confirming it.',
    MISSING_IN_REGISTER: 'Check the invoice against your own books and add it to the Purchase Register after verifying it.',
    CLEAN_MATCH: 'No reconciliation action is required.',
  })[type] || 'Review the source documents before deciding on a correction.';
}

function buildContent(record, requestedType, lang) {
  const type = TYPES.has(record.mismatch_type) ? record.mismatch_type : 'UNKNOWN';
  const audience = requestedType !== 'vendor' ? requestedType : VENDOR_CASES.has(type) ? 'vendor' : 'internal';
  const invoice = cleanIdentity(record.invoice_number, true);
  const vendor = cleanIdentity(record.vendor_name);
  const client = cleanIdentity(record.client_name);
  const pr = atomicAmount(record.pr_total_itc_claimed ?? record.purchase_register_amount);
  const statement = atomicAmount(record.b_itc_available ?? record.gstr2b_amount);
  const delta = pr !== null && statement !== null ? pr - statement : null;
  const period = typeof record.filing_period === 'string' && /^[0-9]{4}-(0[1-9]|1[0-2])$/.test(record.filing_period)
    ? record.filing_period : null;
  const amounts = {
    pr_amount: formatAmount(pr),
    gstr2b_amount: formatAmount(statement),
    itc_at_risk: formatAmount(atomicAmount(record.itc_at_risk)),
    itc_variance: formatAmount(delta),
    itc_difference: formatAmount(delta === null ? null : delta < 0n ? -delta : delta),
  };
  const finding = findings(type, invoice, amounts, period, lang);
  const next_step = nextStep(type, audience, lang);
  const slots = Object.fromEntries(Object.entries({
    finding, next_step, invoice_number: invoice, vendor_name: vendor, client_name: client, filing_period: period, ...amounts,
  }).filter(([, value]) => value !== null));
  const greeting = audience === 'internal'
    ? (lang === 'hi' ? 'आंतरिक समीक्षा' : 'Internal review')
    : lang === 'hi'
      ? `प्रिय ${(audience === 'client' ? client : vendor) || 'टीम'},`
      : `Dear ${(audience === 'client' ? client : vendor) || 'Team'},`;
  const text = requestedType === 'explanation' ? finding :
    `${greeting}\n\n${finding}\n\n${next_step}\n\n${lang === 'hi' ? 'सादर,\nऑडिट टीम' : 'Regards,\nAudit Team'}`;
  return { type, audience, next_step, slots, template: { text, source: 'template' } };
}

module.exports = { buildContent, cleanIdentity };
