# Virasat Club — Verified Remediation & Optimization Plan

**Target:** `https://virasatclub.com`  
**Repository:** `d:\code\samratFashion` (branch `main`, commit `d3ab29a1e8a947e29e334f9c62f94c3f68e8207b`)  
**Status:** Read-Only Verified Plan (Abhi koi application code, DB, ya config modify nahi kiya gaya hai. Implementation ke liye aapki explicit approval ka wait hai.)

---

## Prioritized Master Table (Impact, Effort, Risk, Dependencies)

| ID | Area | Issue Summary | Impact | Effort | Risk | Dependencies | Expected Benefit |
| :--- | :--- | :--- | :---: | :---: | :---: | :--- | :--- |
| **P1-A** | Performance | Newsletter Turnstile eager load (`1.81 MB` / page) | **Critical** | Low (1–2 hrs) | Low | None | `-1.81 MB` (`~65%`) cold page weight, `-146 ms` scripting |
| **P1-B** | Performance | PDP CLS `0.1972` from client-fetched reviews | **Critical** | Medium (3–4 hrs) | Low | Backend `/reviews/product/:id` SSR fetch | PDP CLS `0.1972` → `< 0.02` (Passes CWV) |
| **P1-C** | Performance | Guest `401` auth waterfall (`/auth/me` → `/auth/refresh`) & `/cart` delay | **High** | Low (2–3 hrs) | Low–Med | Non-HttpOnly `vc_has_session` hint cookie | Eliminates 2 `401` errors (BP `88` → `96+`) & `/cart` 2.5s skeleton |
| **P1-D** | Performance | Mobile TBT (`gtag/js` `1,039 ms` + full `motion/react` bundle) | **Critical** | Medium (3–4 hrs) | Low | `LazyMotion` feature check across components | `-800 to -1,200 ms` mobile TBT |
| **P2-A** | Merchant | `google_product_category` (`0/85`), `gender: unisex` (`85/85`), `material` (`25/85`) | **High** | Low (Admin + Feed) | Low | Admin DB updates for real fabric/gender | Google Shopping compliance & higher free-listing relevance |
| **P2-B** | Merchant | `sale_price` (`0/85` when `mrp > basePrice`), lowercase `"steel grey"`, `1.39 MB` image | **Medium** | Low (2 hrs) | Low | `sharp().keepMetadata()` for R2 re-encode | Genuine discount badges in Shopping + faster image crawl |
| **P2-C** | Tech SEO | Missing `<h1>` on `/shop` + `/forgot-password` missing `X-Robots-Tag: noindex` | **Medium** | Low (30 min) | Low | None | Clean heading hierarchy & auth crawl protection |
| **P3-A** | A11y / UX | Axe-core `color-contrast` (`3.58:1` MRP) & `label-content-name-mismatch` | **High** | Low (1 hr) | Low | None | `100` Accessibility score, 0 Axe violations |
| **P3-B** | Mobile UX | Touch targets `< 40 px`, Hero scrim contrast, Shop filter FAB overlap | **Medium** | Low–Med (2–3 hrs) | Low | Visual QA on `360×800` & `390×844` | Better mobile tap accuracy & readability |
| **P4-A** | Architecture | Duplicate `StoreSettingsProvider`, client `ANNOUNCEMENT_BAR` fetch, MongoDB compound indexes | **Medium** | Medium (3–4 hrs) | Low–Med | None | Eliminates 2 redundant API calls/page & scales DB queries |

---

## Phase 1: High-Impact, Low-Risk Performance Improvements

