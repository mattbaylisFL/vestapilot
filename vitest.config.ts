import { defineConfig } from 'vitest/config';

// Plain node environment. Everything under test here is pure: the fit solver,
// charset and layout have no platform dependencies by design, which is what
// makes them cheap to test exhaustively.
//
// The stateful half (the Durable Object, sign-in, OAuth, MCP) is proven end to
// end by test/e2e.mjs against a running instance with a simulated board.
export default defineConfig({
  test: {
    include: ['test/**/*.test.ts', 'src/channels/**/*.test.ts'],
    environment: 'node',
  },
});
