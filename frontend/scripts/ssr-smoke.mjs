/**
 * Production SSR smoke test against a built Next.js server (`next start`).
 * Run after `npm run build` to verify product pages, variant URLs, Googlebot UA,
 * SSR product content, canonical links, and ProductGroup JSON-LD.
 */
import { spawn } from "node:child_process";
import assert from "node:assert/strict";

const PORT = Number(process.env.SMOKE_PORT || 3199);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const PRODUCT_SLUGS = [
  "classic-4-pocket-utility-shirt-jacket",
  "classic-mandarin-collar-textured-nehru-jacket",
  "classic-4-pocket-safari-style-modi-jacket",
];

async function waitForServer(timeoutMs = 20000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`${BASE_URL}/robots.txt`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error(`Timed out waiting for next start on ${BASE_URL}`);
}

async function checkPage(path, headers = {}) {
  const res = await fetch(`${BASE_URL}${path}`, { headers });
  const html = await res.text();
  assert.strictEqual(res.status, 200, `Expected HTTP 200 for ${path}, got ${res.status}`);
  assert.ok(!html.includes("__next_error__"), `Found __next_error__ in ${path}`);
  assert.ok(html.includes('"@type":"ProductGroup"') || html.includes('"@type":"Product"'), `Missing ProductGroup/Product JSON-LD in ${path}`);
  assert.ok(html.includes('rel="canonical"'), `Missing canonical link in ${path}`);
  assert.ok(html.includes('id="main-content"'), `Missing SSR main content in ${path}`);
}

async function main() {
  const server = spawn(process.execPath, ["node_modules/next/dist/bin/next", "start", "-p", String(PORT)], {
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NEXT_PUBLIC_SITE_URL: process.env.NEXT_PUBLIC_SITE_URL || "https://virasatclub.com",
      NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL || "https://samratfashion-tbec.onrender.com/api",
    },
  });

  try {
    await waitForServer();
    for (const slug of PRODUCT_SLUGS) {
      await checkPage(`/shop/${slug}`);
      await checkPage(`/shop/${slug}`, {
        "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
      });
    }
    await checkPage(`/shop/${PRODUCT_SLUGS[0]}?color=Rust+Brown&size=XL`);
    await checkPage(`/shop/${PRODUCT_SLUGS[0]}?color=InvalidColor&size=XXXL`);

    const notFoundRes = await fetch(`${BASE_URL}/shop/nonexistent-product-slug-12345`);
    assert.strictEqual(notFoundRes.status, 404, "Expected 404 for nonexistent product slug");
    console.log("ALL SSR SMOKE CHECKS PASSED");
  } finally {
    server.kill();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
