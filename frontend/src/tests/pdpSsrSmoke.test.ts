import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  getProductJsonLd,
  getBreadcrumbJsonLd,
  getFaqPageJsonLd,
  getProductFaqs,
} from "../lib/seo.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const frontendRoot = path.resolve(__dirname, "../..");

test("pdpSsrSmoke: plainText and PDPClient do not import jsdom or isomorphic-dompurify", () => {
  const plainTextSrc = fs.readFileSync(path.join(frontendRoot, "src/lib/plainText.ts"), "utf8");
  const pdpSrc = fs.readFileSync(path.join(frontendRoot, "src/components/catalog/PDPClient.tsx"), "utf8");
  assert.doesNotMatch(plainTextSrc, /^\s*import\b[^\n]*["'](?:isomorphic-dompurify|jsdom)["']/m);
  assert.doesNotMatch(pdpSrc, /^\s*import\b[^\n]*["'](?:isomorphic-dompurify|jsdom|@\/lib\/sanitizeHtml)["']/m);
});

test("pdpSsrSmoke: plainText loads under --no-experimental-require-module without ERR_REQUIRE_ESM", () => {
  const output = execFileSync(
    process.execPath,
    [
      "--no-experimental-require-module",
      "--experimental-strip-types",
      "--input-type=module",
      "-e",
      `import { stripProductDescriptionTags } from "./src/lib/plainText.ts";
       const text = stripProductDescriptionTags("<p>Tailored</p><script>alert(1)</script><scr<script>ipt>x</script>");
       if (text !== "Tailoredx" && !text.startsWith("Tailored")) {
         process.exit(1);
       }
       if (text.includes("<script") || text.includes("alert(")) {
         process.exit(1);
       }
       console.log("OK");`,
    ],
    { cwd: frontendRoot, encoding: "utf8" }
  );
  assert.match(output, /OK/);
});

test("pdpSsrSmoke: production NFT trace for /shop/[slug] excludes jsdom and @exodus/bytes", (t) => {
  const nftPath = path.join(
    frontendRoot,
    ".next/server/app/(storefront)/shop/[slug]/page.js.nft.json"
  );
  if (!fs.existsSync(nftPath)) {
    t.skip("No .next production build present; run npm run build first to verify NFT trace");
    return;
  }
  const nft = JSON.parse(fs.readFileSync(nftPath, "utf8")) as { files?: string[] };
  const forbidden = (nft.files || []).filter((file) =>
    /(?:^|\/|\\)(?:jsdom|isomorphic-dompurify|html-encoding-sniffer|@exodus\/bytes)(?:\/|\\|$)/.test(
      file
    )
  );
  assert.deepStrictEqual(forbidden, []);
});

test("pdpSsrSmoke: ProductGroup JSON-LD and FAQs handle production-shaped and legacy fixtures safely", () => {
  const legacyMinimal = getProductJsonLd({
    name: "Legacy Jacket",
    slug: "legacy-jacket",
    basePrice: 899,
    variants: [
      { size: "M", color: "Navy", stock: 5 },
      { size: "L", color: "Navy", stock: 0, isAvailable: false },
    ],
  });
  assert.strictEqual(legacyMinimal["@type"], "ProductGroup");
  assert.ok(Array.isArray(legacyMinimal.hasVariant));
  assert.strictEqual((legacyMinimal.hasVariant as unknown[]).length, 2);

  const breadcrumbs = getBreadcrumbJsonLd([
    { name: "Home", url: "/" },
    { name: "Shop", url: "/shop" },
    { name: "Legacy Jacket", url: "/shop/legacy-jacket" },
  ]);
  assert.strictEqual(breadcrumbs["@type"], "BreadcrumbList");

  const faqs = getFaqPageJsonLd(
    getProductFaqs({
      name: "Classic 4-Pocket Utility Shirt Jacket",
      slug: "classic-4-pocket-utility-shirt-jacket",
      variants: [{ size: "S" }, { size: "M" }],
    })
  );
  assert.strictEqual(faqs["@type"], "FAQPage");
});
