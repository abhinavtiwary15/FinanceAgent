const { OPEN_DEMO_USER } = require('../../config/open-demo');

function createOpenAuthProvider() {
  return {
    name: 'open',
    enabled: true,
    authenticate(_req) {
      return {
        ok: true,
        rateLimitKey: null,
        user: OPEN_DEMO_USER,
        namedFirm: true,
        caseMembers: client => (OPEN_DEMO_USER.clients.includes(client)
          ? [{ user_id: OPEN_DEMO_USER.user_id, role: OPEN_DEMO_USER.case_role }]
          : []),
      };
    },
  };
}

module.exports = { createOpenAuthProvider };
