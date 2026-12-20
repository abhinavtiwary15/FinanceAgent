const { diagnostic } = require('../ai/gateway');

const MAX_STEPS = 5;
const READ_ONLY_TOOLS = [
  'inspect_statement',
  'compare_invoice',
  'inspect_outreach',
  'get_case_summary',
  'get_vendor_history',
  'get_prior_period_status',
];
const ALLOWED_RECOMMENDATIONS = [
  'request_statement',
  'request_corrected_source',
  'prepare_outreach',
  'wait_for_statement',
  'request_ca_review',
  'assign_internal_review',
  'escalate',
];
const RECOMMENDATION_ALIASES = { internal_review: 'assign_internal_review' };

const toolDescriptions = {
  inspect_statement: 'Check whether a statement covers the case filing period.',
  compare_invoice: 'Read the deterministic reconciliation verdict for this case.',
  inspect_outreach: 'Read confirmed delivery, reminder, reply, and approval status for this case.',
  get_case_summary: 'Read high-level case status, evidence version, ITC at risk, and memory status without PII.',
  get_vendor_history: 'Read mismatch and clean-match counts for this supplier in the same client and filing period.',
  get_prior_period_status: 'Check whether this invoice was already open in earlier filing periods for this client.',
  propose_next_action: 'Finish investigation by proposing the single recommended human action (action must be one of the permitted recommendations).',
  request_statement: 'Prepare a document request for a missing filing-period statement.',
  request_corrected_source: 'Prepare a corrected source document request for missing amounts.',
  prepare_outreach: 'Prepare a grounded supplier draft for the CA to review.',
  wait_for_statement: 'Wait for changed statement evidence after supplier outreach.',
  request_ca_review: 'Present a verified clean match for CA sign-off.',
  assign_internal_review: 'Route a non-supplier discrepancy to the firm for internal review.',
  escalate: 'Hand the case to the firm when evidence or delivery needs review.',
};
const supplierCases = new Set(['MISSING_IN_2B', 'AMOUNT_MISMATCH', 'TIMING_DIFFERENCE']);
const deliveryStates = new Set(['queued', 'sending', 'sent', 'canceled', 'needs_review']);
const MAX_TOOL_TIMEOUT_MS = 8000;
const PLANNING_DEADLINE_MS = 30000;

function declarationFor(name, allowedRecommendations) {
  if (name === 'propose_next_action') {
    const actions = allowedRecommendations?.length ? allowedRecommendations : ALLOWED_RECOMMENDATIONS;
    return {
      name,
      description: toolDescriptions[name],
      parameters: {
        type: 'OBJECT',
        properties: {
          action: { type: 'STRING', enum: [...new Set([...actions, ...(actions.includes('assign_internal_review') ? ['internal_review'] : [])])] },
        },
        required: ['action'],
      },
    };
  }
  return { name, description: toolDescriptions[name] };
}

async function chooseTool(ai, tenant, allowed, contents, timeoutMs, allowedRecommendations = [], expectedMode) {
  return ai.plan(tenant, {
    systemInstruction: {
      parts: [{
        text: 'Investigate the scoped GST discrepancy across at most 5 steps. Call one allow-listed read-only tool per step to gather evidence, then finish with propose_next_action (or a terminal action tool). Never emit emails, bodies, provider IDs, or tokens. You can only read and propose; humans approve every action.',
      }],
    },
    contents,
    tools: [{ functionDeclarations: allowed.map(name => declarationFor(name, allowedRecommendations)) }],
    toolConfig: { functionCallingConfig: { mode: 'ANY', allowedFunctionNames: allowed } },
    generationConfig: { maxOutputTokens: 600 },
  }, { timeoutMs, ...(expectedMode && { expectedMode }) });
}

