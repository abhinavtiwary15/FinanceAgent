/**
 * Disabled Firebase/SSO authentication provider stub.
 * Fails closed whenever invoked until external identity verification keys are integrated.
 */
function createFirebaseAuthProvider() {
  return {
    name: 'firebase',
    enabled: false,
    authenticate(_req) {
      return {
        ok: false,
        status: 503,
        code: 'AUTH_PROVIDER_UNAVAILABLE',
        error: 'Firebase/SSO authentication provider is not enabled in this deployment.',
      };
    },
  };
}

module.exports = { createFirebaseAuthProvider };
