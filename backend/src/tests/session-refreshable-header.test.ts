import assert from "node:assert";
import type { Request, Response, NextFunction } from "express";
import { requireAuth } from "../middleware/auth";

function createMockRes() {
  const headers: Record<string, string> = {};
  const res = {
    setHeader(name: string, value: string) {
      headers[name.toLowerCase()] = String(value);
      return res;
    },
    getHeader(name: string) {
      return headers[name.toLowerCase()];
    },
  } as unknown as Response;
  return { res, headers };
}

async function run() {
  // 1. Guest without accessToken and without refreshToken -> 401 + X-Session-Refreshable: false
  {
    const req = { headers: {}, cookies: {} } as unknown as Request;
    const { res, headers } = createMockRes();
    let capturedErr: any = null;
    await requireAuth(req, res, ((err?: any) => {
      capturedErr = err;
    }) as NextFunction);
    assert.strictEqual(capturedErr?.statusCode, 401, "Expected 401 for guest");
    assert.strictEqual(capturedErr?.code, "UNAUTHORIZED", "Expected UNAUTHORIZED code");
    assert.strictEqual(headers["x-session-refreshable"], "false", "Expected X-Session-Refreshable: false when no refreshToken");
  }

  // 2. Missing accessToken WITH refreshToken cookie -> 401 WITHOUT X-Session-Refreshable: false
  {
    const req = { headers: {}, cookies: { refreshToken: "legacy-refresh-token" } } as unknown as Request;
    const { res, headers } = createMockRes();
    let capturedErr: any = null;
    await requireAuth(req, res, ((err?: any) => {
      capturedErr = err;
    }) as NextFunction);
    assert.strictEqual(capturedErr?.statusCode, 401, "Expected 401 when accessToken missing");
    assert.strictEqual(capturedErr?.code, "UNAUTHORIZED", "Expected UNAUTHORIZED code");
    assert.strictEqual(headers["x-session-refreshable"], undefined, "Must NOT set X-Session-Refreshable: false when refreshToken exists");
  }

  console.log("PASS: session-refreshable-header tests (2/2)");
}

run().catch((e) => {
  console.error(e);
  process.exit(1);
});
