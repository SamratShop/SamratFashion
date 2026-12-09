# Google Merchant Center & Search Console Setup Guide — Virasat Club

This guide covers configuring **Google Merchant Center Next** and **Google Search Console** for **Virasat Club** (`https://virasatclub.com`) to enable **free product listings** across Google Search, Google Shopping, Google Images, and Google Lens in India (INR).

---

## 1. Google Merchant Center Account Creation & Business Info

1. Sign in to [Google Merchant Center](https://merchants.google.com/) with your official Virasat Club business Google account.
2. Enter **Business information**:
   - **Business display name:** `Virasat Club`
   - **Registered business country:** `India`
   - **Business address:** Virasat Club Distribution Hub, Raebareli, Uttar Pradesh `229402`, India
   - **Customer service contact:** `support@virasatclub.com` and `+91-93691-00487`
   - **Checkout URL / Storefront:** `https://virasatclub.com`
3. **Important:** Enable **Free listings** under **Growth > Manage programs** (or **Add-ons > Free listings**). You do **not** need to link Google Ads or create paid Shopping campaigns for organic free listings.

---

## 2. Website Verification & Claiming

1. In Merchant Center, go to **Settings > Business information > Website**.
2. Enter `https://virasatclub.com`.
3. Verify ownership via **Google Search Console** (already linked via `verification.google` in `frontend/src/app/layout.tsx`) or HTML tag / DNS TXT record.
4. Click **Claim website** once verified.

---

## 3. Target Market, Currency & Language

- **Target country:** `India`
- **Currency:** `INR` (all feed `<g:price>`, `<g:sale_price>`, and `<g:shipping>` prices are formatted as `1299.00 INR`)
- **Language:** `English`

---

## 4. Shipping Configuration

1. In Merchant Center, go to **Settings > Shipping and returns > Shipping**.
2. Add a shipping policy for **India**:
   - **Service name:** `Standard Express`
   - **Handling time:** `1–2 business days` (Mon–Sat)
   - **Transit time:** `2–5 business days` (metro `3–5`, non-metro `4–7`)
   - **Shipping rate:** Order-value based matching `StoreSettings`:
     - Orders **above or equal to** `freeShippingThreshold` (default `₹999`, configurable in Admin Settings): **Free (`0.00 INR`)**
     - Orders **below** `freeShippingThreshold`: Flat `standardShippingFee` (default `₹100`)
3. Note: The XML feed also outputs `<g:shipping>` per item synced dynamically from `StoreSettings` and `product.freeDelivery`, ensuring item-level and account-level shipping match checkout.

---

## 5. Return Policy Configuration

1. Go to **Settings > Shipping and returns > Return policies**.
2. Add a policy for **India**:
   - **Return window:** `7 days` from delivery for unworn, unwashed garments with original tags intact.
   - **Return method:** `By mail` (doorstep pickup arranged via My Orders).
   - **Return fees:** `Free return` (matches `MerchantReturnPolicy` JSON-LD `FreeReturn`).
   - **Return policy URL:** `https://virasatclub.com/shipping-returns`

---

## 6. Adding the Automatic XML Product Feed

1. In Merchant Center, go to **Settings > Data sources > Product sources > Add product source**.
2. Choose **Add products from a file** -> **Enter a link to your file**.
3. Enter the feed URL:
   ```
   https://virasatclub.com/feeds/google-merchant.xml
   ```
4. Configure **Fetch schedule**:
   - **Frequency:** `Daily` (recommended, or more frequently if supported)
   - **Time:** Off-peak IST (e.g., `03:00 AM IST`)
5. **Authentication:** None required (the feed exposes only public product attributes).

---

## 7. Automatic Updates & Caching Behaviour

- When products, prices, discounts, stock, or shipping settings change in the Admin Panel or via customer orders:
  1. Backend `catalogMemoryCache` (60s TTL) is invalidated immediately.
  2. Backend triggers `POST /api/revalidate` on the frontend, clearing Next.js cache tags (`catalog`, `product:<slug>`) and clearing the in-memory feed cache.
  3. On Google's next scheduled fetch (or manual **Fetch now** click in Merchant Center), Google receives the updated RSS 2.0 XML.
- If the backend is temporarily unreachable during a fetch, the feed serves a bounded last-known-good XML snapshot (up to 1 hour) or returns HTTP `503 Service Unavailable` so Google never ingests an empty feed.

---

## 8. Product Identifiers (`GTIN`, `MPN`, `Brand`, `identifier_exists`)

- **Private-label / tailored Virasat Club products without GS1 barcodes:**
  - Leave `gtin` and `mpn` blank in the Admin Panel.
  - The feed automatically sets `<g:brand>Virasat Club</g:brand>` and `<g:identifier_exists>no</g:identifier_exists>`.
  - **Never** invent fake GTINs or reuse internal SKUs as MPNs.
- **Branded products with genuine GS1 barcodes:**
  - Enter the 8, 12, 13, or 14-digit GTIN per variant in Admin.
  - Both backend Zod validation and the XML feed validate the GS1 check digit; valid GTINs emit `<g:gtin>` and `<g:identifier_exists>yes</g:identifier_exists>`.

---

## 9. AI-Generated Product Imagery Compliance

- Google Merchant Center requires **IPTC `DigitalSourceType`** metadata (e.g. `TrainedAlgorithmicMedia` or `CompositeSynthetic`) to remain intact on AI-generated or AI-edited model photography.
- Backend `ImageService.optimizeAdminUpload` uses `sharp(...).keepMetadata()` so embedded IPTC/XMP/EXIF tags are preserved during upload optimization.
- Always ensure source AI-generated images contain their original IPTC `DigitalSourceType` tag before uploading in Admin, and check the **AI-generated imagery** disclosure checkbox on the product form.
- If Merchant Center requires account-level AI content labels for India, configure them under **Merchant Center > Business info / Ad & listing disclosures**.

---

## 10. Feed & Product Diagnostics Troubleshooting

- **Needs attention / Disapproved items:** Check **Products > Needs attention** in Merchant Center.
- **Price mismatch:** Ensure `PDPClient`, `ProductCard`, JSON-LD, and Merchant Feed all apply `product.discount` identically (verified via `computeEffectiveSellingPrice`).
- **Missing apparel attributes (`color`, `size`, `gender`, `age_group`):** Check the **Merchant Readiness** badge in Admin Product Edit (`frontend/src/components/admin/ProductForm.tsx`) or run the read-only audit script (`node dist/scripts/auditMerchantReadiness.js`).
- **Image issues:** Ensure all primary images are HTTPS, free of promotional text/watermarks, and accurately match the variant's colour.

---

## 11. Google Search Console Setup & Validation

1. Open [Google Search Console](https://search.google.com/search-console) for `https://virasatclub.com`.
2. **Submit Sitemap:** Go to **Indexing > Sitemaps** and submit:
   ```
   https://virasatclub.com/sitemap.xml
   ```
3. **URL Inspection:** Test representative URLs:
   - `https://virasatclub.com/shop/classic-4-pocket-utility-shirt-jacket?color=Rust%20Brown`
   - `https://virasatclub.com/collections/coti` (or active category slug)
4. **Rich Results Validation:** Run URLs through [Google Rich Results Test](https://search.google.com/test/rich-results) to verify `ProductGroup`, `Product`, `Offer`, `BreadcrumbList`, and `Organization` schemas.
5. **Monitoring:** Track **Shopping > Merchant listings** and **Shopping > Product snippets** reports in Search Console for warnings or drops.
