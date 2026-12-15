const { createOpenAuthProvider } = require('./open');
const { createTokenAuthProvider } = require('./token');
const { createFirebaseAuthProvider } = require('./firebase');
const { createOfficeAuthProvider } = require('./office');

function resolveAuthProvider(authConfig = {}) {
  const mode = authConfig.openMode ? 'open' : (authConfig.mode || 'token');
  if (mode === 'open') {
    return createOpenAuthProvider();
  }
  if (mode === 'firebase') {
    const stub = createFirebaseAuthProvider();
    if (!stub.enabled) {
      throw new Error('AUTH_MODE=firebase is not enabled; Firebase/SSO verification keys are not configured.');
    }
    return stub;
  }
  if (mode === 'office') return createOfficeAuthProvider(authConfig);
  return createTokenAuthProvider({
    accessUsersJson: authConfig.accessUsersJson,
    revokedTokens: authConfig.revokedTokens,
  });
}

module.exports = {
  resolveAuthProvider,
  createOpenAuthProvider,
  createTokenAuthProvider,
  createFirebaseAuthProvider,
};
