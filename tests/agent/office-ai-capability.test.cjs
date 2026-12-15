const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHealthHandlers } = require('../../server/routes/health');

test('real office session serializer distinguishes office administrators, associates and CAs', async () => {
  const tenant = 'synthetic-office';
  const handlers = createHealthHandlers({
    config: { auth: { mode: 'office' }, tenant },
    aiPolicy: {}, reconciliation: { isBigQueryConfigured: false },
  });
  const cases = [
    { case_role: 'associate', admin: true, expected: true },
    { case_role: 'associate', admin: false, expected: false },
    { case_role: 'ca', admin: false, expected: true },
  ];
  for (const { expected, ...role } of cases) {
    let session;
    await handlers.getSession({ auth: { tenant, user_id: 'fixture', clients: [], ...role }, namedFirm: true },
      { json(value) { session = value; } });
    assert.equal(session.can_manage_ai_policy, expected, JSON.stringify(role));
    assert.equal(session.can_approve_mappings, role.case_role === 'ca');
  }
});
