import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['**/dist/**', '**/node_modules/**', '**/.local/**', '**/generated/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx}'],
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', {argsIgnorePattern:'^_', caughtErrorsIgnorePattern:'^_'}],
      '@typescript-eslint/no-empty-object-type': ['error', {allowInterfaces:'with-single-extends'}],
      'no-console': 'off',
    },
  },
  {
    files:['apps/web/src/**/*.{ts,tsx}'],
    rules:{'no-restricted-imports':['error',{patterns:['**/db/**','**/domain/**','**/adapters/**','**/api/src/**','**/worker/**','node:*']}]},
  },
  {
    files:['packages/**/*.ts'],
    rules:{'no-restricted-imports':['error',{patterns:['**/apps/**']}]},
  },
)
