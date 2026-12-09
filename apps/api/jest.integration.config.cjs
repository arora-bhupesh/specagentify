/**
 * API integration tests: real Nest app + real Postgres (docker compose or the
 * CI service). Each run migrates a throwaway schema and drops it afterwards.
 * @type {import('jest').Config}
 */
module.exports = {
  moduleFileExtensions: ['js', 'json', 'ts'],
  moduleNameMapper: {
    '^@specagentify/shared$': '<rootDir>/../../packages/shared/src/index.ts',
    '^@specagentify/database$': '<rootDir>/../../packages/database/src/index.ts',
    '^@specagentify/tool-engine$': '<rootDir>/../../packages/tool-engine/src/index.ts',
  },
  rootDir: '.',
  testMatch: ['<rootDir>/test/integration/**/*.int-spec.ts'],
  transform: {
    '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/test/tsconfig.json' }],
  },
  globalSetup: '<rootDir>/test/integration/global-setup.ts',
  globalTeardown: '<rootDir>/test/integration/global-teardown.ts',
  setupFiles: ['<rootDir>/test/integration/setup-env.ts'],
  testEnvironment: 'node',
  testTimeout: 30_000,
};
