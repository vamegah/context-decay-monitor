// ESLint flat config (ESLint 9). The app is plain ES modules for Node 24 (the Forge runtime).
// `npm run lint` runs this on the backend code and tests; `npm run lint:forge` runs Forge's linter.
import js from '@eslint/js';
import globals from 'globals';
export default [
  { ignores: ['node_modules/**', 'coverage/**', '.forge/**', 'src/frontend/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js'],
    languageOptions: { ecmaVersion: 2024, sourceType: 'module', globals: { ...globals.node } },
    rules: { 'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_', ignoreRestSiblings: true }] }
  }
];
