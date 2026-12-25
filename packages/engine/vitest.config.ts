import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    environment: "node",
    // Matches are played in virtual time, so how long one takes to compute
    // says only how busy the machine is.
    testTimeout: 120_000,
  },
});
