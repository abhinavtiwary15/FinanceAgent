function createMemoryHandlers({ handler, cases }) {
  return {
    recordCaseMemory: handler((req, res) => {
      const result = cases.recordMemory(req, req.params.id);
      return res.status(result.status).json(result.body);
    }),
  };
}

function registerMemoryRoutes(routes, deps) {
  const handlers = createMemoryHandlers(deps);
  routes.post('/cases/:id/memory', handlers.recordCaseMemory);
}

module.exports = { createMemoryHandlers, registerMemoryRoutes };
