import eslint from '@eslint/js';
import eslintConfigPrettier from 'eslint-config-prettier';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// --- apps/api broker boundaries (S04, D16) -----------------------------------
// The broker client lives in src/messaging only. Publishing goes through the
// outbox relay only; the API process never loads the messaging module.
const amqpLibraries = ['amqplib', 'amqp-connection-manager'].map((name) => ({
  name,
  message: 'Use the messaging module (apps/api/src/messaging) instead.',
}));
const publisherImports = {
  group: [
    '**/messaging/message-bus',
    '**/messaging/amqp-message-bus',
    '**/messaging/in-memory-message-bus',
  ],
  message:
    'Only the outbox relay publishes (D16). Write an outbox row with OutboxService.enqueue(tx, …).',
};
const messagingModuleImport = {
  group: ['**/messaging/messaging.module'],
  message: 'Only the worker connects to the broker; the API writes outbox rows.',
};
const restrictImports = (patterns) => ({
  'no-restricted-imports': ['error', { paths: amqpLibraries, patterns }],
});

export default tseslint.config(
  {
    ignores: ['**/dist/**', '**/dist-worker/**', '**/node_modules/**', '**/.turbo/**'],
  },
  eslint.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['apps/web/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        ...globals.browser,
      },
    },
  },
  {
    files: ['**/*.{spec,test}.{ts,tsx}', '**/__tests__/**/*.{ts,tsx}'],
    languageOptions: {
      globals: {
        ...globals.jest,
      },
    },
  },
  {
    files: ['**/*.{ts,tsx,mjs,cjs}'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['apps/api/{src,test}/**/*.ts'],
    ignores: ['apps/api/src/messaging/**'],
    rules: restrictImports([publisherImports, messagingModuleImport]),
  },
  {
    files: ['apps/api/src/worker.module.ts'],
    rules: restrictImports([publisherImports]),
  },
  {
    files: ['apps/api/src/jobs/outbox-relay.service.ts'],
    rules: restrictImports([messagingModuleImport]),
  },
  {
    // Tests drive the bus and the broker directly.
    files: ['apps/api/src/**/*.spec.ts', 'apps/api/test/**/*.ts'],
    rules: { 'no-restricted-imports': 'off' },
  },
  eslintConfigPrettier,
);
