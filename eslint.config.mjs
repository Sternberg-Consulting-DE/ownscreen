import js from "@eslint/js";
import globals from "globals";
import eslintConfigPrettier from "eslint-config-prettier";

export default [
  {
    ignores: [
      "node_modules/**",
      "branches/**",
      "artifacts/**",
      "test-results/**",
      "playwright-report/**",
      "recordings/**",
      ".test-recordings/**",
      ".qa-recordings/**",
      "verification/**",
      "standalone/native/**/target/**",
      "tools/test/desktop/**/target/**",
      "chrome-extension/vendor/**",
      "companion/web/vendor/**",
    ],
  },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: "latest",
      sourceType: "module",
      globals: {
        ...globals.es2024,
      },
    },
    rules: {
      "max-lines": ["warn", { max: 800, skipBlankLines: true, skipComments: true }],
      "no-unused-vars": ["warn", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
      "no-empty": ["error", { allowEmptyCatch: true }],
      "no-control-regex": "off",
      "preserve-caught-error": "off",
    },
  },
  {
    files: [
      "companion/server.mjs",
      "companion/lib/**/*.mjs",
      "feedback-worker/**/*.mjs",
      "helper/**/*.mjs",
      "tools/**/*.mjs",
      "tests/**/*.mjs",
      "tests/**/*.js",
      "playwright.config.js",
      "eslint.config.mjs",
    ],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
        chrome: "readonly",
      },
    },
  },
  {
    files: ["chrome-extension/**/*.js"],
    languageOptions: {
      globals: {
        ...globals.browser,
        ...globals.webextensions,
        ...globals.worker,
        AudioWorkletProcessor: "readonly",
        registerProcessor: "readonly",
        sampleRate: "readonly",
        MediaStreamTrackProcessor: "readonly",
        MediaStreamTrackGenerator: "readonly",
        VideoFrame: "readonly",
        AudioData: "readonly",
        VideoEncoder: "readonly",
        AudioEncoder: "readonly",
        VideoDecoder: "readonly",
        AudioDecoder: "readonly",
        EncodedVideoChunk: "readonly",
        EncodedAudioChunk: "readonly",
      },
    },
  },
  {
    files: ["companion/web/**/*.js", "standalone/**/*.js", "website/**/*.js"],
    languageOptions: {
      sourceType: "script",
      globals: {
        ...globals.browser,
        ...globals.serviceworker,
      },
    },
    rules: {
      "no-undef": "off",
      "no-unused-vars": "off",
    },
  },
  {
    files: ["standalone/native/ui/shared/*.js", "standalone/native/ui/{captions,ink,layers,speakers,vision}.js"],
    languageOptions: { sourceType: "module" },
  },
  {
    files: ["**/*.cjs"],
    languageOptions: {
      sourceType: "commonjs",
      globals: {
        ...globals.node,
      },
    },
  },
  {
    files: ["tests/**/*.spec.js", "tests/ui-helpers.js", "tools/test/**/*.mjs"],
    rules: {
      "no-undef": "off",
    },
  },
  {
    files: ["tests/backend.test.mjs"],
    rules: {
      "no-empty": "off",
    },
  },
  eslintConfigPrettier,
];
