# Technical SEO & Google Merchant Center Audit Report — Virasat Club

## 1. Executive Summary

An independent end-to-end audit was performed across the Virasat Club storefront (`Next.js App Router`), backend API (`Express.js` / `MongoDB`), structured data, variant URLs, pricing/inventory pipelines, caching, image processing, and security headers.

**Critical and High-severity issues identified during the audit were fixed in code** and verified via unit tests, isolated development-database integration tests, TypeScript checks, and production builds. Production database validation and Google Search Console / Merchant Center account configuration remain pending deployment.

---

## 2. Verified Findings & Resolutions

| ID | Severity | Finding | Root Cause & Affected Files | Fix Implemented | Verification |
| :--- | :--- | :--- | :--- | :--- | :--- |
| **F-01** | **Critical** | Variant pricing mismatch when `discount > 0` | `PDPClient.tsx` & `ProductCard.tsx` computed `basePrice + additionalPrice` without applying `product.discount`, contradicting `PricingService.calculateItemPricing`, `ProductGroup` JSON-LD, and Merchant XML feed. | Unified both components onto `computeEffectiveSellingPrice()` from `frontend/src/lib/seo.ts`. | Unit tests + TypeScript |
| **F-02** | **Critical** | `ProductGroup` missing for multi-variant products (Phase 1) | `getProductJsonLd()` emitted a single `Product` & `Offer` using `variants[0]?.sku`, hardcoded dates, and fabricated `mpn`. | Implemented `ProductGroup` (`productGroupID`, `variesBy`, `hasVariant`) for multi-variant products and standalone `Product` for single-SKU items; removed fabricated `mpn` and hardcoded dates. | `seo.test.ts` (17/17 pass) |
| **F-03** | **Critical** | No automated Google Merchant Center feed (Phase 1) | `/api/catalog/products` stripped `variants.sku` & `variants.stock`; no XML feed endpoint existed. | Added `GET /api/catalog/merchant-feed` and `/feeds/google-merchant.xml` RSS 2.0 XML route with `StoreSettings` shipping sync, LKG fallback, and HTTP `503` on outage. | `seo-merchant-feed.test.ts` + `seo.test.ts` |
| **F-04** | **High** | `sharp` stripped IPTC metadata on upload | `ImageService.optimizeAdminUpload` re-encoded uploads to WebP/JPEG without `.keepMetadata()`, stripping IPTC `DigitalSourceType` tags required for AI-generated images. | Added `.keepMetadata()` to the `sharp` pipeline in `backend/src/services/image/ImageService.ts`. | Source inspection + backend build |
| **F-05** | **High** | Cache invalidation gaps on stock & shipping updates | `InventoryAllocationService` and `storeSettingsController` did not call `invalidateCatalogCache()`; `/api/revalidate` did not clear the feed module cache. | Added `invalidateCatalogCache()` on stock reserve/release and store settings updates, plus `clearMerchantFeedCache()` in `frontend/src/lib/merchantFeedCache.ts` invoked by `/api/revalidate`. | Source inspection + build |
| **F-06** | **High** | GTIN lacked GS1 check-digit validation | `catalogValidation.ts` only checked 8/12/13/14-digit length; invalid check digits would cause Merchant Center disapprovals. | Added `isValidGtin()` GS1 modulo-10 check-digit validation in both `catalogValidation.ts` and `merchantFeed.ts`. | `seo.test.ts` + `seo-merchant-feed.test.ts` |
| **F-07** | **High** | Hardcoded specs, Nehru-only copy & hidden tab panels | `PDPClient.tsx` hardcoded 3 pockets, 5-button closure, satin lining, model height, Nehru care text, dropped non-Nehru sizing FAQs, and unmounted inactive tabs. | Replaced with DB-driven `specifications`, SSR-visible tab panels, category-agnostic FAQs, and colour-aware image alt text. | Source inspection + `seo.test.ts` |
| **F-08** | **High** | Variant URLs hydrated client-side only | `shop/[slug]/page.tsx` ignored `searchParams` (`color`, `size`), and `PDPClient.tsx` had case-sensitive size/color lookup. | Hydrated `color` and `size` server-side in `ProductPage` and `generateMetadata` while keeping canonical at `/shop/[slug]`. | Source inspection + TypeScript |
| **F-09** | **High** | Sitemap 100-product cap & hardcoded fallbacks | `sitemap.ts` fetched `limit=100` without pagination and fell back to 2 hardcoded slugs. | Implemented full pagination, removed fallback slugs, deduplicated URLs, and added `/collections/[slug]`. | Source inspection + build |
| **F-10** | **Medium** | Orphan `/collections/[slug]` & duplicate category canonical | Navbar/Footer/CategoryPillNav linked to `/shop?category=...`, while sitemap linked to `/collections/[slug]`. | Updated `CategoryPillNav.tsx` and `Footer.tsx` to link to `/collections/[slug]` and pointed `/shop?category=...` canonical to `/collections/[slug]`. | Source inspection + build |
| **F-11** | **Medium** | Legacy Vercel redirect & private `X-Robots-Tag` | `next.config.ts` redirected to `samratfashion.netlify.app` and omitted `X-Robots-Tag` on `/account/*`, `/cart`, `/checkout`, `/login`, `/register`, `/track/*`. | Updated redirect to `https://virasatclub.com/:path*` and added `X-Robots-Tag: noindex, nofollow, noarchive` headers. | Source inspection + build |

