function createIntakeHandlers({ publicIntake, handler, clientIntake, now }) {
  const send = (res, result) => res.status(result.status).json(result.body);

  publicIntake.use((req, res, next) => {
    res.set('Cache-Control', 'no-store').set('Referrer-Policy', 'no-referrer');
    if (clientIntake.limitPublicIntake(req.socket.remoteAddress || 'unknown', res, 'Too many upload requests. Try again shortly.', now())) {
      return;
    }
    return next();
  });

  return {
    getPublicIntake: (req, res) => {
      try {
        const request = clientIntake.authorize(req, res);
        if (!request) return;
        const { client, period, kinds, expires_at } = request;
        return res.json({ client, period, kinds, expires_at, receipts: clientIntake.intakeReceipts(request) });
      } catch {
        return res.status(503).json({ error: 'Client upload links are unavailable in this deployment.' });
      }
    },
    uploadPublicIntake: clientIntake.receivePublicUpload(),
    listIntakeRequests: handler((req, res) => send(res, clientIntake.listRequests(req, req.params.id))),
    createIntakeRequest: handler((req, res) =>
      send(res, clientIntake.createRequest(req, req.params.id, req.body?.kinds))),
    revokeIntakeRequest: handler((req, res) =>
      send(res, clientIntake.revokeRequest(req, req.params.id, req.params.requestId))),
    finishPublicIntake: () => {
      publicIntake.use((_req, res) => res.status(404).json({ error: 'This upload link is invalid, expired, or revoked.' }));
    },
  };
}

function registerIntakeRoutes(routes, deps) {
  const handlers = createIntakeHandlers(deps);
  deps.publicIntake.get('/', handlers.getPublicIntake);
  deps.publicIntake.post('/:kind', handlers.uploadPublicIntake);
  handlers.finishPublicIntake();

  routes.get('/close-periods/:id/intake-requests', handlers.listIntakeRequests);
  routes.post('/close-periods/:id/intake-requests', handlers.createIntakeRequest);
  routes.post('/close-periods/:id/intake-requests/:requestId/revoke', handlers.revokeIntakeRequest);
}

module.exports = { createIntakeHandlers, registerIntakeRoutes };
