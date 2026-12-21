import js from '@eslint/js';
import globals from 'globals';
import react from 'eslint-plugin-react';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefreshModule from 'eslint-plugin-react-refresh';

const reactRefresh = reactRefreshModule.default ?? reactRefreshModule;

export default [
  { ignores: ['dist/**', 'node_modules/**', 'agents-memory/**', '.superpowers/**'] },
  js.configs.recommended,
  {
    files: ['src/**/*.{js,jsx}'],
    languageOptions: {
      globals: globals.browser,
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    plugins: {
      react,
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.flat.recommended.rules,
      'react/jsx-uses-vars': 'error',
      'react-refresh/only-export-components': [
        'error',
        { allowConstantExport: true, allowCompoundComponents: true, allowExportNames: ['modelKey'] },
      ],
    },
  },
  {
    files: ['desktop/**/*.{js,mjs,cjs}', 'test/**/*.mjs', '*.{js,mjs,cjs}'],
    languageOptions: { globals: globals.node },
  },
];
