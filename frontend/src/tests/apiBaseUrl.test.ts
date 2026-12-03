import test from "node:test";
import assert from "node:assert/strict";
import { normalizeApiBaseUrl, resolveApiBaseUrl } from "../lib/api.ts";

test("normalizeApiBaseUrl appends the API path when it is missing", () => {
  assert.equal(normalizeApiBaseUrl("http://localhost:5000"), "http://localhost:5000/api");
});

test("normalizeApiBaseUrl preserves an existing API path and removes trailing slashes", () => {
  assert.equal(normalizeApiBaseUrl("http://localhost:5000/api/"), "http://localhost:5000/api");
  assert.equal(normalizeApiBaseUrl("https://api.example.com/API"), "https://api.example.com/API");
});

test("resolveApiBaseUrl uses same-origin /api proxy in production browser while preserving SSR and dev URLs", () => {
  assert.equal(
    resolveApiBaseUrl({
      isBrowser: true,
      nodeEnv: "production",
      configuredApiUrl: "https://samratfashion-tbec.onrender.com/api",
    }),
    "/api"
  );
  assert.equal(
    resolveApiBaseUrl({
      isBrowser: false,
      nodeEnv: "production",
      configuredApiUrl: "https://samratfashion-tbec.onrender.com/api",
    }),
    "https://samratfashion-tbec.onrender.com/api"
  );
  assert.equal(
    resolveApiBaseUrl({ isBrowser: true, nodeEnv: "development" }),
    "http://localhost:5000/api"
  );
  assert.equal(
    resolveApiBaseUrl({ isBrowser: false, nodeEnv: "development" }),
    "http://127.0.0.1:5000/api"
  );
});