### 1.1 Newsletter Cloudflare Turnstile Lazy / Interaction-Based Loading (`1.81 MB` Overhead)
- **Actual Root Cause:** [Footer.tsx](file:///d:/code/samratFashion/frontend/src/components/ui/Footer.tsx#L130) har storefront page par `<NewsletterForm />` render karta hai, aur [NewsletterForm.tsx](file:///d:/code/samratFashion/frontend/src/components/ui/NewsletterForm.tsx#L120-L131) bina user interaction ke `<TurnstileWidget />` mount kar deta hai. [TurnstileWidget.tsx](file:///d:/code/samratFashion/frontend/src/components/auth/TurnstileWidget.tsx#L53-L107) mount hote hi `challenges.cloudflare.com/turnstile/v0/api.js` aur challenge iframe load kar deta hai.
- **Supporting Measured Evidence:** Homepage Mobile Run 1 (`home.mobile.run1.report.json`) mein `challenges.cloudflare.com/.../fo/...` (`1,575,726 bytes` XHR) + iframe document (`230,216 bytes`) = **1.81 MB** (`65%` of `2.79 MB` total cold weight) aur `146.1 ms` main-thread scripting.
- **Proposed Implementation:**
  - `NewsletterForm.tsx` mein `const [shouldLoadCaptcha, setShouldLoadCaptcha] = useState(false);` add karein.
  - Email input (`#newsletter-email-input`) ke `onFocus` / `onChange` par `setShouldLoadCaptcha(true)` trigger karein.
  - Agar koi user bina focus kiye direct `JOIN` click kare, toh `handleSubmit` mein `setShouldLoadCaptcha(true)` karke message dikhayein: `"Please complete the security verification below."`
  - **Bot Protection Intact:** Backend [newsletterRoutes.ts](file:///d:/code/samratFashion/backend/src/routes/newsletterRoutes.ts#L10) par `trackOrderLimiter` + `requireTurnstile("newsletter")` 100% unchanged rahega.
- **Expected Improvement:** `-1.81 MB` cold transfer size on every storefront page, `-146 ms` main-thread scripting.
- **Risk Level:** Low | **Potential Regressions:** Footer height slightly expand hogi jab user email input focus karega (acceptable kyunki user actively footer mein interact kar raha hai).
- **Required Tests:** Playwright test: (1) cold load par zero `challenges.cloudflare.com` requests on `/`, (2) `#newsletter-email-input` focus par Turnstile mount hota hai aur `/api/newsletter/subscribe` token ke saath submit hota hai.
- **Rollback Strategy:** `shouldLoadCaptcha` gate hata kar wapas immediate mount restore karna (1-line revert).
- **DB / Deployment:** No DB migration. **Frontend-only** deployment.

### 1.2 PDP Cumulative Layout Shift (`CLS 0.1972`) Fix Without Removing `force-dynamic`
- **Actual Root Cause:** [ProductReviewsSection.tsx](file:///d:/code/samratFashion/frontend/src/components/catalog/ProductReviewsSection.tsx#L48-L87) `isLoading = true` ke saath ek chhota skeleton (`h-6` + `h-32`) render karta hai aur `useEffect` mein `api.get('/reviews/product/' + productId)` call karta hai. Jab API response aata hai, full reviews section render hokar `section#reviews` aur Footer ko neeche push kar deta hai.
- **Supporting Measured Evidence:** Lighthouse `cls-culprits-insight` (`pdp-utility-shirt-jacket.mobile.run1.report.json`) mein `section#reviews > div.flex` par **0.1972** layout shift score (Mobile) aur **0.1452–0.1683** (Desktop).
- **Proposed Implementation (Preserving `force-dynamic` & Zero `jsdom`):**
  - [shop/[slug]/page.tsx](file:///d:/code/samratFashion/frontend/src/app/(storefront)/shop/[slug]/page.tsx#L14) par `export const dynamic = "force-dynamic"` **bilkul mat hatayein** (taaki `?color=&size=` SSR variant selection aur previous HTTP 500 safety intact rahe).
  - `shop/[slug]/page.tsx` mein `Promise.all` ke andar `serverFetch('/reviews/product/' + product._id, { revalidate: 60, timeoutMs: 3000 })` add karein (ya `getProductReviews(productId)` helper), aur `initialReviewsData` prop [PDPClient.tsx](file:///d:/code/samratFashion/frontend/src/components/catalog/PDPClient.tsx) → `ProductReviewsSection` ko pass karein.
  - `ProductReviewsSection.tsx` mein agar `initialData` mila hai toh `isLoading` `false` se initialize karein aur client-side `useEffect` fetch skip karein (sirf tab fetch karein jab `initialData` undefined ho).
  - Fallback ke liye skeleton wrapper par `min-h-[320px]` reserve karein.
- **Expected Improvement:** PDP CLS `0.1972` → `< 0.02` (Mobile & Desktop dono CWV "Good" range mein).
- **Risk Level:** Low | **Potential Regressions:** Agar backend `/reviews/product/:id` slow ho, toh `timeoutMs: 3000` + `.catch(() => null)` SSR ko block nahi karega.
- **Required Tests:** `npm run test` (`pdpSsrSmoke.test.ts`) + Playwright/Lighthouse PDP CLS check (`<= 0.05`).
- **Rollback Strategy:** `initialData` prop pass karna revert karna.
- **DB / Deployment:** No DB migration. **Frontend-only** deployment.

### 1.3 Guest `401` Auth Waterfall & `/cart` Loading Delay Fix
- **Actual Root Cause:** [AuthProvider.tsx](file:///d:/code/samratFashion/frontend/src/components/providers/AuthProvider.tsx#L16-L69) har cold load par (bina check kiye ki user logged-in hai ya guest) `GET /api/auth/me` call karta hai → `401` → `POST /api/auth/refresh` → `401`. Saath hi [cart/page.tsx](file:///d:/code/samratFashion/frontend/src/app/(storefront)/cart/page.tsx#L38-L39) bhi `fetchCart({ skipAuthExpired: true })` fire karta hai aur `authLoading` true rehne tak skeleton dikhata hai.
- **Supporting Measured Evidence:** Playwright network logs on `/`, `/shop`, PDP: har page par `GET /api/auth/me -> 401 (688–1,140 ms)` + `POST /api/auth/refresh -> 401 (747–1,231 ms)`. Lighthouse Best Practices `88` (`errors-in-console`). `/cart` screenshot (`cart_390x844_atf.png`) 2.5s baad bhi skeleton par atka tha.
- **Proposed Implementation (Zero Compromise on HttpOnly Cookies & Refresh Rotation):**
  - Backend [authController.ts](file:///d:/code/samratFashion/backend/src/controllers/authController.ts) mein login, register, Google auth, aur `refresh` success par ek **non-HttpOnly boolean hint cookie** `vc_has_session=1` (`Path=/`, `SameSite=Lax`, `Secure` in prod, **koi token ya PII nahi**) set karein; aur `logout` / invalid refresh par `vc_has_session` clear karein.
  - Frontend `AuthProvider.tsx` mein `initAuth()` se pehle `document.cookie.includes('vc_has_session=1')` check karein. Agar cookie nahi hai, toh **direct** `setUser(null); setLoading(false);` call karein (0 API calls!). Agar cookie hai, toh existing `/auth/me` → `/auth/refresh` rotation flow 100% same chalega.
  - `cart/page.tsx` mein `if (!authLoading && isAuthenticated)` ke baad hi `fetchCart()` call karein (taaki guest `/cart` par extra `401` na jaye aur `SignInRequiredState` 0ms mein dikhe).
- **Expected Improvement:** `0` console `401` errors on guest visits (Lighthouse Best Practices `88` → `96–100`), `/cart` guest render time `2.5 s` → `< 100 ms`.
- **Risk Level:** Low–Medium | **Potential Regressions:** Agar user ke paas purana HttpOnly `refreshToken` hai (deployment se pehle ka) aur `vc_has_session` cookie nahi hai, toh use ek baar re-login karna pad sakta hai. (Mitigation: Backend `/api/auth/me` par optional `?guestCheck=1` ya existing users ke next login par auto-set).
- **Required Tests:** `authSecurityH3M5.test.ts`, `googleAuthLoop.test.ts`, + manual/Playwright test for: guest `/cart`, login → reload (session restored), token expiry → silent refresh rotation, logout → `vc_has_session` cleared.
- **Rollback Strategy:** `vc_has_session` check remove karke unconditional `initAuth()` restore karna.
- **DB / Deployment:** No DB migration. **Backend + Frontend** deployment.

### 1.4 Mobile TBT Reduction (`gtag/js` + `LazyMotion`)
- **Actual Root Cause:**
  1. [GoogleAnalytics.tsx](file:///d:/code/samratFashion/frontend/src/components/analytics/GoogleAnalytics.tsx#L49-L67) `strategy="lazyOnload"` use karta hai, lekin Lighthouse ke trace window mein `gtag/js?id=G-XFVGBS5BFY` execute hokar `1,039 ms` bootup (`579 ms` + `409 ms` long tasks) block karta hai.
  2. [MotionProvider.tsx](file:///d:/code/samratFashion/frontend/src/components/providers/MotionProvider.tsx#L1-L8) `<MotionConfig>` wrap karta hai bina `<LazyMotion features={domAnimation}>`, jisse poora `motion/react` animation runtime har storefront page ke initial JS bundle mein aata hai.
- **Supporting Measured Evidence:** Home mobile Lighthouse: `scriptEvaluation: 4,358.8 ms`, `gtag/js` (`1,039 ms` total, `84.3 KB` unused JS), Next.js chunks `3lbm-r_1xmrrq.js` (`1,835.7 ms`).
- **Proposed Implementation:**
  - `MotionProvider.tsx` ko `<LazyMotion features={domAnimation} strict>` par migrate karein aur components mein `motion.*` ki jagah `m.*` use karein (bundle size ~15–20 KB gzipped kam hoga, hydration faster hogi).
  - `GoogleAnalytics.tsx` mein `gtag/js` script injection ko first user interaction (`pointerdown` / `keydown` / `scroll`) ya `setTimeout(..., 3500)` fallback par trigger karein (consent & pageview tracking preserve rakhte hue).
- **Expected Improvement:** `-800 to -1,200 ms` mobile TBT; Mobile Performance `51–63` → `80–90+` range.
- **Risk Level:** Low | **Potential Regressions:** Agar koi component `motion.*` use karta raha aur `strict` mode on hai, toh build/dev warning aayegi (pehle `strict` ke bina ya sabhi `motion.` imports `m.` mein convert karke verify karein).
- **Required Tests:** `npm run build` + Playwright check that `window.dataLayer` & `gtag` pageview fire cleanly after interaction/idle, aur sabhi animations (`HeroBannerSlider`, `Navbar`) smooth chal rahe hain.
- **Rollback Strategy:** `MotionProvider` aur `GoogleAnalytics` revert karna.
- **DB / Deployment:** No DB migration. **Frontend-only** deployment.

---

## Phase 2: Google Merchant Center & Technical SEO Improvements

### 2.1 Google Merchant Center Specification Audit & Fixes (`85` Variants)
Official Google Merchant Center documentation ke hisab se classification:
- **Required (Apparel Free Listings & Shopping):** `gender`, `age_group`, `color`, `size`, `item_group_id`.
- **Highly Recommended / Conditionally Required:** `google_product_category` (miscategorization rokne ke liye apparel mein critical), `material`.
- **Optional (High Conversion Value):** `sale_price` + `sale_price_effective_date` (jab genuine discount ho).

**Verified Findings & Fixes (Zero Fabricated Attributes — Admin-Configurable):**
1. **`g:gender` = `unisex` (`85/85` items):**
   - *Root Cause:* [merchantFeed.ts](file:///d:/code/samratFashion/frontend/src/lib/merchantFeed.ts#L95-L100) `product.gender || product.categoryId?.defaultGender` read karta hai; MongoDB mein products/categories par `MEN` set nahi hone se default `UNISEX` → `"unisex"` emit hota hai (aur PDP JSON-LD `suggestedGender` bhi `"unisex"` hai).
   - *Fix:* Admin panel (`ProductForm.tsx` / `categories` admin) se in menswear products/categories par `gender: "MEN"` (`defaultGender: "MEN"`) update karein. Code change ki zaroorat nahi — existing admin UI/API already support karta hai!
2. **`g:google_product_category` = `0/85` (Missing):**
   - *Root Cause:* [merchantFeed.ts](file:///d:/code/samratFashion/frontend/src/lib/merchantFeed.ts#L170-L171) `product.googleProductCategory || product.categoryId?.googleProductCategory` check karta hai, jo DB mein blank hai.
   - *Fix:* Admin Category settings mein exact Google Taxonomy ID/string set karein (e.g., Nehru/Safari Jackets ke liye `Apparel & Accessories > Clothing > Outerwear > Coats & Jackets` ya `Vests`, ID `1604` / `5598`), **aur** `merchantFeed.ts` mein hardcode karne ki jagah admin validation/helper hint add karein taaki admin-configurable rahe.
3. **`g:material` Missing (`60/85` items):**
   - *Root Cause:* Utility Shirt Jacket mein `material: "Textured Twill Fabric"` set hai, lekin 2 Nehru/Modi jacket products mein `material` & `fabric` blank hain.
   - *Fix:* Admin panel se un dono products ka **actual fabric/material** (e.g. jo garment label par ho) enter karein — koi fake fabric invent nahi karna hai.
4. **Missing `g:sale_price` (`0/85`) & Lowercase Color `"steel grey"`:**
   - *Root Cause:* [merchantFeed.ts](file:///d:/code/samratFashion/frontend/src/lib/merchantFeed.ts#L197-L210) sirf `product.discount > 0` check karta hai, jabki storefront [ProductCard.tsx](file:///d:/code/samratFashion/frontend/src/components/catalog/ProductCard.tsx#L396-L400) `mrp > displayPrice` se genuine discount dikhata hai. Saath hi `variant.color` raw DB casing (`"steel grey"`) mein emit hota hai.
   - *Fix:* `merchantFeed.ts` mein `effectiveMrp = product.mrp ? Math.round(product.mrp) + Math.round(variant.additionalPrice || 0) : rawPrice`; agar `effectiveMrp > sellingPrice` (genuine MRP > selling price), toh `g:price = formatInrPrice(effectiveMrp)` aur `g:sale_price = formatInrPrice(sellingPrice)` emit karein. Color ke liye `formatColorLabel()` apply karein.
5. **1.39 MB WebP Product Image (`ykldkk95cpn9upmy00su.webp`) & IPTC/XMP Preservation:**
   - *Root Cause:* Legacy Cloudinary-migrated image `1,386,466 bytes` ki hai. New uploads [ImageService.ts](file:///d:/code/samratFashion/backend/src/services/image/ImageService.ts#L53-L62) ke through `sharp(...).resize(1600, 1600, { fit: 'inside', withoutEnlargement: true }).keepMetadata().webp({ quality: 80 })` se jaati hain (`47–100 KB`), jo IPTC/XMP AI-generated metadata preserve karti hai.
   - *Fix:* Ek one-time safe R2 re-optimization script (using `ImageService`'s exact `sharp` + `.keepMetadata()` pipeline) sirf `> 400 KB` R2 product images par run karein, jisse quality aur IPTC/XMP metadata 100% preserved rahe.
6. **Brand Consistency:** Verified live `<g:brand>`, `SITE_CONFIG.name`, aur JSON-LD `Brand` sabhi `"Virasat Club"` hain (consistent). Legacy `samratfashion` naam sirf internal Render URL/R2 folder mein hai jo user/Google ko nahi dikhta.
- **Required Tests:** `feeds/google-merchant.xml` par XML schema validation + PDP `ProductGroup` JSON-LD price/availability/gender parity check.
- **DB / Deployment:** Admin panel data update (DB records via UI) + **Frontend** (`merchantFeed.ts` sale_price/color casing).

### 2.2 Technical SEO Fixes
1. **Missing `<h1>` on `/shop`:**
   - *Root Cause:* [shop/page.tsx](file:///d:/code/samratFashion/frontend/src/app/(storefront)/shop/page.tsx#L266-L278) aur [ShopCatalogLayout.tsx](file:///d:/code/samratFashion/frontend/src/components/catalog/ShopCatalogLayout.tsx#L878) mein koi `<h1>` render nahi hota (`h1Count = 0`).
   - *Fix:* `ShopCatalogLayout.tsx` ke top header bar mein dynamic, semantic `<h1>` add karein (e.g., `activeQuery` par `Results for "${activeQuery}"`, category par category name, warna `"All Tailored Menswear"`), `font-headline-lg` styling ke saath.
2. **`/forgot-password` Missing `X-Robots-Tag: noindex`:**
   - *Root Cause:* [next.config.ts](file:///d:/code/samratFashion/frontend/next.config.ts#L200-L256) `/login` aur `/register` par `X-Robots-Tag: noindex, nofollow, noarchive` bhejta hai, lekin `/forgot-password`, `/reset-password`, aur `/verify-email` miss hain.
   - *Fix:* `next.config.ts` `headers()` mein `/forgot-password`, `/reset-password`, `/verify-email` ke liye `X-Robots-Tag: noindex, nofollow, noarchive` rules add karein.
- **Expected Improvement:** Clean `H1` hierarchy on `/shop`, zero auth-page indexation leaks.
- **Risk Level:** Low | **DB / Deployment:** No DB migration. **Frontend-only** deployment.

---

## Phase 3: Accessibility & Mobile UX Improvements

### 3.1 Axe-Core `color-contrast` & `label-content-name-mismatch`
- **Actual Root Cause:**
  1. [ProductCard.tsx](file:///d:/code/samratFashion/frontend/src/components/catalog/ProductCard.tsx#L406) par `<span className="text-on-surface-variant/70 text-[11px] line-through">` `#898783` on `#ffffff` = `3.58:1` contrast (WCAG AA minimum `4.5:1` fail).
  2. [NewsletterForm.tsx](file:///d:/code/samratFashion/frontend/src/components/ui/NewsletterForm.tsx#L114) button par visible text `"JOIN"` hai lekin `aria-label="Subscribe to exclusive drops"`. [Footer.tsx](file:///d:/code/samratFashion/frontend/src/components/ui/Footer.tsx#L144-L145) links par `"About Us"` (`aria-label="About Virasat Club brand"`) aur `"Contact Us"` (`aria-label="Contact Virasat Club support"`) hain.
- **Proposed Implementation:**
  - `ProductCard.tsx` line 406 par `text-on-surface-variant/70` ko `text-on-surface-variant` (`#57534e`, contrast `7.4:1` on white) karein.
  - `NewsletterForm.tsx` button ka `aria-label="Join newsletter for exclusive drops"` (ya visible text `"JOIN"` include karein) aur `Footer.tsx` links se redundant `aria-label` hatayein ya `"About Us — Virasat Club"` / `"Contact Us — Virasat Club Support"` karein.
- **Expected Improvement:** `0` Axe-core violations across all 16 pages; Lighthouse Accessibility `100`.

### 3.2 Mobile Touch Targets, Hero Contrast & Shop FAB Overlap
- **Actual Root Cause & Fixes:**
  - [CategoryPillNav.tsx](file:///d:/code/samratFashion/frontend/src/components/storefront/CategoryPillNav.tsx#L26-L51): `py-2` pills `34 px` tall hain → `min-h-[44px] inline-flex items-center` karein.
  - [PDPClient.tsx](file:///d:/code/samratFashion/frontend/src/components/catalog/PDPClient.tsx): Gallery `<` / `>` / `View fullscreen` buttons `w-8 h-8` (`32×32 px`) hain → `w-11 h-11` (`44×44 px`) ya `min-w-[44px] min-h-[44px]` touch wrapper dein.
  - [HeroBannerSlider.tsx](file:///d:/code/samratFashion/frontend/src/components/storefront/HeroBannerSlider.tsx): Bottom text overlay ke peeche stronger gradient scrim (`from-black/75 via-black/35 to-transparent`) add karein taaki white text aur glass CTA button bright sleeves par crisp dikhein.
  - [ShopCatalogLayout.tsx](file:///d:/code/samratFashion/frontend/src/components/catalog/ShopCatalogLayout.tsx): Mobile floating filter button ki bottom position adjust karein (ya sticky top filter bar mein merge karein) taaki 2nd-row wishlist heart button overlap na ho.
- **Risk Level:** Low | **DB / Deployment:** No DB migration. **Frontend-only** deployment.

---

## Phase 4: Advanced Performance & Architecture Improvements

1. **Deduplicate `StoreSettingsProvider` & Server-Render Announcement Banner:**
   - [layout.tsx](file:///d:/code/samratFashion/frontend/src/app/layout.tsx#L121-L165) aur [(storefront)/layout.tsx](file:///d:/code/samratFashion/frontend/src/app/(storefront)/layout.tsx#L15-L29) dono `StoreSettingsProvider` mount karte hain. Storefront layout se duplicate `StoreSettingsProvider` + `getServerStoreSettings()` hatayein.
   - [Navbar.tsx](file:///d:/code/samratFashion/frontend/src/components/ui/Navbar.tsx#L106-L119) mein `useEffect` se `/api/catalog/banners?position=ANNOUNCEMENT_BAR` fetch karne ki jagah `StorefrontLayout` mein server-side fetch karke `announcementBanner` prop pass karein.
2. **Backend MongoDB Compound Indexes ([Product.ts](file:///d:/code/samratFashion/backend/src/models/Product.ts#L283-L300)):**
   - `{ status: 1, categoryId: 1, createdAt: -1 }`, `{ status: 1, isBestSeller: 1, categoryId: 1 }`, aur `{ status: 1, basePrice: 1 }` compound indexes add karein taaki catalog growth par query latency low rahe.
- **Risk Level:** Low–Medium | **DB / Deployment:** Index creation (`Product.init()`), zero schema/data breaking changes.

---

## Phase 5: Regression Testing & Production Verification

Har phase ke baad (staging / local production build par deploy se pehle aur live deploy ke baad):
1. **Automated Unit/Integration Suites:**
   - Frontend: `cd frontend && npm test` (especially `pdpSsrSmoke.test.ts`, `seo.test.ts`, `imageUtils.test.ts`, `authSecurityH3M5.test.ts`, `googleAuthLoop.test.ts`).
   - Backend: `cd backend && npm test` (payment, inventory, auth, catalog tests).
2. **Post-Deploy Live Verification:**
   - `run-lighthouse.mjs` (3 mobile + 3 desktop runs on `/`, `/shop`, PDPs) to verify targets.
   - `playwright-audit.mjs` (6 viewports + Axe-core 0 violations + guest `/cart` 0 `401`s).
   - `audit-seo-merchant.mjs` (85/85 Merchant feed items + `ProductGroup` JSON-LD + `/shop` `H1` + `/forgot-password` `noindex`).

---

## Measurable Targets & Feasibility Assessment

| Metric | Current Baseline (Measured) | Target | Feasibility |
| :--- | :---: | :---: | :--- |
| **Mobile Lighthouse Performance** | `51–80` (Median) | **90+** | **Feasible** (`85–92+` realistic after Turnstile lazy-load + `gtag` defer + `LazyMotion` + PDP CLS fix) |
| **Desktop Lighthouse Performance** | `73–94` (Median) | **95+** | **High** (Turnstile + PDP CLS fix ke baad most pages `95+` pahunch jayenge) |
| **LCP** | `2.90–3.29 s` (Mob) / `1.02–1.54 s` (Desk) | **< 2.5 s** | **Feasible** (`preload` / reduced main-thread contention se mobile LCP `< 2.5 s` achievable) |
| **CLS** | `0.1972` (PDP Mob) / `0` (Home) | **< 0.1** | **Guaranteed-level target** once `ProductReviewsSection` SSR-ed |
| **TBT** | `668–2,963 ms` (Mob) | **< 200 ms** | **Challenging but achievable** (`gtag` defer + Turnstile lazy + `LazyMotion` required) |
| **INP (Field Data)** | Untested (CrUX HTTP 429) | **< 200 ms** | Tracked via GA4 Web Vitals / Search Console post-deploy |
| **Initial Transferred Bytes** | `2.69–2.88 MB` | **< 1.0 MB** | **High** (`-1.81 MB` Turnstile removal alone drops cold weight to `~0.9–1.0 MB`) |
| **Critical A11y / SEO / Feed Errors** | 2 Axe rules, 3 feed gaps | **0** | **High** |

---

**Next Step:** Plan ready hai. Jab aap approve karenge, tabhi **Phase 1** se implementation start kiya jayega.