---

## 3. Pre-Existing Unrelated Test Failures (Separate Technical Debt)

Verified via isolated Git worktree baseline comparison against pre-SEO commit `dc52f98` on `rs_samrat_test`:

1. **`frontend/src/tests/orderStatus.test.ts:138`** — `getCustomerOrderPresentation()` returns `canWriteReview: false`, whereas `orderStatus.test.ts` had not been updated to include `canWriteReview` in its `assert.deepStrictEqual` expectation.
2. **`backend/src/tests/order-expiry-recovery.test.js` (13 failures: `OE1, OE3, OE4, OE6, OE7, OE9, OE10, OE12–OE16, OE18`)** — Identical 8 pass / 13 fail result on baseline `dc52f98` prior to any SEO changes (unrelated expiry sweep fixture/logic debt).
3. **`backend/src/tests/payment-order-expiry-concurrency.test.js` (4 failures: `P5.4b, P5.10b, P5.10c, P5.12`)** — Identical on baseline `dc52f98`:
   - `P5.4b`, `P5.10b`, `P5.10c`: Fail-closed Razorpay test harness transport block (`refundService.js:3095`, `REFUND_OUTCOME_UNKNOWN`).
   - `P5.12`: `createInternalRefund` rejection (`Refunds can only be processed for PAID orders`) aborts the transaction and triggers expected `WorkerLock` lease fencing (`409 WORKER_LEASE_FENCED_OUT`).

All other regression suites (`inventory-allocations` 19/19, `payment-capture-protection` 47/47, `refund-cancellation-recovery` 8/8, `backend-driven-categories` 23/23, `authoritative-pricing`, `catalog-description-xss`, `admin-inventory-atomic`, `seo.test.ts` 20/20, `seo-merchant-feed.test.ts`) pass with zero regressions.

---

## 4. Backward Compatibility & Production Limitations

- All new `Product` and `Category` schema fields are **strictly optional** with safe runtime defaults. Legacy production documents lacking these fields render normally on PDPs, listings, cart/checkout, JSON-LD, and the Merchant XML feed.
- **Vercel Multi-Instance Cache Behaviour:** The in-memory `merchantFeedCache` (`60s` fresh TTL, `1h` bounded LKG fallback) is **per serverless instance**, not globally shared across Vercel instances. Global edge caching is handled by `Cache-Control: public, max-age=300, s-maxage=300, stale-while-revalidate=600`, and `/api/revalidate` purges Next.js route cache plus the invoking instance's memory cache. Worst-case staleness between an admin/inventory update and Google's next scheduled fetch is bounded to ~5 minutes under normal operation (or up to 1 hour LKG if the backend is down).
- **Previously Uploaded AI Images:** Prior to adding `.keepMetadata()` in `ImageService.optimizeAdminUpload`, `sharp` stripped EXIF/IPTC/XMP metadata during WebP/JPEG compression. Any existing production AI-generated model images uploaded before this fix must be manually audited and, if missing IPTC `DigitalSourceType` tags (`TrainedAlgorithmicMedia` or `CompositeSynthetic`), re-uploaded in Admin using the original source files.
- **Pending Production Verification:** Actual production MongoDB records, live `https://virasatclub.com` HTTP responses, Google Rich Results Test on live URLs, and Google Merchant Center feed ingestion cannot be executed from this local development environment and must be verified post-deployment using `docs/SEO_DEPLOYMENT_CHECKLIST.md` and `backend/src/scripts/auditMerchantReadiness.ts`.
