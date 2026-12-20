import js from '@eslint/js';
import globals from 'globals';

export default [
  { ignores: ['dist/**', 'dist-desktop/**', 'node_modules/**', '.vercel/**', '.agents/**', 'docs/**', 'data/**', 'scratch/**'] },
  js.configs.recommended,
  {
    files: ['**/*.{js,mjs,cjs,jsx}'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: { reportUnusedDisableDirectives: 'off' },
    rules: { 'no-unused-vars': 'off' },
  },
  { files: ['server/ingest/parseFile.js', 'server/services/import-service.js'], rules: { 'no-control-regex': 'off' } },
  { files: ['tests/ingest/gstin-injection.test.js'], rules: { 'no-useless-assignment': 'off', 'no-empty': ['error', { allowEmptyCatch: true }] } },
  {
    files: ['**/*.cjs', 'server/**/*.js', 'api/**/*.js', 'pipeline/**/*.js', 'scripts/**/*.js', 'tests/**/*.js', 'server.js', 'postcss.config.js'],
    languageOptions: { sourceType: 'commonjs' },
  },
];