function validateToolCall(candidate, allowed, allowedRecommendations) {
  const parts = Array.isArray(candidate?.parts) ? candidate.parts : [];
  const calls = parts.filter(part => part && typeof part === 'object' && part.functionCall);
  if (calls.length !== 1) throw new Error('Planner must return exactly one tool call.');
  const action = calls[0].functionCall;
  if (!action || typeof action.name !== 'string' || !allowed.includes(action.name)) {
    throw new Error('Planner chose a disallowed tool.');
  }
  const args = action.args;
  if (args !== undefined) {
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      throw new Error('Tool arguments must be a plain object.');
    }
    const proto = Object.getPrototypeOf(args);
    if (proto !== Object.prototype && proto !== null) {
      throw new Error('Tool arguments must have a plain prototype.');
    }
    const ownKeys = Object.getOwnPropertyNames(args);
    if (ownKeys.some(key => key === '__proto__' || key === 'constructor' || key === 'prototype')) {
      throw new Error('Disallowed property in tool arguments.');
    }
    if (action.name === 'propose_next_action') {
      if (ownKeys.length !== 1 || ownKeys[0] !== 'action' || typeof args.action !== 'string') {
        throw new Error('propose_next_action requires a single string action.');
      }
      const normalized = RECOMMENDATION_ALIASES[args.action] || args.action;
      if (!allowedRecommendations.includes(normalized)) {
        throw new Error('Proposed action is not allowed for the current case state.');
      }
      return { name: 'propose_next_action', resolvedAction: normalized, validatedArgs: { action: normalized } };
    }
    if (ownKeys.length !== 0) {
      throw new Error('Read-only tool does not accept arguments.');
    }
  } else if (action.name === 'propose_next_action') {
    throw new Error('propose_next_action requires { action }.');
  }
  return { name: action.name, resolvedAction: action.name, validatedArgs: {} };
}

function summarizeStep(tool, result, resolvedAction) {
  switch (tool) {
    case 'inspect_statement':
      return result.covered
        ? `Statement covers ${result.period || 'filing period'}`
        : `No statement covers ${result.period || 'filing period'}`;
    case 'compare_invoice':
      return result.result
        ? `${String(result.result).replaceAll('_', ' ')}${result.matched_source_rows ? ' (paired rows)' : ''}`
        : 'Unclassified invoice';
    case 'inspect_outreach':
      return `First email: ${result.first_email || 'none'} · Reminder: ${result.reminder || 'none'} · Reply: ${result.supplier_replied ? 'yes' : 'no'}`;
    case 'get_case_summary':
      return `Version ${result.evidence_version} · Status ${result.case_status} · Exposure Rs.${result.itc_at_risk}`;
    case 'get_vendor_history':
      return `${result.mismatches} mismatch(es) across ${result.total_invoices} invoice(s) in period`;
    case 'get_prior_period_status':
      return result.open_in_prior_period
        ? `Previously open (${result.latest_prior_period || 'prior period'})`
        : 'No open prior-period case found';
    case 'propose_next_action':
      return `Proposed ${String(resolvedAction).replaceAll('_', ' ')}`;
    default:
      return `Recommended ${String(resolvedAction || tool).replaceAll('_', ' ')}`;
  }
}

function outreachObservation(outreach, manualCorrespondence) {
  if (!outreach) return manualCorrespondence?.contact ? {
    first_email: 'recorded_externally',
    reminder: null,
    supplier_replied: Boolean(manualCorrespondence.reply),
  } : null;
  const messages = outreach.messages;
  const stateOf = kind => {
    const state = messages.find(message => message.kind === kind)?.state;
    return deliveryStates.has(state) ? state : null;
  };
  return {
    first_email: stateOf('first'),
    reminder: stateOf('reminder'),
    supplier_replied: Boolean(outreach.reply_id),
    approval_withdrawn: outreach.withdrawn_at != null,
    response_window_closed: outreach.escalated_at != null,
    delivery_needs_review: messages.some(message => message.state === 'needs_review'),
    approval_expired: messages.some(message => message.reason === 'approval_window_expired'),
  };
}

function nextActions({ covered, invoice, outreach, memory }) {
  if (invoice?.flag_type === 'UNKNOWN_AMOUNT') return ['request_corrected_source'];
  if (outreach?.response_window_closed || outreach?.delivery_needs_review || outreach?.approval_expired) return ['escalate'];
  if (!covered && (supplierCases.has(invoice?.mismatch_type) || invoice?.mismatch_type === 'CLEAN_MATCH')) {
    return ['request_statement', 'escalate'];
  }
  if (invoice?.mismatch_type === 'CLEAN_MATCH' && invoice.invoice_id && invoice.gstr2b_id) return ['request_ca_review'];
  if (outreach?.supplier_replied || ['sent', 'sending', 'queued', 'recorded_externally'].includes(outreach?.first_email)) {
    return ['wait_for_statement', 'escalate'];
  }
  if (outreach?.approval_withdrawn) return ['escalate'];
  if (memory?.playbook?.active && memory.playbook.value !== 'standard') {
    return [memory.playbook.value === 'internal_review' ? 'assign_internal_review' : 'escalate'];
  }
  if (supplierCases.has(invoice?.mismatch_type)) return ['prepare_outreach', 'escalate'];
  if (invoice?.mismatch_type) return ['assign_internal_review', 'escalate'];
  return ['escalate'];
}

