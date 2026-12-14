import js from '@eslint/js';
import globals from 'globals';
import ts from 'typescript-eslint';
const base = {
  ...js.configs.recommended.rules,
  'no-unused-vars': [
    'error',
    { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
  ],
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
  'no-control-regex': 'off',
  'no-constant-condition': 'error',
  'no-debugger': 'error',
  'no-unreachable': 'error',
};
export default [
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/vendor/**', 'artifacts/**', '**/*.min.js', '**/*.d.ts'],
  },
  {
    files: ['**/*.{js,mjs,cjs,jsx,ts,tsx}'],
    languageOptions: {
      ecmaVersion: 'latest',
      parserOptions: { ecmaFeatures: { jsx: true } },
      globals: { ...globals.node, ...globals.browser },
    },
    rules: base,
  },
  {
    files: ['**/*.{ts,tsx,jsx}'],
    languageOptions: { parser: ts.parser },
    plugins: { '@typescript-eslint': ts.plugin },
    rules: {
      'no-undef': 'off',
      'no-unused-vars': 'off',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    files: [
      '**/public/**/*.{js,mjs,jsx,ts,tsx}',
      '**/frontend/**/*.{js,mjs,jsx,ts,tsx}',
      '**/src/**/*.{js,mjs,jsx,ts,tsx}',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            'JSXAttribute[name.name="style"] > JSXExpressionContainer > ObjectExpression > Property[key.name=/^(color|background|backgroundColor|gap|rowGap|columnGap|margin.*|padding.*|border.*Radius|fontSize)$/] > Literal:not([value=/^var[(]--ui-[a-z0-9-]+[)]$/])',
          message: 'Use foundation tokens for inline styles.',
        },
        {
          selector:
            'AssignmentExpression[left.object.property.name="style"][left.property.name=/^(color|background|backgroundColor|padding.*|margin.*|gap|columnGap|rowGap|border.*Radius|fontSize)$/] > Literal:not([value=/^var[(]--ui-[a-z0-9-]+[)]$/])',
          message: 'Use foundation tokens for inline styles.',
        },
      ],
    },
  },
];
