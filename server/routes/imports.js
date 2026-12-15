function createImportHandlers(imports) {
  return {
    stagePurchaseRegister: [imports.enabled, imports.handle((req, res) => imports.stageUpload(req, res, 'pr'), true)],
    stageGstr2b: [imports.enabled, imports.handle((req, res) => imports.stageUpload(req, res, 'gstr2b'), true)],
    savePurchaseRegisterMapping: [imports.enabled, imports.handle((req, res) => imports.saveMapping(req, res))],
    ingestImport: [imports.enabled, imports.handle((req, res) => imports.ingest(req, res), true)],
    getImport: [imports.enabled, imports.handle((req, res) => imports.getImport(req, res))],
    getImportSource: [imports.enabled, imports.handle((req, res) => imports.getSourceDocument(req, res), true)],
    listImportExceptions: [imports.enabled, imports.handle((req, res) => imports.getExceptions(req, res))],
    getImportResults: [imports.enabled, imports.handle((req, res) => imports.getResults(req, res))],
  };
}

function registerImportRoutes(routes, imports) {
  const handlers = createImportHandlers(imports);
  routes.post('/purchase-register/upload', ...handlers.stagePurchaseRegister);
  routes.post('/gstr2b/upload', ...handlers.stageGstr2b);
  routes.post('/purchase-register/save-mapping', ...handlers.savePurchaseRegisterMapping);
  routes.post('/purchase-register/ingest', ...handlers.ingestImport);
  routes.get('/imports/:id', ...handlers.getImport);
  routes.get('/imports/:id/source', ...handlers.getImportSource);
  routes.get('/import-exceptions', ...handlers.listImportExceptions);
  routes.get('/imports/:id/results', ...handlers.getImportResults);
}

module.exports = { createImportHandlers, registerImportRoutes };
