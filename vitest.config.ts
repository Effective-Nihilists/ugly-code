import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    // Installs the node-side UglyNative mock before any test imports ugly-app/native.
    setupFiles: ['./tests/helpers/uglyNativeSetup.ts'],
    include: ['tests/unit/**/*.test.ts', 'tests/unit/**/*.test.tsx'],
    // The git-backed tests take seconds each on a busy machine; the 5 s default failed deploys.
    testTimeout: 30_000,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['shared/**', 'server/**'],
      exclude: ['server/index.ts'],
      thresholds: {
        lines: 90,
        functions: 90,
        branches: 90,
        statements: 90,
      },
    },
  },
});
