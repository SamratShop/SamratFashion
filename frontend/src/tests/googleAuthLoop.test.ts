import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  BLOCKED_COOKIE_SIGNIN_MESSAGE,
  completeGoogleSignInWithSessionCheck,
} from "../lib/googleAuthSession.ts";

test("Google sign-in stops the silent loop when POST /auth/google succeeds but GET /auth/me returns 401", async () => {
  const setUserCalls: unknown[] = [];
  const navigateCalls: string[] = [];

  const result = await completeGoogleSignInWithSessionCheck({
    postGoogleAuth: async () => ({
      data: {
        success: true,
        data: {
          user: { id: "u1", email: "adityarajk2002@gmail.com", role: "CUSTOMER" },
        },
      },
    }),
    fetchSessionUser: async () => {
      const err = new Error("Request failed with status code 401") as Error & {
        response?: { status: number };
      };
      err.response = { status: 401 };
      throw err;
    },
    setUser: (user) => setUserCalls.push(user),
    navigate: (target) => navigateCalls.push(target),
    resolveRedirect: () => "/account",
  });

  assert.deepStrictEqual(result, {
    ok: false,
    reason: "COOKIE_BLOCKED",
    message: BLOCKED_COOKIE_SIGNIN_MESSAGE,
  });
  assert.strictEqual(setUserCalls.length, 0, "Must NOT call setUser when /auth/me returns 401");
  assert.strictEqual(navigateCalls.length, 0, "Must NOT redirect to /account when /auth/me returns 401");
});

test("Google sign-in sets user and redirects only after GET /auth/me confirms session cookie", async () => {
  const setUserCalls: unknown[] = [];
  const navigateCalls: string[] = [];
  const sessionUser = { id: "u1", email: "adityarajk2002@gmail.com", role: "CUSTOMER" };

  const result = await completeGoogleSignInWithSessionCheck({
    postGoogleAuth: async () => ({
      data: {
        success: true,
        data: { user: sessionUser },
      },
    }),
    fetchSessionUser: async () => ({
      data: {
        data: { user: sessionUser },
      },
    }),
    setUser: (user) => setUserCalls.push(user),
    navigate: (target) => navigateCalls.push(target),
    resolveRedirect: () => "/account",
  });

  assert.deepStrictEqual(result, { ok: true });
  assert.deepStrictEqual(setUserCalls, [sessionUser]);
  assert.deepStrictEqual(navigateCalls, ["/account"]);
});

test("next.config.ts proxies /api/* to Render and authController sets SameSite=Lax", () => {
  const nextConfigPath = path.resolve(import.meta.dirname, "../../next.config.ts");
  const nextConfigSrc = fs.readFileSync(nextConfigPath, "utf-8");
  assert.match(nextConfigSrc, /source:\s*["']\/api\/:path\*["']/);
  assert.match(nextConfigSrc, /https:\/\/samratfashion-tbec\.onrender\.com/);

  const authControllerPath = path.resolve(
    import.meta.dirname,
    "../../../backend/src/controllers/authController.ts"
  );
  const authControllerSrc = fs.readFileSync(authControllerPath, "utf-8");
  assert.match(authControllerSrc, /sameSite:\s*["']lax["']/);
});
