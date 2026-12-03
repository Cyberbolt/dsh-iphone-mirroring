import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    // Engine tests spawn the fake MCP server and exercise real timeouts.
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
