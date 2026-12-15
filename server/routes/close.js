function createCloseHandlers({ handler, firmClose, closePack }) {
  const send = (res, result) => res.status(result.status).json(result.body);

  return {
    listClosePeriods: handler((req, res) => send(res, firmClose.listClosePeriods(req, req.query.offset))),
    listPeriodCases: handler((req, res) => send(res, firmClose.listPeriodCases(req, req.params.id))),
    listCloseMembers: handler((req, res) => send(res, firmClose.listMembers(req, req.params.client))),
    assignClosePeriod: handler((req, res) => send(res, firmClose.assignPeriod(req))),
    handoffCase: handler((req, res) => send(res, firmClose.handoffCase(req, req.params.id))),
    previewClosePack: handler((req, res) => send(res, closePack.previewPack(req, req.params.id))),
    saveGstr3bCheck: handler((req, res) => send(res, closePack.saveGstr3bCheck(req, req.params.id))),
    signClosePack: handler((req, res) => send(res, closePack.signPack(req, req.params.id))),
    readClosePackVersion: handler((req, res) => {
      const result = closePack.readPackVersion(req, req.params.id, req.params.version);
      if (result.attachment) res.attachment(result.attachment);
      return send(res, result);
    }),
  };
}

function registerCloseRoutes(routes, deps) {
  const handlers = createCloseHandlers(deps);
  routes.get('/close-periods', handlers.listClosePeriods);
  routes.get('/close-periods/:id/cases', handlers.listPeriodCases);
  routes.get('/close-members/:client', handlers.listCloseMembers);
  routes.post('/close-periods', handlers.assignClosePeriod);
  routes.post('/cases/:id/handoff', handlers.handoffCase);
  routes.get('/close-periods/:id/pack', handlers.previewClosePack);
  routes.post('/close-periods/:id/gstr3b-check', handlers.saveGstr3bCheck);
  routes.post('/close-periods/:id/pack/sign', handlers.signClosePack);
  routes.get('/close-periods/:id/pack/:version', handlers.readClosePackVersion);
}

module.exports = { createCloseHandlers, registerCloseRoutes };
