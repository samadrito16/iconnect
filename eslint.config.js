import eslint from '@eslint/js'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  { ignores: ['dist/**', 'desktop/app/renderer/**', 'desktop/release/**', 'playwright-report/**', 'test-results/**', '**/.wrangler/**', 'public/mediapipe/**'] },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['desktop/**/*.cjs', 'desktop/**/*.mjs'],
    languageOptions: { globals: { URL: 'readonly', Response: 'readonly', Headers: 'readonly', process: 'readonly', fetch: 'readonly', console: 'readonly' } },
  },
  {
    files: ['desktop/**/*.cjs'],
    languageOptions: { globals: { require: 'readonly', module: 'readonly', __dirname: 'readonly' } },
    rules: { '@typescript-eslint/no-require-imports': 'off' },
  },
)
