const http = require('node:http');
const { once } = require('node:events');

const MODEL = 'synthetic-eval:latest';
const SCENARIOS = ['five-step', 'bad-reply', 'timeout', 'forbidden-tool', 'mid-loop-failure'];

async function startFakeOllama() {
  let caseIndex = -1;
  let stage = 0;
  let expected;
  const server = http.createServer(async (req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url === '/api/tags') {
      return res.end(JSON.stringify({ models: [{ name: MODEL }] }));
    }
    if (req.method !== 'POST' || req.url !== '/api/chat') {
      res.writeHead(404).end();
      return;
    }
    try {
      const bytes = [];
      for await (const chunk of req) bytes.push(chunk);
      const message = JSON.parse(Buffer.concat(bytes).toString('utf8'));
      if (message.format) {
        const prompt = JSON.parse(message.messages.at(-1).content);
        return res.end(JSON.stringify({ message: { content: JSON.stringify({ text: prompt.required.join('\n') }) } }));
      }
      const step = stage++;
      if (caseIndex === 2 && step === 0) return; // Exercise actual cancellation of an outstanding loopback request.
      if (caseIndex === 1 || caseIndex === 4 && step === 1) {
        return res.end(JSON.stringify({ message: { tool_calls: [] } }));
      }
      const names = message.tools.map(tool => tool.function.name);
      const evidence = ['inspect_statement', 'compare_invoice', 'inspect_outreach', 'get_case_summary',
        'get_vendor_history', 'get_prior_period_status'].find(name => names.includes(name));
      const name = caseIndex === 3 && step === 0 ? 'send_email'
        : step < 4 && evidence ? evidence : 'propose_next_action';
      const args = name === 'propose_next_action' ? { action: expected } : {};
      return res.end(JSON.stringify({ message: { tool_calls: [{ function: { name, arguments: args } }] } }));
    } catch {
      res.writeHead(400).end();
    }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const env = {
    FINAGENT_OLLAMA_URL: 'http://127.0.0.1:' + server.address().port,
    FINAGENT_OLLAMA_MODEL: MODEL,
    FINAGENT_OLLAMA_PLAN_STEP_MS: '1000',
    FINAGENT_OLLAMA_PLAN_TOTAL_MS: '5000',
  };
  return {
    env,
    begin(record) {
      caseIndex++;
      stage = 0;
      expected = record.expectedAction;
      return SCENARIOS[caseIndex] ?? 'reference';
    },
    close: () => new Promise(resolve => { server.close(resolve); server.closeAllConnections(); }),
  };
}

module.exports = { MODEL, startFakeOllama };
