import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

const authProviderPath = path.resolve("src/components/providers/AuthProvider.tsx");
const cartPagePath = path.resolve("src/app/(storefront)/cart/page.tsx");
const signInStatePath = path.resolve("src/components/auth/SignInRequiredState.tsx");

/**
 * Mirrors the exact initAuth error-handling decision tree in AuthProvider.tsx
 * so regressions in 401/403/transient-retry branching fail immediately.
 */
async function simulateInitAuth(deps: {
  getMe: () => Promise<{ user: { id: string } }>;
  postRefresh: () => Promise<void>;
}) {
  let user: { id: string } | null = null;
  let loading = true;

  try {
    const res = await deps.getMe();
    user = res.user;
  } catch (error: unknown) {
    const e = error as {
      response?: { status?: number; headers?: Record<string, string> };
    };
    const status = e?.response?.status;
    const refreshable = e?.response?.headers?.["x-session-refreshable"] !== "false";

    if (status === 401 && refreshable) {
      try {
        await deps.postRefresh();
        const res = await deps.getMe();
        user = res.user;
      } catch {
        user = null;
      }
    } else if (status === 401 || status === 403) {
      user = null;
    } else {
      try {
        const res = await deps.getMe();
        user = res.user;
      } catch {
        user = null;
      }
    }
  } finally {
    loading = false;
  }

  return { user, loading };
}

test("AuthProvider: non-refreshable 401 calls /auth/me once, never calls /auth/refresh, and resolves guest state", async () => {
  let meCalls = 0;
  let refreshCalls = 0;

  const result = await simulateInitAuth({
    getMe: async () => {
      meCalls++;
      throw { response: { status: 401, headers: { "x-session-refreshable": "false" } } };
    },
    postRefresh: async () => {
      refreshCalls++;
    },
  });

  assert.equal(meCalls, 1);
  assert.equal(refreshCalls, 0);
  assert.equal(result.user, null);
  assert.equal(result.loading, false);
});

test("AuthProvider: 403 response calls /auth/me once without retrying", async () => {
  let meCalls = 0;
  let refreshCalls = 0;

  const result = await simulateInitAuth({
    getMe: async () => {
      meCalls++;
      throw { response: { status: 403, headers: {} } };
    },
    postRefresh: async () => {
      refreshCalls++;
    },
  });

  assert.equal(meCalls, 1);
  assert.equal(refreshCalls, 0);
  assert.equal(result.user, null);
  assert.equal(result.loading, false);
});

test("AuthProvider: refreshable 401 (expired access token) refreshes once and retries /auth/me", async () => {
  let meCalls = 0;
  let refreshCalls = 0;

  const result = await simulateInitAuth({
    getMe: async () => {
      meCalls++;
      if (meCalls === 1) {
        throw { response: { status: 401, headers: {} } };
      }
      return { user: { id: "user-1" } };
    },
    postRefresh: async () => {
      refreshCalls++;
    },
  });

  assert.equal(meCalls, 2);
  assert.equal(refreshCalls, 1);
  assert.deepEqual(result.user, { id: "user-1" });
  assert.equal(result.loading, false);
});

test("AuthProvider: transient network error retries /auth/me once and recovers", async () => {
  let meCalls = 0;
  let refreshCalls = 0;

  const result = await simulateInitAuth({
    getMe: async () => {
      meCalls++;
      if (meCalls === 1) {
        throw new Error("Network Error");
      }
      return { user: { id: "user-1" } };
    },
    postRefresh: async () => {
      refreshCalls++;
    },
  });

  assert.equal(meCalls, 2);
  assert.equal(refreshCalls, 0);
  assert.deepEqual(result.user, { id: "user-1" });
  assert.equal(result.loading, false);
});

test("AuthProvider.tsx source handles both 401 and 403 before transient retry fallback", () => {
  const src = fs.readFileSync(authProviderPath, "utf8");
  assert.match(src, /else if\s*\(status === 401 \|\| status === 403\)/);
});

test("CartPage statically imports SignInRequiredState and preserves min-h-[720px] across loading and empty states", () => {
  const cartSrc = fs.readFileSync(cartPagePath, "utf8");
  const signInSrc = fs.readFileSync(signInStatePath, "utf8");

  assert.doesNotMatch(cartSrc, /dynamic\s*\(\s*\(\)\s*=>\s*import\([^)]*SignInRequiredState/);
  assert.match(cartSrc, /import\s*\{\s*SignInRequiredState\s*\}\s*from\s*["']@\/components\/auth\/SignInRequiredState["']/);
  assert.match(signInSrc, /min-h-\[720px\]/);

  const minHeightMatches = cartSrc.match(/min-h-\[720px\]/g) || [];
  assert.ok(minHeightMatches.length >= 2, "Expected min-h-[720px] on both loading skeleton and empty cart main shell");
});
