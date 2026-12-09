/** @type {import('jest').Config} */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  moduleNameMapper: {
    '^@specagentify/shared$': '<rootDir>/../../../packages/shared/src/index.ts',
    '^@specagentify/database$': '<rootDir>/../../../packages/database/src/index.ts',
    '^@specagentify/tool-engine$':
      '<rootDir>/../../../packages/tool-engine/src/index.ts',
  },
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  transform: {
    '^.+\\.ts$': 'ts-jest',
  },
  setupFiles: ['<rootDir>/../test/setup-unit.ts'],
  collectCoverageFrom: ['**/*.(t|j)s'],
  coverageDirectory: '../coverage',
  testEnvironment: 'node',
};
