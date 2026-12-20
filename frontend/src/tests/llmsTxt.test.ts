import { test } from "node:test";
import assert from "node:assert";

const SYNTHETIC_CATALOG = {
  success: true,
  data: {
    items: [
      {
        name: "Classic Mandarin Collar Textured Nehru Jacket",
        slug: "classic-mandarin-collar-textured-nehru-jacket",
        description: "<p>Structured mandarin collar Nehru jacket.</p>",
        basePrice: 799,
        mrp: 1599,
        status: "ACTIVE",
        variants: [{ size: "M", color: "Navy Blue", stock: 5, isAvailable: true }],
      },
      {
        name: "Classic 4-Pocket Safari Style Modi Jacket",
        slug: "classic-4-pocket-safari-style-modi-jacket",
        description: "Tailored 4-pocket Safari-style Modi jacket.",
        basePrice: 649,
        status: "ACTIVE",
        variants: [{ size: "L", color: "Steel Grey", stock: 3, isAvailable: true }],
      },
      {
        name: "Testing Product Fixture",
        slug: "testing-product",
        basePrice: 1,
        status: "ACTIVE",
        variants: [{ size: "M", color: "Black", stock: 1, isAvailable: true }],
      },
      {
        name: "Draft Hidden Jacket",
        slug: "draft-hidden-jacket",
        basePrice: 999,
        status: "DRAFT",
        variants: [{ size: "M", color: "Black", stock: 1, isAvailable: true }],
      },
    ],
  },
};

test("llms.txt route returns 200 with deterministic catalog pricing and filters test/draft items", async () => {
  process.env.NEXT_PUBLIC_API_URL = "http://127.0.0.1:1/api";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(SYNTHETIC_CATALOG), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;

  try {
    const { GET } = await import("../app/llms.txt/route.ts");
    const response = await GET();
    assert.strictEqual(response.status, 200);

    const contentType = response.headers.get("content-type");
    assert.ok(contentType?.includes("text/plain"), `Expected text/plain, got: ${contentType}`);

    const text = await response.text();

    assert.ok(text.includes("# Virasat Club"));
    assert.ok(text.includes("Nehru jackets, coti, Modi jackets"));
    assert.ok(text.includes("Pan-India delivery"));
    assert.ok(text.includes("Cash on Delivery (COD) is currently unavailable"));
    assert.ok(!text.includes("Cash on Delivery (COD) available"));
    assert.ok(text.includes("7-day easy returns"));
    assert.ok(text.includes("support@virasatclub.com"));
    assert.ok(text.includes("+91-93691-00487"));
    assert.ok(text.includes("Login is required for ordering") || text.includes("no guest checkout"));

    assert.ok(text.includes("https://virasatclub.com/shop"));
    assert.ok(text.includes("https://virasatclub.com/offers"));
    assert.ok(text.includes("https://virasatclub.com/support"));
    assert.ok(text.includes("https://virasatclub.com/shipping-returns"));
    assert.ok(text.includes("https://virasatclub.com/terms"));
    assert.ok(text.includes("https://virasatclub.com/privacy"));

    // Exact product-to-price associations from synthetic fixture
    assert.match(text, /### Classic Mandarin Collar Textured Nehru Jacket[\s\S]*?- Price: ₹799/);
    assert.match(text, /### Classic Mandarin Collar Textured Nehru Jacket[\s\S]*?- MRP: ₹1,599/);
    assert.match(text, /### Classic 4-Pocket Safari Style Modi Jacket[\s\S]*?- Price: ₹649/);

    // Testing and draft products must NOT be present
    assert.ok(!text.includes("Testing Product Fixture"));
    assert.ok(!text.includes("testing-product"));
    assert.ok(!text.includes("Draft Hidden Jacket"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("llms.txt route falls back to deterministic FALLBACK_PRODUCTS when catalog API is empty or fails", async () => {
  process.env.NEXT_PUBLIC_API_URL = "http://127.0.0.1:1/api";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify({ success: true, data: { items: [] } }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;

  try {
    const { GET } = await import("../app/llms.txt/route.ts");
    const response = await GET();
    assert.strictEqual(response.status, 200);
    const text = await response.text();
    assert.match(text, /### Classic Mandarin Collar Textured Nehru Jacket[\s\S]*?- Price: ₹500/);
    assert.match(text, /### Classic 4-Pocket Safari Style Modi Jacket[\s\S]*?- Price: ₹400/);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("llms-full.txt route returns 200 with full product details, FAQs, and key pages", async () => {
  process.env.NEXT_PUBLIC_API_URL = "http://127.0.0.1:1/api";
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response(JSON.stringify(SYNTHETIC_CATALOG), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    })) as typeof fetch;

  try {
    const { GET } = await import("../app/llms-full.txt/route.ts");
    const response = await GET();
    assert.strictEqual(response.status, 200);

    const contentType = response.headers.get("content-type");
    assert.ok(contentType?.includes("text/plain"), `Expected text/plain, got: ${contentType}`);

    const text = await response.text();

    assert.ok(text.includes("# Virasat Club"));
    assert.ok(text.includes("## Key Information"));
    assert.ok(text.includes("## Key Pages & Navigation"));
    assert.ok(text.includes("## Full Product Catalog & Specifications"));

    assert.match(text, /Classic Mandarin Collar Textured Nehru Jacket[\s\S]*?₹799/);
    assert.match(text, /Classic 4-Pocket Safari Style Modi Jacket[\s\S]*?₹649/);

    assert.ok(text.includes("Frequently Asked Questions"));
    assert.ok(text.includes("How do I choose the right Classic Mandarin Collar Textured Nehru Jacket size?"));
    assert.ok(text.includes("Variant Details"));

    assert.ok(text.includes("https://virasatclub.com/shop"));
    assert.ok(text.includes("https://virasatclub.com/support"));

    assert.ok(!text.includes("testing-product"));
    assert.ok(!text.includes("Draft Hidden Jacket"));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
