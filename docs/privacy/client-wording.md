# Draft client wording

**DRAFT FOR REVIEW BY A QUALIFIED ADVISER.** Review with the firm before issuing either text. Complete the processor name, approved mode, data retention and contact details. The optional cloud checkbox is a proposed firm process. FinAgent currently records a firm-wide policy change, not a client's consent.

## Engagement-letter clause

For [engagement] and [GSTINs/periods], [Firm] will use its private FinAgent office host to compare purchase register and GSTR-2B records, investigate exceptions, prepare reviewer workpapers and draft correspondence. We may process invoice references, GSTINs, tax figures, business contact details, source files and review notes for this work. Authorised staff access the host over the firm's private network. We will retain these records and associated backups under [approved schedule]. Contact [named role and channel] about how we handle these records or to ask about changing your choices.

**Rules mode (default).** Source data, calculations, investigation and template drafts stay within the office workspace. Rules mode sends no data to an AI provider. Authorised staff can view work on paired devices. A downloaded report, client deliverable or message sent through an approved separate channel leaves the workspace through that channel.

**Local model mode.** If enabled after the firm verifies the office deployment, drafts send the structured drafting instructions described below to a configured Ollama model on the office host. Investigations send the scoped observations listed below to the Ollama daemon on the office host over loopback. An unavailable or rejected model produces a template draft or switches the investigation to rules. The firm will verify that Ollama's cloud features are disabled and test for outbound traffic before enabling this mode. A loopback endpoint on its own does not establish that inference stays offline.

**Cloud mode (optional).** If you separately opt in and the firm enables cloud AI, FinAgent may send structured requests to Google Gemini. For communication drafts, requests contain the mismatch type, who the draft is for, language and placeholder instructions. Actual amounts, names and identifiers for the rendered draft are filled in on the host. Investigations can send a filing period, mismatch/status, prior-period state, aggregate vendor counts, an ITC-at-risk figure and correspondence status as structured observations. The draft and investigation requests omit invoice numbers, vendor names and GSTINs. Investigations also omit source files, case-note text and supplier email bodies. Google receives the request and network metadata. [Firm] will tell you which cloud terms, location and retention apply before enabling it. A model cannot approve a case, communication or filing on our behalf.

Approved exports and correspondence may go to [named recipients and channels], separately from AI. We will agree who checks and releases each external communication.

## Optional cloud opt-in

- [ ] Keep my engagement in rules mode. The firm can continue the reconciliation and prepare template drafts.
- [ ] I opt in to Gemini use for [specific work and periods] receiving the categories stated above under [processor terms and retention]. I understand which tasks can be done without cloud AI.

Name and authority: [fill in]. Engagement and client scope: [fill in]. Notice version: [fill in]. Date: [fill in]. To change this choice, contact [firm contact]. The firm will record the change and stop new cloud use for the affected scope using its office policy and operating procedures. Discuss earlier provider copies and any continuing retention separately.

## Product evidence for review

[Office AI policy](../../server/ai/office-policy.js) · [Gateway default and credential path](../../server/ai/gateway.js) · [Draft request builder](../../server/ai/aiService.js) · [Cloud planner observations](../../server/services/case-agent.js) · [Office configuration](../../server/config/env.js)
