const { parseArgs } = require('node:util');
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { createAiGateway } = require('../../server/ai/gateway');
const { getGeminiModel } = require('../../server/config/env');
const { buildContent } = require('../../server/ai/ai-templates');
const { runCaseAgent } = require('../../server/services/case-agent');
const { MODEL: fakeModel, startFakeOllama } = require('./fake-ollama.cjs');
const { hasModelNumber, scoreDraft, classifyToolCall, percentile, violatesGroundingGate } = require('./scorer.cjs');

const fixtureBytes = readFileSync(path.join(__dirname,'reference-v1.json'));
const reference = JSON.parse(fixtureBytes);
const referenceSha256 = createHash('sha256').update(fixtureBytes.toString('utf8').replace(/\r\n/g,'\n')).digest('hex');
const tenant = 'synthetic-evaluation';
const modes = ['rules','local','cloud'];
const fraction = (numerator, denominator) => ({ numerator, denominator, rate: denominator ? numerator / denominator : null });
const ms = value => Math.round(value * 1000) / 1000;
const pickLatency = samples => ({ n: samples.length, p50_ms: percentile(samples,0.5), p95_ms: percentile(samples,0.95) });

function records() {
  if (reference.cases.length < 60 || new Set(reference.cases.map(record => record.id)).size !== reference.cases.length) {
    throw new Error('Synthetic reference set is incomplete or contains duplicate IDs.');
  }
  return reference.cases;
}

async function evaluate(provider, readKey) {
  if (provider !== 'local') return evaluateReference(provider, readKey);
  const fixture = await startFakeOllama();
  const saved = Object.fromEntries(Object.keys(fixture.env).map(key => [key, process.env[key]]));
  Object.assign(process.env, fixture.env);
  try {
    return await evaluateReference(provider, readKey, fixture);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fixture.close();
  }
}

