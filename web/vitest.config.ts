import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // node:sqlite still prints an ExperimentalWarning in every worker; keep test output clean.
    execArgv: ['--disable-warning=ExperimentalWarning'],
  },
});
