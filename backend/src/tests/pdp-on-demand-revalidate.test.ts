import http from "node:http";
import { AddressInfo } from "node:net";
import { triggerFrontendRevalidation } from "../controllers/adminCatalogController";

async function runTests(): Promise<void> {
  const originalFrontendUrl = process.env.FRONTEND_URL;
  const originalSecret = process.env.FRONTEND_REVALIDATE_SECRET;
  const originalFetch = global.fetch;

  let passed = 0;
  const check = (condition: boolean, name: string) => {
    if (!condition) {
      throw new Error(`FAIL: ${name}`);
    }
    passed++;
    console.log(`  PASS: ${name}`);
  };

  try {
    // 1. Sends POST to FRONTEND_URL/api/revalidate with Bearer token and { slug }
    {
      let receivedMethod: string | undefined;
      let receivedPath: string | undefined;
      let receivedAuth: string | undefined;
      let receivedBody = "";

      const server = http.createServer((req, res) => {
        receivedMethod = req.method;
        receivedPath = req.url;
        receivedAuth = req.headers.authorization;
        req.on("data", (chunk) => {
          receivedBody += chunk.toString();
        });
        req.on("end", () => {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ success: true }));
        });
      });

      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as AddressInfo).port;

      try {
        process.env.FRONTEND_URL = `http://127.0.0.1:${port}/`;
        process.env.FRONTEND_REVALIDATE_SECRET = "test-revalidate-secret";

        await triggerFrontendRevalidation("classic-mandarin-collar-textured-nehru-jacket");

        check(receivedMethod === "POST", "1.1 uses POST method");
        check(receivedPath === "/api/revalidate", "1.2 strips trailing slash and hits /api/revalidate");
        check(
          receivedAuth === "Bearer test-revalidate-secret",
          "1.3 sends Authorization: Bearer <secret>"
        );
        check(
          JSON.parse(receivedBody).slug === "classic-mandarin-collar-textured-nehru-jacket",
          "1.4 sends JSON body with product slug"
        );
      } finally {
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    }

    // 2. Defaults FRONTEND_URL to https://samratfashion.netlify.app when unset
    {
      delete process.env.FRONTEND_URL;
      process.env.FRONTEND_REVALIDATE_SECRET = "secret-abc";

      let calledUrl = "";
      let calledAuth = "";
      global.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
        calledUrl = typeof input === "string" ? input : input.toString();
        calledAuth = (init?.headers as Record<string, string>)?.Authorization || "";
        return new Response(JSON.stringify({ success: true }), { status: 200 });
      }) as typeof fetch;

      await triggerFrontendRevalidation("test-slug");
      check(
        calledUrl === "https://samratfashion.netlify.app/api/revalidate",
        "2.1 defaults FRONTEND_URL to https://samratfashion.netlify.app"
      );
      check(calledAuth === "Bearer secret-abc", "2.2 sends Bearer secret with default URL");
    }

    // 3. Skips cleanly when FRONTEND_REVALIDATE_SECRET is missing
    {
      delete process.env.FRONTEND_REVALIDATE_SECRET;
      let fetchCalled = false;
      global.fetch = (async () => {
        fetchCalled = true;
        return new Response("{}", { status: 200 });
      }) as typeof fetch;

      await triggerFrontendRevalidation("test-slug");
      check(!fetchCalled, "3.1 skips outbound call when FRONTEND_REVALIDATE_SECRET is unset");
    }

    // 4. Never throws on HTTP 500 or network rejection
    {
      process.env.FRONTEND_REVALIDATE_SECRET = "secret-abc";
      global.fetch = (async () => new Response("error", { status: 500 })) as typeof fetch;
      await triggerFrontendRevalidation("test-slug");
      check(true, "4.1 swallows HTTP 500 response without throwing");

      global.fetch = (async () => {
        throw new Error("ECONNREFUSED");
      }) as typeof fetch;
      await triggerFrontendRevalidation("test-slug");
      check(true, "4.2 swallows network error without throwing");
    }

    // 5. Aborts within <= 5s timeout without throwing
    {
      process.env.FRONTEND_REVALIDATE_SECRET = "secret-abc";
      let aborted = false;
      global.fetch = ((_input: string | URL | Request, init?: RequestInit) => {
        return new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        });
      }) as typeof fetch;

      const started = Date.now();
      await triggerFrontendRevalidation("slow-slug");
      const elapsed = Date.now() - started;
      check(aborted, "5.1 aborts hung request via AbortController");
      check(elapsed >= 4800 && elapsed < 6500, `5.2 timeout fires around 5000ms (actual: ${elapsed}ms)`);
    }

    console.log(`\nAll ${passed} assertions passed.`);
  } finally {
    global.fetch = originalFetch;
    if (originalFrontendUrl === undefined) delete process.env.FRONTEND_URL;
    else process.env.FRONTEND_URL = originalFrontendUrl;
    if (originalSecret === undefined) delete process.env.FRONTEND_REVALIDATE_SECRET;
    else process.env.FRONTEND_REVALIDATE_SECRET = originalSecret;
  }
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
