import js from "@eslint/js";
import prettierConfig from "eslint-config-prettier";
import reactHooks from "eslint-plugin-react-hooks";
import reactRefresh from "eslint-plugin-react-refresh";
import { defineConfig, globalIgnores } from "eslint/config";
import globals from "globals";
import { fileURLToPath } from "node:url";
import tseslint from "typescript-eslint";

const tsconfigRootDir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig([
  globalIgnores([
    "dist",
    "**/dist/**",
    "node_modules",
    ".next",
    ".next/**",
    "**/.next/**",
    ".next-smoke",
    ".next-smoke/**",
    "**/.next-smoke/**",
    ".airjam",
    ".airjam/**",
    "**/.airjam/**",
    "out",
    "out/**",
    "**/out/**",
    "build",
    "build/**",
    "**/build/**",
    "packages/create-airjam/scaffold-sources/**",
    "packages/bot-lab/**",
    "**/*.json",
    "**/*.css",
  ]),
  {
    files: [
      "packages/*/**/*.{ts,tsx}",
      "packages/*/tests/**/*.{ts,tsx}",
      "scripts/**/*.{ts,tsx}",
      "games/*/visual/**/*.{ts,tsx}",
    ],
    ignores: ["**/dist/**"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: globals.node,
      parserOptions: {
        tsconfigRootDir,
      },
    },
    extends: [js.configs.recommended, tseslint.configs.recommended],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  {
    files: ["games/**/*.{ts,tsx}", "packages/sdk/**/*.{ts,tsx}"],
    ignores: ["**/dist/**"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: globals.browser,
      parserOptions: {
        tsconfigRootDir,
      },
    },
    extends: [
      js.configs.recommended,
      tseslint.configs.recommended,
      reactHooks.configs.flat.recommended,
      reactRefresh.configs.vite,
    ],
    rules: {
      "react-hooks/refs": "off",
      "react-hooks/purity": "off",
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  {
    // The engine, the room core and its protocol are pure: time comes in as an argument,
    // effects go out as values, and every host gets identical behaviour.
    files: [
      "packages/engine/src/**/*.ts",
      "packages/server/src/room/**/*.ts",
      "packages/sdk/src/protocol/room/**/*.ts",
    ],
    // Hosts are what gives the engine its time, sockets and randomness; drawing lives in a page.
    ignores: ["packages/engine/src/hosts/**", "packages/engine/src/drawing/**"],
    rules: {
      "no-restricted-imports": ["error", { patterns: ["node:*"] }],
      "no-restricted-globals": [
        "error",
        "setTimeout",
        "setInterval",
        "setImmediate",
        "queueMicrotask",
        "process",
        "Buffer",
        "performance",
        "crypto",
        "fetch",
      ],
      "no-restricted-properties": [
        "error",
        { object: "Date", property: "now" },
        { object: "Math", property: "random" },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "NewExpression[callee.name='Date']",
          message: "This code is given the time; it never reads a clock.",
        },
        {
          selector: ":function[async=true], AwaitExpression",
          message: "This code is synchronous.",
        },
      ],
    },
  },
  {
    files: ["packages/sdk/**/*.{ts,tsx}"],
    rules: {
      "react-refresh/only-export-components": "off",
      "react-hooks/set-state-in-effect": "off",
    },
  },
  {
    files: ["tests/**/*.{ts,tsx}"],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      globals: globals.node,
      parserOptions: {
        tsconfigRootDir,
      },
    },
    extends: [js.configs.recommended, tseslint.configs.recommended],
    rules: {
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        {
          argsIgnorePattern: "^_",
          varsIgnorePattern: "^_",
          caughtErrorsIgnorePattern: "^_",
          destructuredArrayIgnorePattern: "^_",
          ignoreRestSiblings: true,
        },
      ],
    },
  },
  // Disable ESLint rules that conflict with Prettier
  {
    files: ["**/*.{ts,tsx,js,jsx}"],
    rules: {
      ...prettierConfig.rules,
    },
  },
]);
