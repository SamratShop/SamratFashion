# SEO & Google Merchant Center Deployment Checklist — Virasat Club

## 1. Pre-Deployment Checks

- [ ] Confirm all tests pass in development:
  - Frontend SEO suite: `cd frontend && node --experimental-strip-types --test src/tests/seo.test.ts`
  - Frontend TypeScript: `cd frontend && npx tsc --noEmit`
  - Frontend production build: `cd frontend && npm run build`
  - Backend TypeScript build: `cd backend && npm run build`
  - Backend isolated DB SEO integration test: `cd backend && node dist/tests/seo-merchant-feed.test.js`
- [ ] Confirm no new mandatory MongoDB fields or destructive migrations exist (all new `Product` & `Category` fields are optional).
- [ ] Verify environment variables on **Render** (Backend) and **Vercel** (Frontend):
  - Backend: `FRONTEND_URL=https://virasatclub.com`, `FRONTEND_REVALIDATE_SECRET` set.
  - Frontend: `NEXT_PUBLIC_SITE_URL=https://virasatclub.com`, `NEXT_PUBLIC_API_URL`, `NEXT_PUBLIC_R2_PUBLIC_URL`, `FRONTEND_REVALIDATE_SECRET` matching backend.

---

## 2. Recommended Deployment Order

1. **Deploy Backend (Render) first:**
   - Backward-compatible with existing frontend (new `GET /api/catalog/merchant-feed` and optional `Product`/`Category` fields do not break old frontend requests).
2. **Deploy Frontend (Vercel) second:**
   - Consumes `GET /api/catalog/merchant-feed`, renders `ProductGroup` JSON-LD, SSR variant URLs, `/collections/[slug]`, updated `sitemap.xml`, and `/feeds/google-merchant.xml`.

---

## 3. Rollback Procedure

- **Frontend rollback (Vercel):** Instant rollback to the previous production deployment in Vercel Dashboard -> **Deployments -> Promote to Production**.
- **Backend rollback (Render):** Rollback to the previous deploy in Render Dashboard. Because all new MongoDB fields are optional, existing and newly saved documents remain compatible with the previous backend version.

---

## 4. Post-Deployment Endpoint Verification

Verify all endpoints return HTTP `200` with expected content types and headers:

1. **Merchant Feed:** `curl -I https://virasatclub.com/feeds/google-merchant.xml`
   - Expect `200 OK`, `Content-Type: application/xml; charset=utf-8`, `X-Feed-Items` > 0.
2. **Backend Feed API:** `curl -s "https://<backend-host>/api/catalog/merchant-feed?page=1&limit=5"`
   - Confirm no `warehouseLocation`, `reorderThreshold`, `recentTxIds`, or customer PII appears.
3. **Sitemap:** `curl -s https://virasatclub.com/sitemap.xml | head -n 40`
   - Confirm `/collections/...` and `/shop/...` URLs use `https://virasatclub.com` and no `testing-product` URLs appear.
4. **Robots.txt:** `curl -s https://virasatclub.com/robots.txt`
   - Confirm `/feeds/google-merchant.xml`, `/collections/*`, `/shop/*` are allowed and `/admin`, `/account`, `/cart`, `/checkout` are disallowed.
5. **Private Route Noindex:** `curl -I https://virasatclub.com/cart`
   - Expect `X-Robots-Tag: noindex, nofollow, noarchive`.
6. **Variant URL SSR & Canonical:**
   - Open `https://virasatclub.com/shop/classic-4-pocket-utility-shirt-jacket?color=Rust%20Brown`
   - Inspect page source: `<link rel="canonical" href="https://virasatclub.com/shop/classic-4-pocket-utility-shirt-jacket" />`, `ProductGroup` JSON-LD present, Rust Brown selected and image rendered.

---

## 5. Production Catalogue Readiness Audit (Read-Only)

Run the read-only audit script against a production read-only environment (or locally with read-only prod URI, never committing credentials):

```bash
cd backend
npm run build
node dist/scripts/auditMerchantReadiness.js
```

Review any products flagged with missing `fabric`/`material`, missing `color`/`size`, missing images, or invalid GTINs and update them in the Admin Panel (`/admin/products`).

---

## 6. External Google Configuration

1. Submit `https://virasatclub.com/sitemap.xml` in **Google Search Console**.
2. Validate 2–3 product URLs in [Google Rich Results Test](https://search.google.com/test/rich-results).
3. Add `https://virasatclub.com/feeds/google-merchant.xml` as a scheduled daily product source in **Google Merchant Center Next** and configure India shipping & 7-day return policies (see `docs/GOOGLE_MERCHANT_CENTER_SETUP.md`).
