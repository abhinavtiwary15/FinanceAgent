const { OPEN_DEMO_BANNER, OPEN_DEMO_UPLOAD_MAX_BYTES, OPEN_DEMO_STAGE_TTL_MS } = require('../config/open-demo');
const { isDemoMode, isVercel } = require('../config/env');
const { createRateLimiter } = require('../middleware/rate-limit');
const { forbidden } = require('../middleware/access');

function createHealthHandlers({
  config,
  reconciliation,
  ai,
  aiPolicy,
  cache,
  sandbox,
  mailbox,
  imports,
  caseOutreach,
  checkLocalWorkspace,
  reviews,
  seedDemo,
}) {
  const openMode = config.auth.openMode;
  const authMode = config.auth.mode === 'office' ? 'office' : openMode ? 'open' : 'token';
  const tenant = config.tenant;
  const limitReset = createRateLimiter(5, 1024);
  let localProbe;

  function probeLocalWorkspace() {
    if (!localProbe || localProbe.expires <= Date.now()) {
        localProbe = {
          expires: Date.now() + 30000,
          result: Promise.resolve().then(async () => {
            await checkLocalWorkspace();
            return { status: 'ready', sqlite: 'ready', import_worker: 'ready' };
          }).catch(() => ({ status: 'unready', code: 'LOCAL_PIPELINE_UNAVAILABLE' })),
        };
      }
    return localProbe.result;
  }

  const handlers = {
    getSession: async (req, res) => res.json({
      mode: authMode,
      demo_mode: isDemoMode(),
      tenant: req.auth.tenant,
      user_id: req.auth.user_id,
      clients: req.auth.clients,
      named_firm: req.namedFirm,
      ...(openMode && { demo_banner: OPEN_DEMO_BANNER }),
      ...(sandbox && { agent_sandbox: true }),
      can_approve_mappings: req.auth.case_role === 'ca',
      can_manage_ai_policy: Boolean(aiPolicy && req.auth.tenant === tenant && req.auth.user_id &&
        (req.auth.admin || req.auth.case_role === 'ca')),
      bigquery_available: openMode ? await reconciliation.checkBigQueryReady() : reconciliation.isBigQueryConfigured,
      imports_enabled: !isVercel() && !isDemoMode() && req.auth.tenant === tenant,
    }),

    getHealth: async (_req, res) => res.json({
      status: 'ok',
      auth_mode: authMode,
      bigquery_available: openMode ? await reconciliation.checkBigQueryReady() : reconciliation.isBigQueryConfigured,
      imports_enabled: !isVercel() && !isDemoMode(),
    }),

    getReady: async (req, res) => {
      const provider = await ai.readiness(req.auth.tenant, { probe: Boolean(aiPolicy) });
      const configured = (!aiPolicy || provider.mode === 'cloud' && provider.status !== 'CLOUD_POLICY_DENIED') && ai.cloudConfigured();
      const gemini = { configured, status: configured ? ai.cloudStatus() : 'unconfigured' };
      if (aiPolicy) {
        const local = await probeLocalWorkspace();
        return res.status(local.status === 'ready' ? 200 : 503).json({
          ...local, bigquery: 'disabled', gemini, ai: provider, revision: config.runtime.revision,
        });
      }
      let timer;
      try {
        const bq = reconciliation.getBigQueryClient();
        if (!bq) throw new Error();
        await Promise.race([
          reconciliation.readQuery(bq, {
            query: `SELECT reconciliation_id FROM ${reconciliation.rankedView} WHERE ${reconciliation.scope} LIMIT 1`,
            params: reconciliation.paramsFor(req),
            jobTimeoutMs: 4500,
          }),
          new Promise((_, reject) => { timer = setTimeout(reject, 5000); }),
        ]);
        return res.json({ status: 'ready', bigquery: 'ready', gemini, ai: provider, revision: config.runtime.revision });
      } catch {
        return res.status(503).json({ status: 'unready', bigquery: 'unavailable', gemini, ai: provider, code: 'DATA_SOURCE_UNAVAILABLE' });
      } finally {
        clearTimeout(timer);
      }
    },

    getAiPolicy: (req, res) => {
      if (!aiPolicy || req.auth.tenant !== tenant || !req.auth.user_id) return forbidden(res);
      return res.json(aiPolicy.read(tenant));
    },

    updateAiPolicy: (req, res) => {
      const updated = aiPolicy?.update(req.auth, req.body);
      return updated ? res.json(updated) : forbidden(res);
    },

    getCacheStats: (_req, res) => res.json(cache.stats()),

    getDemoInfo: (req, res) => {
      if (!openMode) return forbidden(res);
      return res.json({
        mode: 'open',
        tenant: req.auth.tenant,
        demo_banner: OPEN_DEMO_BANNER,
        simulated: {
          auth: true,
          mailbox: true,
          mailbox_provider: mailbox?.simulated ? 'simulated' : 'none',
          agent_planner: sandbox ? 'scripted_fixture' : (ai.cloudConfigured() ? 'gemini_live' : 'template_fallback'),
          gemini_configured: ai.cloudConfigured(),
          gmail_enabled: false,
        },
        guardrails: {
          admin_routes_denied: true,
          upload_limit_bytes: OPEN_DEMO_UPLOAD_MAX_BYTES,
          staged_upload_ttl_ms: OPEN_DEMO_STAGE_TTL_MS,
          rate_limits_enabled: true,
          reset_rate_limit_per_minute: 5,
        },
      });
    },

    resetDemo: async (req, res) => {
      if (!openMode) return forbidden(res);
      if (limitReset(req.socket?.remoteAddress || 'unknown', res, 'Too many demo reset requests. Try again shortly.')) return;
      cache.clear();
      imports.reset?.();
      caseOutreach.reset?.();
      reviews.reset?.();
      await reconciliation.clientRegistry.clearRegisteredClients();
      const seeded = await seedDemo?.();
      return res.json({ status: 'reset', tenant, ...(seeded || {}) });
    },

    getLocalReady: async (req, res) => {
      if (isVercel() || isDemoMode() || !req.auth.user_id || req.auth.tenant !== tenant) {
        return res.status(403).json({ error: 'Local readiness is available to named users of the local firm.' });
      }
      const result = await probeLocalWorkspace();
      const provider = await ai.readiness(req.auth.tenant, { probe: Boolean(aiPolicy) });
      return res.status(result.status === 'ready' ? 200 : 503).json({
        ...result,
        web_served: config.runtime.serveWeb,
        gemini_configured: provider.mode === 'cloud' && provider.status !== 'CLOUD_POLICY_DENIED' && ai.cloudConfigured(),
        ai: provider,
        mailbox_configured: Boolean(mailbox),
      });
    },
  };

  if (sandbox) {
    handlers.getAgentSandbox = (_req, res) => res.json(sandbox.state());
    handlers.runAgentSandboxAction = async (req, res) => {
      if (req.auth.case_role !== 'ca') return forbidden(res);
      try {
        await sandbox.act(req.params.action);
        return res.json(sandbox.state());
      } catch (error) {
        return res.status(422).json({ error: error.message });
      }
    };
  }

  return handlers;
}

function registerHealthRoutes(routes, deps) {
  const h = createHealthHandlers(deps);
  routes.get('/session', h.getSession);
  routes.get('/health', h.getHealth);
  routes.get('/ready', h.getReady);
  routes.get('/cache-stats', h.getCacheStats);
  routes.get('/demo/info', h.getDemoInfo);
  routes.post('/demo/reset', h.resetDemo);
  if (h.getAgentSandbox) {
    routes.get('/agent-sandbox', h.getAgentSandbox);
    routes.post('/agent-sandbox/:action', h.runAgentSandboxAction);
  }
  routes.get('/local-ready', h.getLocalReady);
  routes.get('/ai-policy', h.getAiPolicy);
  routes.post('/ai-policy', h.updateAiPolicy);
}

module.exports = { createHealthHandlers, registerHealthRoutes };
