import test from "node:test";
import assert from "node:assert/strict";
import {
  clampCategoryZoom,
  clampFocusPercent,
  getCategoryFocalPoint,
  getCategoryImageStyle,
  getCategoryInitials,
  getCategoryObjectPosition,
  isConfiguredNextImageSrc,
  isValidCategoryImageUrl,
} from "../lib/categoryCircle.ts";
import { filterStorefrontCategories } from "../lib/categoryFilter.ts";

test("getCategoryObjectPosition maps focal point 20/80 to '20% 80%'", () => {
  assert.equal(getCategoryObjectPosition(20, 80), "20% 80%");
});

test("getCategoryObjectPosition defaults missing focal points to '50% 50%'", () => {
  assert.equal(getCategoryObjectPosition(undefined, undefined), "50% 50%");
  assert.equal(getCategoryObjectPosition(null, null), "50% 50%");
  assert.equal(getCategoryObjectPosition(Number.NaN, 30), "50% 30%");
  assert.deepEqual(getCategoryFocalPoint(undefined, 75), { x: 50, y: 75 });
});

test("clampFocusPercent and getCategoryObjectPosition clamp out-of-range values to 0-100", () => {
  assert.equal(clampFocusPercent(-15), 0);
  assert.equal(clampFocusPercent(145), 100);
  assert.equal(getCategoryObjectPosition(-25, 220), "0% 100%");
});

test("getCategoryInitials returns first 2 uppercase characters matching CategoryThumbnail", () => {
  assert.equal(getCategoryInitials("Men's Safari Jacket"), "ME");
  assert.equal(getCategoryInitials("Royal Attire"), "RO");
  assert.equal(getCategoryInitials("  "), "CA");
  assert.equal(getCategoryInitials(undefined), "CA");
});

test("isValidCategoryImageUrl accepts http(s) and root-relative paths only", () => {
  assert.equal(isValidCategoryImageUrl("https://res.cloudinary.com/demo/image/upload/v1/cat.jpg"), true);
  assert.equal(isValidCategoryImageUrl("/images/cat.jpg"), true);
  assert.equal(isValidCategoryImageUrl("https://"), false);
  assert.equal(isValidCategoryImageUrl(""), false);
  assert.equal(isValidCategoryImageUrl("javascript:alert(1)"), false);
});

test("isConfiguredNextImageSrc distinguishes configured remote hosts from unconfigured ones", () => {
  assert.equal(isConfiguredNextImageSrc("https://res.cloudinary.com/demo/image/upload/v1/cat.jpg"), true);
  assert.equal(isConfiguredNextImageSrc("https://images.unsplash.com/photo-123"), true);
  assert.equal(isConfiguredNextImageSrc("/images/cat.jpg"), true);
  assert.equal(isConfiguredNextImageSrc("http://localhost:5000/uploads/cat.jpg"), false);
  assert.equal(isConfiguredNextImageSrc("https://example.com/cat.jpg"), false);
});

test("filterStorefrontCategories preserves input displayOrder without re-sorting", () => {
  const orderedCategories = [
    { _id: "1", name: "Royal Attire", slug: "coti-nehru-jacket", status: "ACTIVE" as const, displayOrder: 1, productCount: 2 },
    { _id: "2", name: "Men's Safari Jacket", slug: "mens-safari-jacket", status: "ACTIVE" as const, displayOrder: 2, productCount: 1 },
    { _id: "3", name: "Kurta", slug: "kurta", status: "ACTIVE" as const, displayOrder: 3, productCount: 0 },
  ];

  const filtered = filterStorefrontCategories(orderedCategories);
  assert.deepEqual(
    filtered.map((c) => c.slug),
    ["coti-nehru-jacket", "mens-safari-jacket"]
  );
});

test("clampCategoryZoom defaults missing values to 1 and clamps to [0.5, 3]", () => {
  assert.equal(clampCategoryZoom(undefined), 1);
  assert.equal(clampCategoryZoom(null), 1);
  assert.equal(clampCategoryZoom(Number.NaN), 1);
  assert.equal(clampCategoryZoom(0.1), 0.5);
  assert.equal(clampCategoryZoom(5), 3);
  assert.equal(clampCategoryZoom(1.754), 1.75);
});

test("getCategoryImageStyle uses cover at zoom>=1 and contain when zooming out (<1)", () => {
  assert.deepEqual(getCategoryImageStyle(20, 80, 1), {
    objectFit: "cover",
    objectPosition: "20% 80%",
  });
  assert.deepEqual(getCategoryImageStyle(20, 80, undefined), {
    objectFit: "cover",
    objectPosition: "20% 80%",
  });
  assert.deepEqual(getCategoryImageStyle(20, 80, 1.75), {
    objectFit: "cover",
    objectPosition: "20% 80%",
    transform: "scale(1.75)",
    transformOrigin: "20% 80%",
  });
  assert.deepEqual(getCategoryImageStyle(20, 80, 0.85), {
    objectFit: "contain",
    objectPosition: "20% 80%",
    transform: "scale(0.85)",
    transformOrigin: "50% 50%",
  });
});
