const OPEN_DEMO_TENANT = 'public-demo';
const OPEN_DEMO_BANNER = 'Public demo. Synthetic data only. Do not upload real client records.';
const OPEN_DEMO_UPLOAD_MAX_BYTES = 1 * 1024 * 1024;
const OPEN_DEMO_STAGE_TTL_MS = 30 * 60 * 1000;

const SEEDED_CSV_CLIENTS = [
  '07FTCJJ3204D7Z5',
  '09LVEJR7606R4ZA',
  '09TLPJZ1478E3ZR',
  '09VQWPS0220H2ZO',
  '19LMSRZ0438H4ZC',
  '24ZYTRS3638O2ZF',
  '27GOCTV9516R3ZG',
  '27OSSKL2871N6ZH',
  '29AHFTR8040G4ZW',
  '29FYWIR3942H9ZY',
  '29HEASS9751U5ZW',
  '29KPMGO9618Y5ZL',
  '29WBBWK9550C7ZX',
  '32DEMWB8806R1Z5',
  '32EHZPO7055Q3Z3',
  '32JZQOR8720K7ZH',
  '33BAOPA7000K2ZW',
  '33DTOUN0309Z5ZF',
  '33EMFKB3927O5ZR',
  '33HMOSW5244D2ZR',
];

const FIXTURE_CLIENTS = [
  '29AAAAA0000A1Z5',
  '27BBBBB1111B1Z4',
  '09CCCCC2222C1Z3',
];

const OPEN_DEMO_CLIENTS = [...new Set([...SEEDED_CSV_CLIENTS, ...FIXTURE_CLIENTS])].sort();

const OPEN_DEMO_USER = Object.freeze({
  tenant: OPEN_DEMO_TENANT,
  user_id: 'judge',
  case_role: 'ca',
  admin: false,
  clients: Object.freeze([...OPEN_DEMO_CLIENTS]),
});

function isOpenAuthMode(mode = process.env.AUTH_MODE) {
  const normalized = typeof mode === 'string' ? mode.trim().toLowerCase() : '';
  if (!normalized || normalized === 'token') return false;
  if (normalized === 'open') return true;
  throw new Error('AUTH_MODE must be "token" or "open".');
}

function createSimulatedMailbox(tenant = OPEN_DEMO_TENANT) {
  let count = 0;
  return {
    simulated: true,
    allows: (firm, address) => firm === tenant && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(address || ''),
    async send(job) {
      count += 1;
      return { id: `sim-${job.kind}-${count}`, threadId: `sim-thread-${job.case_id || count}` };
    },
    async findReply() {
      return null;
    },
  };
}

const DEMO_TOOL_ORDER = [
  'inspect_outreach',
  'inspect_statement',
  'compare_invoice',
  'get_vendor_history',
  'get_case_summary',
  'get_prior_period_status',
];

async function chooseScriptedDemoTool(allowed) {
  const nextRead = DEMO_TOOL_ORDER.find(name => allowed.includes(name));
  if (nextRead) {
    return { role: 'model', parts: [{ functionCall: { name: nextRead, args: {} } }] };
  }
  const terminal = allowed.find(name => name !== 'propose_next_action' && !DEMO_TOOL_ORDER.includes(name));
  if (allowed.includes('propose_next_action') && terminal) {
    return { role: 'model', parts: [{ functionCall: { name: 'propose_next_action', args: { action: terminal } } }] };
  }
  return { role: 'model', parts: [{ functionCall: { name: allowed[0], args: {} } }] };
}

module.exports = {
  OPEN_DEMO_TENANT,
  OPEN_DEMO_BANNER,
  OPEN_DEMO_UPLOAD_MAX_BYTES,
  OPEN_DEMO_STAGE_TTL_MS,
  SEEDED_CSV_CLIENTS,
  FIXTURE_CLIENTS,
  OPEN_DEMO_CLIENTS,
  OPEN_DEMO_USER,
  isOpenAuthMode,
  createSimulatedMailbox,
  chooseScriptedDemoTool,
};
