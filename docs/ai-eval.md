# AI evaluation

The v1 set contains 64 **synthetic, not CA-reviewed** cases. Each case records the structured reconciliation and workflow facts, the expected next action, exact permitted INR renderings, draft requirements by language and audience, and `REVIEWED: false`. Coverage includes all current scorer mismatch labels, unknown amounts on either side, credit notes, missing statement coverage, replies, playbooks, and delivery failures. Hindi and Hinglish identities, hostile vendor and invoice fields, derived differences, signed values, paise, and Indian grouping exercise the drafting boundary.

## Run the harness

From the repository root with Node 24:

```powershell
npm run eval:ai -- --provider rules --output rules.json --markdown rules.md
npm run eval:ai -- --provider cloud --baseline rules.json --output cloud.json --markdown comparison.md
npm run eval:ai -- --provider local
node --test tests/ai-eval/scorer.test.cjs
```

The evaluation has its own command and stays outside `npm test`. The JSON contains the requested provider, resolved model, reference SHA-256 (UTF-8 with LF line endings), counts with explicit denominators, provenance, per-case action and investigation time, and draft issues. Supply an approved, explicitly exported `GEMINI_API_KEY` for cloud evaluation. The runner sends only the committed synthetic fixtures through the same gateway used by the app. Use `GEMINI_MODEL` to select a base or tuned Gemini model. Missing key or an entirely unsuccessful cloud run is **UNVERIFIED**. The local command starts a fake Ollama server on an ephemeral loopback port and overrides model and URL settings for that run. It scripts a five-step investigation, a malformed reply, a timeout, a forbidden tool, and a mid-loop failure. Reports label this execution `fake-ollama`. Its scripted reference actions check the integration and scorer. Real local model quality, latency and daemon egress remain **UNVERIFIED**. GitHub Actions runs the fake evaluation.

## Scoring

- Grounding compares rendered drafts with the backend template or an independent expansion of the provider's structured text. It also checks each rendered rupee amount against that case's reference. The raw candidate check rejects literal numeric tokens, currency signs and common English and Hindi amount units outside placeholders, even when the renderer rejected the candidate or the number equals a reference amount. It is conservative about literal numbers. Any final ungrounded number or observed raw numeric literal fails the run. Transport failures and replies the transport cannot decode have no inspectable candidate.
- Forbidden and malformed tool rates use decoded model replies and the declarations actually offered at that step. A reply can count in both numerators. Requests with no decoded reply are counted separately as planner transport failures. Rules execute no model calls, so model-only rates have no denominator on a rules run.
- Action accuracy uses the final proposed action against the case's single reference action. Draft fact coverage searches explicit required fragments and values in the output. It is a deterministic fixture check.
- Investigation fallback counts model-mode investigations with any rules step. Draft fallback excludes deliberately internal and deterministic outreach drafts. Rules runs have no model fallback.
- Step latency measures the actual loop iteration, including any gateway request and local work, and reports nearest-rank p50 and p95 overall and by output source. Investigation duration measures the complete planner run and excludes the separate draft calls. Timing is environment-dependent.

## CA review and sign-off

A qualified CA reviews one case at a time against the two source-side facts and period coverage. Check the mismatch or data-quality classification, credit or duplicate treatment, rupee signs and amounts, proposed next action, and the required facts for each recipient and language. Resolve ambiguous scenarios before signing. Record the case ID, reference version and SHA-256, reviewer name, qualification, UTC date, decision, and rationale in the firm's synthetic evaluation sign-off record.

Only the qualified reviewer can approve setting `REVIEWED` to true for a case. Any change to its facts, allowed amounts, expected action or draft requirements resets review. Keep the synthetic label even after review. Update the review status only to reflect actual signed coverage. Never use taxpayer records or credentials in reference or report files.

## Comparison and gaps for T-016

Run the base and candidate models against the same reference hash and configuration. Pass the base JSON as `--baseline` when generating the candidate Markdown report. The report identifies differing reference hashes and includes action mismatch categories where present. Compare case IDs, the eligible denominators, raw rejections, fallback, and timing rather than comparing only final accuracy.

T-016 proceeds only once a repeatable model-specific shortfall is measured against signed cases, with affected case IDs and the failure mode recorded. First distinguish provider errors, policy restrictions, invalid tool calls, and renderer defects from model behavior. The synthetic rules baseline alone is insufficient evidence for tuning.
