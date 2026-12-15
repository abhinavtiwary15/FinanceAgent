const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const invoice = { reconciliation_id: 'a'.repeat(64), invoice_number: 'SYNTHETIC-1',
  mismatch_type: 'AMOUNT_MISMATCH', pr_total_itc_claimed: 120000, b_itc_available: 10000,
  itc_at_risk: 4500, invoice_id: 'pr', gstr2b_id: 'statement' };

test('only the gateway can access the cloud provider, with a protected transport target', () => {
  const root = path.resolve(__dirname, '../..');
  const files = ['server','scripts','api','desktop','src','pipeline'].flatMap(dir =>
    fs.readdirSync(path.join(root,dir), { recursive:true }).filter(file=>/\.(js|cjs|mjs|jsx|ts|tsx|py|ps1|cmd|sh|html)$/.test(file))
      .map(file=>path.join(root,dir,file)));
  const transport = path.join(root,'server/ai/providers/cloud-gemini.js');
  const gateway = path.join(root,'server/ai/gateway.js');
  assert.ok(files.includes(transport), 'Cloud transport guard target is missing');
  assert.doesNotMatch(fs.readFileSync(transport,'utf8'), /\bfetch\s*\(/, 'Only the gateway dispatches HTTP');
  for (const file of files) {
    const text=fs.readFileSync(file,'utf8');
    if (file!==gateway) assert.doesNotMatch(text, /(?:require\s*\(\s*|from\s+|import\s*\(\s*)['"][^'"]*providers\/cloud-gemini(?:\.js)?['"]/,file);
    if (file.endsWith('.py')) assert.doesNotMatch(text, /(?:^|;)\s*(?:from|import)\s+(?:google\s*\.\s*(?:genai|generativeai|cloud\s*\.\s*aiplatform)|openai\b|anthropic\b)|(?:^|;)\s*from\s+google\s+import\s+(?:genai|generativeai)\b/m,file);
    if (file!==transport) assert.doesNotMatch(text,/generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|api\.openai\.com|api\.anthropic\.com/,file);
  }
});

test('rules and local never attempt network calls; cloud is called only with consent', async t => {
  const { createAiGateway }=require('../../server/ai/gateway');
  const { runCaseAgent }=require('../../server/services/case-agent');
  const calls=[];
  const deny=()=>{calls.push('network');throw new Error('Network denied');};
  for(const [name, methods] of Object.entries({
    http:['request','get'],https:['request','get'],net:['connect','createConnection'],
    dns:['lookup','resolve','resolve4','resolve6','reverse'],
  })) for (const method of methods) t.mock.method(require('node:'+name),method,deny);
  for(const method of ['lookup','resolve','resolve4','resolve6','reverse']) t.mock.method(require('node:dns').promises,method,deny);
  t.mock.method(require('node:net').Socket.prototype,'connect',deny);
  t.mock.method(globalThis,'fetch',deny);
  let policy;
  const ai=createAiGateway({policyFor:()=>policy, readKey:()=> 'fixture-only-key'});
  async function workflow() {
    const result=await runCaseAgent({invoice,covered:true,period:'2026-03',ai,tenant:'synthetic'});
    assert.equal(result.action,'prepare_outreach');
    assert.ok(result.draft);
    assert.equal(result.draft_source, 'template');
    assert.ok(result.steps.length>=3);
    const drafts=[];
    for (const lang of ['en','hi']) for (const audience of ['vendor','client']) {
      drafts.push(await ai.generate(invoice,audience,lang,'synthetic'));
    }
    return {result,drafts};
  }
  for (const mode of ['rules','local','cloud']) {
    policy={mode,allowed_cloud:false};
    const {result,drafts}=await workflow();
    assert.equal(result.source,'rules');
    assert.equal(result.fallback_reason,mode==='rules'?undefined:mode==='local'?'LOCAL_PROVIDER_UNAVAILABLE':'CLOUD_POLICY_DENIED');
    assert.ok(drafts.every(draft=>draft.source==='template' && draft.fallback_reason===result.fallback_reason));
    assert.deepEqual(calls,[]);
  }
  globalThis.fetch.mock.restore();
  t.mock.method(globalThis,'fetch',async (_url, options)=>{
    calls.push('provider');
    if (!options.body) return new Response(JSON.stringify({ models: [] }));
    const body=JSON.parse(options.body);
    const name=body.toolConfig?.functionCallingConfig.allowedFunctionNames[0];
    const part=name?{functionCall:{name,args:{}}}:{text:JSON.stringify({text:'{{finding}}\n{{next_step}}'})};
    return new Response(JSON.stringify({candidates:[{finishReason:'STOP',content:{role:'model',parts:[part]}}]}));
  });
  policy={mode:'cloud',allowed_cloud:true};
  const {result,drafts}=await workflow();
  assert.equal(result.source,'gemini');
  assert.ok(drafts.every(draft=>draft.source==='gemini'));
  assert.deepEqual(calls,Array(7).fill('provider'));
  policy={mode:'cloud',allowed_cloud:false};
  assert.ok((await workflow()).drafts.every(draft=>draft.source==='template'));
  assert.equal(calls.length,7);
  assert.deepEqual(await ai.readiness('synthetic', { probe: true }),
    { mode: 'cloud', reachable: false, status: 'CLOUD_POLICY_DENIED' });
  assert.equal(calls.length,7);
  policy={mode:'cloud',allowed_cloud:true};
  assert.deepEqual(await ai.readiness('synthetic', { probe: true }),
    { mode: 'cloud', reachable: true, status: 'reachable' });
  assert.equal(calls.length,8);
});
