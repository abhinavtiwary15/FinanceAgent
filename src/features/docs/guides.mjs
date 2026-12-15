// Guide text serves the individual pages, complete guide and both search entry points.
export const guides = [
  {
    id: 'getting-started', title: 'Getting Started', description: 'What FinAgent reconciles and how to open the synthetic workspace.',
    sections: [
      { id: 'purpose', title: 'Who it is for', paragraphs: [
        'FinAgent helps chartered accountants, associates and financial audit teams reconcile a Purchase Register against GSTR-2B, review discrepancies and account for input tax credit (ITC) exposure before closing a filing period.',
        'Start with the Dashboard for scope and exposure, check individual records in the Ledger, and use the Firm Close Board to review filing-period coverage, assignments and evidence. The Invoice Case records discrepancies, investigation findings, approval and sign-off.',
      ] },
      { id: 'launch', title: 'Launch the synthetic workspace', paragraphs: [
        'On a server configured for open evaluation, Launch Workspace opens the demo without a token. The workspace displays a synthetic-data banner. A sign-in prompt by itself does not establish server mode. Check the server configuration and session request.',
        'For the full guided demonstration, follow the Synthetic Demo Guide from a local clone. Use only synthetic records and the simulated mailbox.',
      ] },
    ],
  },
  {
    id: 'user-guide', title: 'User Guide', description: 'Select a scope, read the dashboard and open the evidence behind a figure.',
    sections: [
      { id: 'select-scope', title: 'Client and source selection', paragraphs: [
        'Use the client picker to review one authorized GSTIN or the available firm scope. Where a source picker is present, use Imported locally for reconciled files in the writable workspace, or Live BigQuery for warehouse-backed data when configured. Some screens are local only.',
        'Check the source label before comparing figures or exporting. An unavailable source, missing coverage or a quarantined latest import calls for source review. Treat these states separately from a successful result with zero exposure.',
      ] },
      { id: 'read-dashboard', title: 'Read the dashboard', paragraphs: [
        'The Dashboard summarizes ITC at risk, clean-match rate, discrepancies and critical cases for the displayed scope. Trends group matched and mismatched records by period. The breakdown and ranked items indicate where to inspect the underlying records.',
        'Open the Ledger for invoice-level evidence, Risk Analysis for ranked exposure and rule explanations, and Mismatch Review for a focused comparison. Vendor Management groups supplier activity and can open a supplier-filtered ledger.',
      ] },
      { id: 'daily-work', title: 'Work a filing period', paragraphs: [
        'Check coverage on the Firm Close Board. Open the relevant case, compare its evidence, and route outstanding work to the responsible preparer or CA. Review the period’s close pack once the current inputs are reconciled.',
        'Open Import Exceptions for a failed or quarantined receipt. Use Reports & Analytics to export the current financial scope.',
      ] },
    ],
  },
  {
    id: 'workspace-navigation', title: 'Workspace Navigation', description: 'Find screens with the navigation dock, command palette and keyboard shortcuts.',
    sections: [
      { id: 'navigation-dock', title: 'Contextual navigation dock', paragraphs: [
        'On desktop, open a category to reveal its destinations. The champagne indicator identifies the active category. The current page is marked in the open panel. Choose the category again, use the panel’s close button, or press Escape from the dock to collapse it.',
        'On smaller screens, open the Workspace navigation drawer from the toolbar. Escape closes the drawer and returns focus to its opener. Select Mismatch Review under Reconciliation to open the review screen.',
      ] },
      { id: 'command-palette', title: 'Search and keyboard shortcuts', paragraphs: [
        'Open the command palette with Search in the toolbar, Ctrl + K on Windows or Linux, or Cmd + K on macOS. Search workspace destinations, guide content, Settings, theme and website actions. Use Up or Down to select, Enter to open, and Escape to close and restore focus.',
        'Use the toolbar’s book icon for the guide relevant to the current page. Tab moves between controls. Use Skip to content to reach the main financial screen from the toolbar area.',
      ] },
      { id: 'appearance-and-website', title: 'Theme and return navigation', paragraphs: [
        'Use the sun or moon control to switch themes. A first visit follows the device’s preference. A selection is saved locally in the browser and also applies to the Documentation Centre.',
        'The workspace wordmark opens Dashboard Overview. Back to Website opens the public homepage. Launch Workspace can resume a valid session in the same tab.',
      ] },
    ],
  },
  {
    id: 'gst-reconciliation', title: 'GST Reconciliation', description: 'Import source files, compare records and interpret financial discrepancies.',
    sections: [
      { id: 'import-formats', title: 'Import and review source documents', paragraphs: [
        'In the writable local workspace, stage a Purchase Register as CSV or Excel (.xlsx or .xls). Stage GSTR-2B as JSON or Excel. Confirm the client and period, review the register mapping or statement checks, and commit the staged import. Receipts record the outcome.',
        'An authorized CA can create a scoped document request from the Close Board. The client submits the requested files through the link. Staff still review and commit them. Open Import Exceptions to inspect a rejected receipt or upload a replacement.',
      ] },
      { id: 'review-discrepancies', title: 'Compare evidence in the Ledger and Mismatch Review', paragraphs: [
        'Compare the filed statement and register side by side. Check which party or source row is present, the tax values and filing period, and whether missing or ambiguous input changes the interpretation.',
        'Use the risk classifications and recorded exposure to prioritize review. Data-quality flags such as unknown amounts require resolution before those amounts can be used as evidence. An unmatched invoice needs the relevant source or supplier review.',
      ] },
      { id: 'vendor-work', title: 'Review recurring supplier discrepancies', paragraphs: [
        'Open a supplier from Vendor Management to filter the Ledger. In the Close Board, group visible open cases by supplier within a client and filing period. Review each invoice before approving its outreach.',
      ] },
    ],
  },
  {
    id: 'agent-investigation', title: 'Agent Investigation', description: 'Follow the recorded trace from discrepancy through CA approval and sign-off.',
    sections: [
      { id: 'trace-and-provenance', title: 'Recorded investigation steps and evidence provenance', paragraphs: [
        'Open the Invoice Case from a discrepancy and select Investigate case when available. The bounded workflow can check statement coverage, compare the invoice, read case context, review vendor history or prior periods, and check outreach status before proposing a next action.',
        'Tool results show the tool name, recorded findings, evidence version and provenance. Scripted identifies fixtures. Rules denotes deterministic planning. Gemini and Local model identify steps that actually came from those providers. Available steps depend on the case and current evidence.',
      ] },
      { id: 'human-approval', title: 'Human CA approval and simulated outreach', paragraphs: [
        'A proposed action is advisory. A CA reviews and approves the exact email and reminder before the worker queues them. The synthetic demo uses a simulated mailbox. The case records approval, delivery, cancellation and supplier reply events.',
        'A correlated reply or refreshed evidence can cancel queued reminders. An unchanged statement can leave the case open. For a duplicate or an unknown amount the case may call for internal review or a corrected source file.',
      ] },
      { id: 'sign-off', title: 'Review evidence and sign off', paragraphs: [
        'Inspect the latest source rows and the original evidence before the CA signs the reviewed version. A source change can require another review. Open Case event history to see the sequence of decisions and sign-off, and check the linked period’s signed close packs.',
      ] },
    ],
  },
  {
    id: 'reports-close-packs', title: 'Reports & Close Packs', description: 'Export a financial scope or review a signed period working paper.',
    sections: [
      { id: 'report-exports', title: 'Financial reports and exports', paragraphs: [
        'Reports & Analytics includes client ITC exposure, mismatches, vendor filing compliance and data-quality views. Choose the data source and client scope before generating a PDF. Ledger CSV follows the selected reconciliation scope. The fixture-only source disables financial exports.',
      ] },
      { id: 'close-board-and-packs', title: 'Review and sign a close pack', paragraphs: [
        'Review period coverage, open cases, and owner and reviewer assignments in the Firm Close Board. Open Close Packs in the dock or choose Review close pack for a period on the board.',
        'The pack preview records the paired local imports and their reconciled evidence. The assigned CA reviewer signs the reviewed snapshot and records a carry-forward disposition for outstanding work when required.',
        'Download a signed version as PDF or the original JSON working paper. The PDF records the in-app approval and source payload digest. Signed versions remain separate from a later live preview.',
      ] },
    ],
  },
  {
    id: 'synthetic-demo', title: 'Synthetic Demo Guide', description: 'Run the official evaluation and walk through a seeded supplier case.',
    sections: [
      { id: 'start-demo', title: 'Start the official open demo', paragraphs: [
        'From an installed checkout, build the frontend and run the official launcher. Open the loopback URL it prints. The launcher creates an isolated synthetic workspace with no token prompt, a scripted planner and a simulated mailbox.',
      ], code: [{ label: 'Build and launch the demo', value: 'npm run build\nnpm run demo:agent' }] },
      { id: 'demo-walkthrough', title: 'Recommended walkthrough', steps: [
        'Open the Firm Close Board and locate the missing GSTR-2B, internal preparer review and supplier follow-up scenarios.',
        'Open the supplier case. Review the statement checks and the recorded tool provenance, then approve the prefilled fixture messages.',
        'Process queued actions. Restart the demo worker to see that the first message is recorded once.',
        'Simulate the supplier reply and check that the reminder is canceled. Load the unchanged statement to see the case remain open.',
        'Load the corrected statement and compare both source rows. Sign the case as the CA, then review and sign the period pack with any required disposition. Download the signed PDF.',
      ] },
      { id: 'reset-and-limits', title: 'Reset and data limits', paragraphs: [
        'Reset demo replaces the synthetic workspace with the seed, including the 500-row fixtures and close scenarios. It discards changes made during evaluation. Open mode forces simulated mail, denies administrator endpoints, and caps supported file uploads at 1 MiB. Use only synthetic data.',
        'The interactive controls for worker restart, reply and statement changes are supplied by the official launcher. A development server configured with AUTH_MODE=open can still seed the workspace without the launcher’s controls.',
      ] },
    ],
  },
  {
    id: 'technical-setup', title: 'Technical Setup', description: 'Install the repository, run the local services and diagnose startup issues.',
    sections: [
      { id: 'prerequisites', title: 'Prerequisites and installation', paragraphs: [
        'Use Node.js 24, Python 3.12 with SQLite 3.39 or later, and the package lockfile. Run installation in the repository root. A Python virtual environment can be selected with DECISIONFORGE_PYTHON. Chrome or Chromium is needed for the browser checks.',
      ], code: [{ label: 'Install Node and Python dependencies', value: 'npm ci\npython -m pip install -r pipeline/requirements.txt' }] },
      { id: 'local-configuration', title: 'Configure local development', paragraphs: [
        'Copy .env.example to .env. Token mode (AUTH_MODE=token) is the default. For an isolated synthetic development workspace, use AUTH_MODE=open with ACCESS_USERS_JSON empty and leave BigQuery, Gemini and mail provider credentials unset. Use a separate writable data directory if you also run a token-mode workspace.',
        'For a token-mode installation, generate a random token and SHA-256 digest, then configure authorized firms and GSTINs in ACCESS_USERS_JSON. Each entry uses token_sha256, tenant, clients (uppercase GSTINs), and optional admin, user_id and case_role fields. Issue the raw token through an approved secure channel and store only the digest in .env. Never put credentials in frontend assets or commit .env.',
      ], code: [
        { label: 'Synthetic development environment', value: 'AUTH_MODE=open\nACCESS_USERS_JSON=\nBIGQUERY_PROJECT_ID=\nGEMINI_API_KEY=' },
        { label: 'Generate token and SHA-256 digest', value: 'node -e "const c=require(\'node:crypto\'), token=c.randomBytes(32).toString(\'base64url\'); console.log({ token, token_sha256: c.createHash(\'sha256\').update(token).digest(\'hex\') })"' },
      ] },
      { id: 'development-and-build', title: 'Start and check the services', paragraphs: [
        'Run the server and Vite in separate terminals. Open http://localhost:3000. Vite proxies /api to port 3001. If the backend port changes, update the proxy target. A token prompt in an intended open setup can indicate that the API is unreachable or that it started in token mode.',
        'If imports or seeding fail, check the Python interpreter, installed requirements and write permissions. Set CHROME_PATH to the browser executable if the browser tests cannot locate it.',
      ], code: [
        { label: 'Backend terminal', value: 'npm run server' },
        { label: 'Frontend terminal', value: 'npm run dev' },
        { label: 'Build and run browser checks', value: 'npm run typecheck\nnpm run build\nnpm run test:browser\nnpm run test:demo' },
      ] },
      { id: 'deployment', title: 'Deployment options', paragraphs: [
        'For a built local pilot, enable DECISIONFORGE_SERVE_WEB and run the built app alongside the API. Follow the repository instructions for persistent storage, a private loopback listener and an HTTPS reverse proxy when enabling remote client intake.',
        'Vercel rewrites frontend paths to the application entry point and API requests to the serverless API. Configure its runtime environment through the hosting platform. Local imports, the SQLite close workflow and case workers require a writable Node and Python server. Serverless reviews require the configured Redis review store.',
      ], code: [{ label: 'Build and serve the local pilot', value: 'npm run build\nnpm run start' }] },
    ],
  },
  {
    id: 'system-architecture', title: 'System Architecture', description: 'Trace the application from source ingestion through deterministic reconciliation and audit evidence.',
    sections: [
      { id: 'stack', title: 'Application layers', paragraphs: [
        'React renders the public site and staff workspace, with Vite and Tailwind for the frontend. Local Express and the Vercel API use the same server application. The Python pipeline handles file parsing and reconciliation. The writable local deployment stores imports, review state and case activity in SQLite.',
        'The local source reads committed import pairs. The optional BigQuery source reads scoped warehouse views. Local import commits do not write into BigQuery.',
      ] },
      { id: 'deterministic-and-assisted', title: 'Financial reconciliation and assisted investigation', paragraphs: [
        'Deterministic reconciliation produces the row matches, classifications and exposure used by financial views. The investigation planner reads selected evidence through bounded tools and proposes the next action. The planner can use configured Gemini, loopback Ollama, deterministic rules or the scripted evaluation provider. Real local inference remains unverified.',
        'Versioned evidence and case events flow into period snapshots. The close-pack workflow records the reviewer’s decision and source digest, and exports the stored version.',
      ] },
    ],
  },
  {
    id: 'security-limitations', title: 'Security & Limitations', description: 'Understand authentication, tenant boundaries and conditions for use with real records.',
    sections: [
      { id: 'access-and-isolation', title: 'Authentication and scope', paragraphs: [
        'Token mode authenticates bearer tokens against server-side digests. The server scopes protected routes by tenant and authorized client GSTINs. Case workflows require named users and check role and evidence version for CA actions. Intake links are scoped to specific requested files, clients and periods and may expire or be revoked.',
        'Open mode is for synthetic evaluation and refuses a non-empty user list on startup. It enables an anonymous evaluation session and simulated outreach. Keep customer data in a separately authorized environment.',
      ] },
      { id: 'operational-limits', title: 'Deployment and performance limits', paragraphs: [
        'The full close workflow, local imports and the worker require writable persistent storage and Python. The serverless host has a narrower feature set. Large close packs can hit size limits. Benchmark figures served by the app are checked-in fixtures, not live timings.',
        'The in-memory API rate limit is per instance. The repository separately documents how to operate token rotation, local backups and client offboarding. Live Gmail delivery and reply polling remain unverified in the repository’s evaluation.',
      ] },
      { id: 'pilot-readiness', title: 'Evaluation and production readiness', paragraphs: [
        'The synthetic walkthrough demonstrates the app’s workflow and in-app approval. Before using real financial data, validate the intended deployment, authorization scopes, storage and retention, backups, provider handling and firm review process. The current token setup is distinct from the planned Firebase or SSO integration.',
      ] },
    ],
  },
];

export function searchGuides(query) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return guides.flatMap(guide => {
    const heading = (guide.title + ' ' + guide.description).toLowerCase();
    const sections = guide.sections.map(section => ({
      section,
      title: section.title.toLowerCase(),
      body: [...(section.paragraphs || []), ...(section.steps || []), ...(section.code || []).map(block => block.value)].join(' ').toLowerCase(),
    }));
    const searchable = [heading, ...sections.map(item => item.title + ' ' + item.body)].join(' ');
    if (!words.every(word => searchable.includes(word))) return [];
    if (words.every(word => guide.title.toLowerCase().includes(word))) return [{ guide, section: null, score: 100 }];
    const ranked = sections.map(item => ({
      ...item, score: words.reduce((score, word) => score + (item.title.includes(word) ? 8 : item.body.includes(word) ? 2 : 0), 0),
    })).sort((a, b) => b.score - a.score)[0];
    return [{ guide, section: ranked.score ? ranked.section : null, score: ranked.score }];
  }).sort((a, b) => b.score - a.score);
}
