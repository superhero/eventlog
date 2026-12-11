import stylistic from '@stylistic/eslint-plugin';

// JavaScript layout only. SQL remains owned by the pgFormatter profile.
export default [{
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  plugins: { '@stylistic': stylistic },
  rules: {
    '@stylistic/brace-style': ['error', 'allman', { allowSingleLine: false }],
    '@stylistic/no-trailing-spaces': ['error', { ignoreComments: true }],
    '@stylistic/indent': ['error', 2, { SwitchCase: 1 }],
  },
}];
