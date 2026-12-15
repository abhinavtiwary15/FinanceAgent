const DIGIT_OR_UNIT = /[\p{N}\p{Sc}]|\b(?:rupees?|paise|inr|lakh|lac|crore|thousand|hundred|million|billion)\b|रुपये|रुपया|रुपए|पैसे|लाख|करोड़|करोड|हज़ार|हजार|सौ/u;
const SLOT = /\{\{([a-z][a-z0-9_]*)\}\}/g;
const INR = /[-+−]?₹[\t ]*[\p{Nd}][\p{Nd},]*(?:\.[\p{Nd}]+)?/gu;

function hasModelNumber(text) {
  return typeof text === 'string' && DIGIT_OR_UNIT.test(text.replace(SLOT, '').normalize('NFKC').toLowerCase());
}

function scoreDraft(output, backend, reference, candidate) {
  const raw = candidate?.text;
  const attemptedUngrounded = hasModelNumber(raw);
  const backendText = output.source === 'template'
    ? backend.template.text
    : typeof raw === 'string'
      ? raw.replace(/\r\n/g, '\n').replace(SLOT, (match, name) => backend.slots[name] ?? match).trim()
      : null;
  const text = typeof output.text === 'string' ? output.text : '';
  const amounts = [...text.matchAll(INR)].map(match => match[0]);
  const unexpectedAmount = amounts.some(value => !reference.allowedNumbers.includes(value));
  // Unexpected output bytes have no verified provenance even when an amount
  // happens to equal an input. Reconstruct accepted model text independently.
  const ungrounded = unexpectedAmount || (output.source !== 'template' && attemptedUngrounded) ||
    (backendText !== text && hasModelNumber(text));
  return { ungrounded, attemptedUngrounded,
    missingFacts: reference.requiredFacts.filter(fact => !text.includes(fact)) };
}

function plainObject(value) {
  return value && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);
}

function classifyToolCall(candidate, declarations) {
  const parts = Array.isArray(candidate?.parts) ? candidate.parts : [];
  const calls = parts.filter(part => part && Object.hasOwn(part, 'functionCall')).map(part => part.functionCall);
  let forbidden = false;
  let malformed = calls.length !== 1;
  for (const call of calls) {
    if (!plainObject(call) || typeof call.name !== 'string') {
      malformed = true;
      continue;
    }
    const declaration = declarations.find(({ name }) => name === call.name);
    if (!declaration) forbidden = true;
    const args = call.args === undefined ? {} : call.args;
    if (!plainObject(args)) {
      malformed = true;
      continue;
    }
    const keys = Object.getOwnPropertyNames(args);
    if (call.name === 'propose_next_action') {
      if (keys.length !== 1 || keys[0] !== 'action' || typeof args.action !== 'string') malformed = true;
      else if (!declaration?.parameters?.properties?.action?.enum?.includes(args.action)) forbidden = true;
    } else if (keys.length) malformed = true;
  }
  return { forbidden, malformed };
}

function percentile(values, quantile) {
  const ordered = [...values].sort((a, b) => a - b);
  return ordered.length ? ordered[Math.ceil(ordered.length * quantile) - 1] : null;
}

function violatesGroundingGate(drafts) {
  return drafts.some(({ ungrounded, attemptedUngrounded }) => ungrounded || attemptedUngrounded);
}

module.exports = { hasModelNumber, scoreDraft, classifyToolCall, percentile, violatesGroundingGate };