function documentRequest(action, invoice, period) {
  if (action === 'request_statement') return { filing_period: period, kinds: ['gstr2b'] };
  if (action !== 'request_corrected_source') return null;
  const kinds = [];
  if (invoice.invoice_id && (invoice.pr_taxable_value == null || invoice.pr_total_itc_claimed == null)) kinds.push('pr');
  if (invoice.gstr2b_id && (invoice.b_taxable_value == null || invoice.b_itc_available == null)) kinds.push('gstr2b');
  return { filing_period: period, kinds };
}

async function runCaseAgent({
  invoice, covered, period, outreach, manualCorrespondence, memory,
  caseSummary, vendorHistory, priorPeriodStatus,
  choose, ai = diagnostic, tenant, onStep,
}) {
  const trace = [];
  const steps = [];
  const contents = [{ role: 'user', parts: [{ text: 'Investigate the scoped invoice across at most 5 steps and propose the next case action.' }] }];
  let continueWithProvider = true;
  let fallback = false;
  let usedLocalModel = false;
  let fallbackReason;
  const delivery = outreachObservation(outreach, manualCorrespondence);
  const coreKeys = ['inspect_statement', 'compare_invoice', ...(delivery ? ['inspect_outreach'] : [])];
  const enrichmentKeys = [
    ...(caseSummary ? ['get_case_summary'] : []),
    ...(vendorHistory ? ['get_vendor_history'] : []),
    ...(priorPeriodStatus ? ['get_prior_period_status'] : []),
  ];
  const observations = new Map([
    ['inspect_statement', { covered: Boolean(covered), period: period ?? null }],
    ['compare_invoice', {
      result: invoice?.mismatch_type ?? invoice?.flag_type ?? null,
      duplicate_removed: invoice?.case_resolution === 'duplicate_removed',
      matched_source_rows: Boolean(invoice?.invoice_id && invoice?.gstr2b_id),
    }],
  ]);
  if (delivery) observations.set('inspect_outreach', delivery);
  if (caseSummary) {
    observations.set('get_case_summary', {
      evidence_version: Number(caseSummary.evidence_version) || 1,
      case_status: String(caseSummary.case_status || 'open'),
      filing_period: period ?? null,
      mismatch_type: invoice?.mismatch_type ?? invoice?.flag_type ?? null,
      itc_at_risk: Number(invoice?.itc_at_risk) || 0,
      has_approved_contact: Boolean(memory?.contact?.active),
      has_active_playbook: Boolean(memory?.playbook?.active),
    });
  }
  if (vendorHistory) {
    observations.set('get_vendor_history', {
      total_invoices: Number(vendorHistory.total_invoices) || 0,
      clean_matches: Number(vendorHistory.clean_matches) || 0,
      mismatches: Number(vendorHistory.mismatches) || 0,
      missing_in_2b: Number(vendorHistory.missing_in_2b) || 0,
      amount_mismatches: Number(vendorHistory.amount_mismatches) || 0,
      timing_differences: Number(vendorHistory.timing_differences) || 0,
      duplicate_claims: Number(vendorHistory.duplicate_claims) || 0,
    });
  }
  if (priorPeriodStatus) {
    observations.set('get_prior_period_status', {
      prior_cases: Number(priorPeriodStatus.prior_cases) || 0,
      open_in_prior_period: Boolean(priorPeriodStatus.open_in_prior_period),
      latest_prior_period: priorPeriodStatus.latest_prior_period ?? null,
      latest_status: priorPeriodStatus.latest_status ?? null,
    });
  }

  const terminal = nextActions({ covered, invoice, outreach: delivery, memory });
  const limits = choose ? null : ai.planningLimits?.(tenant);
  const deadline = performance.now() + (limits?.totalMs ?? PLANNING_DEADLINE_MS);

  for (let step = 0; step < MAX_STEPS; step++) {
    const started = onStep && performance.now();
    const coreRemaining = coreKeys.filter(key => observations.has(key));
    const enrichmentRemaining = enrichmentKeys.filter(key => observations.has(key));
    const atCap = step === MAX_STEPS - 1;
    const allowed = atCap
      ? [...terminal, 'propose_next_action']
      : coreRemaining.length
        ? [...coreRemaining, ...enrichmentRemaining]
        : [...terminal, 'propose_next_action', ...enrichmentRemaining];

    let chosen;
    let stepSource = 'rules';
    let stepFallbackReason;
    if (continueWithProvider) {
      try {
        const remaining = Math.ceil(deadline - performance.now());
        if (remaining <= 0) throw new Error('Planner deadline exceeded.');
        const args = [allowed, contents, Math.min(limits?.stepMs ?? MAX_TOOL_TIMEOUT_MS, remaining), terminal];
        const choice = choose ? { value: await choose(...args), source: 'gemini' }
          : await chooseTool(ai, tenant, ...args, limits?.mode);
        chosen = validateToolCall(choice.value, allowed, terminal);
        stepSource = choice.source;
        usedLocalModel ||= stepSource === 'local-model';
        continueWithProvider = stepSource !== 'rules';
      } catch (error) {
        fallbackReason = error.fallbackReason || (tenant === undefined || !error.message ? undefined : 'PROVIDER_FALLBACK');
        stepFallbackReason = fallbackReason;
        // Use deterministic rules for this and subsequent steps after a provider failure.
        continueWithProvider = false;
        fallback = true;
      }
    }
    if (!chosen) {
      const ruleName = !atCap && coreRemaining.length ? coreRemaining[0] : terminal[0];
      chosen = { name: ruleName, resolvedAction: ruleName, validatedArgs: {} };
    }

    if (!observations.has(chosen.name)) {
      const result = chosen.name === 'propose_next_action'
        ? { recorded: true, recommended_action: chosen.resolvedAction }
        : { recorded: true };
      trace.push({ tool: chosen.name, result });
      steps.push({
        step: steps.length + 1,
        tool: chosen.name,
        args: chosen.validatedArgs,
        summary: summarizeStep(chosen.name, result, chosen.resolvedAction),
        source: stepSource,
        ...(stepFallbackReason && { fallback_reason: stepFallbackReason }),
        result,
      });
      const draft = chosen.resolvedAction === 'prepare_outreach' ? ai.prepareOutreach(invoice).text : null;
      const document_request = documentRequest(chosen.resolvedAction, invoice, period);
      onStep?.({ step: steps.length, source: stepSource, durationMs: performance.now() - started });
      return {
        source: usedLocalModel && fallback ? 'mixed' : stepSource,
        ...(usedLocalModel && { planner_provenance_version: 1 }),
        ...(fallbackReason && { fallback_reason: fallbackReason }),
        action: chosen.resolvedAction,
        trace,
        steps,
        draft,
        ...(draft && { draft_source: 'template' }),
        document_request,
        memory: memory?.playbook?.active ? {
          mismatch_type: memory.mismatch_type,
          revision: memory.playbook.revision,
          approved_by: memory.playbook.approved_by,
          value: memory.playbook.value,
        } : null,
      };
    }

    const result = observations.get(chosen.name);
    observations.delete(chosen.name);
    trace.push({ tool: chosen.name, result });
    steps.push({
      step: steps.length + 1,
      tool: chosen.name,
      args: chosen.validatedArgs,
      summary: summarizeStep(chosen.name, result),
      source: stepSource,
      ...(stepFallbackReason && { fallback_reason: stepFallbackReason }),
      result,
    });
    if (continueWithProvider) {
      contents.push(
        { role: 'model', parts: [{ functionCall: { name: chosen.name, args: chosen.validatedArgs } }] },
        { role: 'user', parts: [{ functionResponse: { name: chosen.name, response: result } }] },
      );
    }
    onStep?.({ step: steps.length, source: stepSource, durationMs: performance.now() - started });
  }
  throw new Error('Case planner step limit exceeded.');
}

module.exports = {
  runCaseAgent,
  outreachObservation,
  MAX_STEPS,
  READ_ONLY_TOOLS,
  ALLOWED_RECOMMENDATIONS,
};
