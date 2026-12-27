import stylistic from '@stylistic/eslint-plugin';

// JavaScript layout, and one defect that no test finds: a top-level constant that is read before
// its line stops the module at its start. SQL remains owned by the pgFormatter profile.
export default [{
  languageOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  plugins: { '@stylistic': stylistic },
  rules: {
    '@stylistic/brace-style': ['error', 'allman', { allowSingleLine: false }],
    '@stylistic/no-trailing-spaces': ['error', { ignoreComments: true }],
    '@stylistic/indent': ['error', 2, { SwitchCase: 1 }],
    'no-use-before-define': ['error', { functions: false, classes: true, variables: false }],
  },
}];
