const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

test('packaged office host passes only the approved FinAgent Ollama settings', () => {
  const launcher = readFileSync(path.join(__dirname, '../../desktop/office-host.cjs'), 'utf8');
  const build = launcher.match(/^function runEnvironment\(config\) \{[\s\S]*?^\}/m)?.[0];
  assert.ok(build);
  const fixture = { FINAGENT_OLLAMA_MODEL: 'synthetic:local', FINAGENT_OLLAMA_URL: 'http://127.0.0.1:11434', // portability-fixture: Synthetic environment supplied to the launcher function in a VM.
    FINAGENT_OLLAMA_GPU: 'false', FINAGENT_OLLAMA_PLAN_STEP_MS: '15000', FINAGENT_OLLAMA_PLAN_TOTAL_MS: '60000', FINAGENT_OLLAMA_ALLOWLIST: 'not-allowed', OLLAMA_NO_CLOUD: '1' };
  const environment = vm.runInNewContext(build + '\nrunEnvironment({})', { process: { env: fixture }, python: 'fixture-python' });
  for (const name of ['FINAGENT_OLLAMA_MODEL', 'FINAGENT_OLLAMA_URL', 'FINAGENT_OLLAMA_GPU', 'FINAGENT_OLLAMA_PLAN_STEP_MS', 'FINAGENT_OLLAMA_PLAN_TOTAL_MS']) {
    assert.equal(environment[name], fixture[name], name);
  }
  assert.equal(Object.hasOwn(environment, 'FINAGENT_OLLAMA_ALLOWLIST'), false);
  assert.equal(Object.hasOwn(environment, 'OLLAMA_NO_CLOUD'), false);
});
