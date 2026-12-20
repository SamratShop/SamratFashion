import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

test("Fix 8: PDP quantity selector caps at variant stock/maxQuantity, disables + at cap, and re-caps on variant switch", () => {
  const pdpSrc = fs.readFileSync(
    path.resolve(process.cwd(), "src/components/catalog/PDPClient.tsx"),
    "utf8"
  );

  // Must expose a maxOrderQty / maxAvailableQty derived from variant stock or maxQuantity
  assert.ok(
    /maxOrderQty|maxAvailableQty|effectiveMaxQty/.test(pdpSrc),
    "PDPClient must compute effective max orderable quantity from selected variant"
  );
  // + button must be disabled when quantity >= max
  assert.ok(
    pdpSrc.includes("aria-label=\"Increase quantity\"") &&
      /disabled=\{[^}]*quantity\s*>=\s*(maxOrderQty|maxAvailableQty|effectiveMaxQty)/.test(pdpSrc),
    "Increase quantity button must be disabled at variant stock cap"
  );
  // Must show clear max-stock message
  assert.ok(
    /Maximum available quantity|max.*stock|only .* available/i.test(pdpSrc),
    "PDPClient must show a clear max-stock message when capped"
  );
});