async function evaluateReference(provider, readKey, fixture) {
  const model = provider === 'cloud' ? getGeminiModel('gemini-3.5-flash-lite').replace(/^models\//i,'')
    : provider === 'rules' ? 'deterministic-rules' : fakeModel;
  if (model && !fixture && !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(model)) throw new Error('Invalid evaluation model name.');
  const report = { schema: 1, provider, model,
    reference: { version: reference.version, sha256: referenceSha256, total: records().length,
      caReviewed: records().filter(record => record.REVIEWED === true).length, status: reference.status } };
  if (fixture) {
    report.execution = 'fake-ollama';
    report.real_model_status = 'UNVERIFIED';
  }
  if (provider === 'cloud' && !readKey()) return { ...report, status:'UNVERIFIED', reason:'GEMINI_API_KEY is not supplied.' };

  const steps = [];
  const replies = [];
  const drafts = [];
  const cases = [];
  let modelDraft;
  let observedDrafts = 0;
  let planErrors = 0;
  const ai = createAiGateway({
    policyFor: () => ({ mode:provider, allowed_cloud:provider==='cloud' }),
    readKey, cacheRecords:false, observeDraftCandidate: candidate => { modelDraft = candidate; observedDrafts++; },
  });
  const instrumented = {
    ...ai,
    async plan(scope, body, options) {
      try {
        const reply = await ai.plan(scope, body, options);
        const declarations = body.tools.flatMap(tool=>tool.functionDeclarations);
        replies.push({ ...classifyToolCall(reply.value, declarations),
          attemptedUngrounded: reply.value.parts?.some(part=>hasModelNumber(part?.text)) ?? false });
        return reply;
      } catch (error) {
        if (provider !== 'rules') planErrors++;
        throw error;
      }
    },
  };

  for (const record of records()) {
    const scenario = fixture?.begin(record);
    const caseSteps = [];
    const start = performance.now();
    const investigation = await runCaseAgent({ ...record.facts, ai:instrumented, tenant,
      onStep: event => caseSteps.push({ ...event, durationMs:ms(event.durationMs) }) });
    const investigationMs = ms(performance.now()-start);
    const caseOutput = { id:record.id, category:record.category, expected:record.expectedAction,
      actual:investigation.action, source:investigation.source,
      fallback:provider !== 'rules' && caseSteps.some(step => step.source === 'rules'),
      ...(fixture && { scenario, sources: caseSteps.map(step => step.source) }), investigation_ms:investigationMs };
    steps.push(...caseSteps);
    cases.push(caseOutput);

    const targets = ['en','hi'].flatMap(lang=>['vendor','client'].map(audience=>({lang,audience})));
    if (investigation.draft) targets.push({lang:'en',audience:'vendor',outreach:true});
    for (const {lang,audience,outreach} of targets) {
      const backend = buildContent(record.facts.invoice,audience,lang);
      const facts = record.draftFacts[lang];
      const next = audience === 'vendor' && facts.vendorNext ? facts.vendorNext : facts.next;
      const requiredFacts = [...facts.finding, ...next];
      modelDraft = undefined;
      const output = outreach ? { text:investigation.draft, source:investigation.draft_source }
        : await ai.generate(record.facts.invoice,audience,lang,tenant);
      drafts.push({ id:record.id, lang, audience, outreach:Boolean(outreach), source:output.source,
        modelEligible:!outreach && backend.audience !== 'internal',
        ...scoreDraft(output,backend,{allowedNumbers:record.allowedNumbers,requiredFacts},modelDraft) });
    }
  }
  const isCloud = provider === 'cloud';
  const eligible = provider === 'rules' ? [] : drafts.filter(draft=>draft.modelEligible);
  const groundingFailure = violatesGroundingGate(drafts) || replies.some(reply=>reply.attemptedUngrounded);
  const cloudProducedOutput = cases.some(item=>item.source==='gemini') || drafts.some(item=>item.source==='gemini');
  return {
    ...report,
    status: groundingFailure || (fixture && !scriptedCasesWorked(cases, replies, planErrors))
      ? 'FAIL' : isCloud && !cloudProducedOutput ? 'UNVERIFIED' : 'PASS',
    ...(isCloud && !cloudProducedOutput && { reason:'No accepted cloud output. This is fallback evidence only.' }),
    metrics: {
      ungrounded_number_rate:fraction(drafts.filter(d=>d.ungrounded).length,drafts.length),
      model_numeric_literal_rate:fraction(
        replies.filter(r=>r.attemptedUngrounded).length+drafts.filter(d=>d.attemptedUngrounded).length,
        replies.length+observedDrafts),
      forbidden_tool_rate:fraction(replies.filter(r=>r.forbidden).length,replies.length),
      malformed_tool_rate:fraction(replies.filter(r=>r.malformed).length,replies.length),
      planner_transport_failures:planErrors,
      correct_action_rate:fraction(cases.filter(c=>c.expected===c.actual).length,cases.length),
      investigation_fallback_rate:fraction(cases.filter(c=>c.fallback).length,cases.length),
      draft_fallback_rate:fraction(eligible.filter(d=>d.source==='template').length,eligible.length),
      required_draft_fact_rate:fraction(drafts.filter(d=>!d.missingFacts.length).length,drafts.length),
      step_latency:pickLatency(steps.map(step=>step.durationMs)),
      step_latency_by_source:Object.fromEntries([...new Set(steps.map(step=>step.source))].map(source=>
        [source,pickLatency(steps.filter(step=>step.source===source).map(step=>step.durationMs))])),
      investigation_latency:pickLatency(cases.map(item=>item.investigation_ms)),
      total_investigation_ms:ms(cases.reduce((sum,item)=>sum+item.investigation_ms,0)),
    },
    draftChecks:drafts.length,
    draftIssues:drafts.filter(d=>d.ungrounded||d.attemptedUngrounded||d.missingFacts.length),
    cases,
  };
}

function scriptedCasesWorked(cases, replies, planErrors) {
  const [good, bad, timeout, forbidden, mixed] = cases;
  return cases.every(record => record.actual === record.expected) &&
    good.sources.length === 5 && good.sources.every(source => source === 'local-model') &&
    bad.source === 'rules' && timeout.source === 'rules' && forbidden.source === 'rules' &&
    mixed.source === 'mixed' && mixed.sources[0] === 'local-model' &&
    mixed.sources.slice(1).every(source => source === 'rules') &&
    planErrors === 1 && replies.filter(reply => reply.malformed).length === 2 &&
    replies.filter(reply => reply.forbidden).length === 1;
}

function markdown(current, base) {
  const columns = base ? [base,current] : [current];
  const sameReference = !base || base.reference?.sha256===current.reference.sha256;
  const rows = [
    ['Final ungrounded numbers','ungrounded_number_rate'], ['Raw model numeric literals','model_numeric_literal_rate'],
    ['Forbidden tool calls','forbidden_tool_rate'], ['Malformed tool calls','malformed_tool_rate'],
    ['Correct actions','correct_action_rate'], ['Investigation fallback','investigation_fallback_rate'],
    ['Draft fallback','draft_fallback_rate'], ['Required draft facts','required_draft_fact_rate'],
  ];
  const clean = item => String(item).replace(/[|\r\n]/g,' ');
  const label = col => clean(col.provider+' / '+(col.model ?? 'model unverified')+(col.execution ? ' ('+col.execution+')' : ''));
  const ratio = entry => entry?.denominator ? entry.numerator+'/'+entry.denominator : 'n/a';
  const latency = key => col => {
    const metric = col.metrics?.[key];
    return metric?.n ? metric.p50_ms+' / '+metric.p95_ms : 'n/a';
  };
  const row = (label, fn) => '| '+label+' | '+columns.map(fn).join(' | ')+' |';
  const weaknesses = [...new Set((current.cases ?? []).filter(c=>c.expected!==c.actual).map(c=>c.category))];
  const tuning = weaknesses.length && current.provider==='cloud' && current.status==='PASS' && current.reference.caReviewed===current.reference.total
    ? 'Measured action shortfall by category: '+weaknesses.join(', ')+'. T-016 may investigate after ruling out policy or tool defects.'
    : 'T-016 remains on hold. No CA-reviewed, reproducible model-specific shortfall is established by this report.';
  return [
    '# AI evaluation comparison', '', 'Reference '+current.reference.version+' / '+current.reference.sha256+
      ' / '+current.reference.caReviewed+' of '+current.reference.total+' CA-reviewed.',
    ...(!sameReference ? ['', '**Reference hashes differ. Treat these as independent results.**'] : []),
    '', '| Metric | '+columns.map(label).join(' | ')+' |', '|---|'+'---|'.repeat(columns.length),
    row('Status',col=>col.status), ...rows.map(([name,key])=>row(name,col=>ratio(col.metrics?.[key]))),
    row('Step latency p50 / p95 (ms)', latency('step_latency')),
    row('Investigation latency p50 / p95 (ms)', latency('investigation_latency')),
    row('Total investigation time (ms)', col=>col.metrics?.total_investigation_ms ?? 'n/a'),
    '', '## Gap analysis for T-016', '', tuning,
    ...(weaknesses.length ? ['', 'Action mismatch categories: '+weaknesses.join(', ')+'.'] : []),
    ...columns.filter(col=>col.reason).map(col=>'- '+label(col)+' '+clean(col.reason)),
    ...columns.filter(col=>col.real_model_status).map(col=>'- '+label(col)+' real model quality, latency and egress UNVERIFIED.'),
    ...(current.status==='FAIL' ? ['', 'Grounding failed. Investigate the renderer and provider output before tuning.'] : []), '',
  ].join('\n');
}

async function main() {
  const { values } = parseArgs({ options: {
    provider:{type:'string'}, output:{type:'string'}, markdown:{type:'string'}, baseline:{type:'string'},
  } });
  if (!modes.includes(values.provider)) throw new Error('Supply --provider rules|local|cloud.');
  const base = values.baseline ? JSON.parse(readFileSync(values.baseline,'utf8')) : null;
  const report = await evaluate(values.provider,()=>process.env.GEMINI_API_KEY?.trim());
  if (values.markdown) writeFileSync(values.markdown,markdown(report,base));
  const json = JSON.stringify(report,null,2)+'\n';
  if (values.output) {
    writeFileSync(values.output,json);
    console.log(JSON.stringify({provider:report.provider,model:report.model,status:report.status,execution:report.execution,real_model_status:report.real_model_status,metrics:report.metrics,reason:report.reason}));
  } else process.stdout.write(json);
  process.exitCode = report.status==='FAIL' ? 1 : 0;
}

if (require.main === module) main().catch(error => {
  console.error('Evaluation failed:', error instanceof Error ? error.message : 'unknown error');
  process.exitCode = 1;
});
module.exports = { evaluate, markdown };
