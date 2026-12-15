# Virasat Club (Samrat Fashion) — Owner Handover Guide

This guide explains how the live **Virasat Club** store runs, how deployments and rollbacks work, and what accounts and secrets must be transferred and rotated at handover.

> **IMPORTANT SECURITY RULE:** **Rotate all secrets on handover** (API keys, webhook secrets, database password, JWT signing secrets, admin passwords, and cron secrets). Never store real secrets in Git or share them in plain chat logs.

---

## 1. Live Architecture Overview

- **Frontend (Storefront & Admin UI):** Next.js app hosted on **Netlify** (`virasatclub.com`).
- **Backend (API & Background Recovery):** Express + TypeScript Node.js service hosted on **Render**.
- **Database:** **MongoDB Atlas** (managed cloud cluster).
- **DNS, CDN & Bot Protection:** **Cloudflare** (DNS for `virasatclub.com`, Turnstile CAPTCHA, and R2 media storage).
- **Payments:** **Razorpay** (INR prepaid checkout, refunds, webhooks).
- **Shipping / Courier:** **NimbusPost V2** (rates, AWB booking, reverse pickup, webhooks).
- **WhatsApp OTP Login:** **Meta / WhatsApp Cloud API**.
- **Rate Limiting Cache:** **Upstash Redis** (configured with `RATE_LIMIT_FAIL_CLOSED=false` so an Upstash outage falls back to in-memory limiting rather than blocking shoppers).
- **Transactional Emails:** **Brevo / SMTP**.

---

## 2. Deploy & Rollback Steps

### Frontend (Netlify)
- **Normal Deploy:** Pushing or merging to `main` automatically triggers a Netlify production build (`netlify.toml`).
- **Verify Live:** Open **Netlify Dashboard → Sites → Virasat Club → Deploys** and confirm the latest deploy shows **Published**.
- **Rollback:** In **Netlify Dashboard → Deploys**, select the last known good deploy and click **Publish deploy** (takes effect in ~10–30 seconds).

### Backend (Render)
- **Normal Deploy:** Pushing or merging to `main` automatically triggers a Render deploy (`npm run build` → `npm start` in `backend/`).
- **Verify Live:** Open **Render Dashboard → Backend Service → Deploys** and confirm status is **Live**, then check `GET https://<your-render-backend>/api/health`.
- **Rollback:** In **Render Dashboard → Events / Deploys**, click **Rollback to this deploy** on the previous healthy release (or `git revert` the commit on `main` and push).

---

## 3. Domain & DNS (Cloudflare)

1. Log in to **Cloudflare** and verify `virasatclub.com` DNS records point to **Netlify** (apex `@` / `www` CNAME/A records as configured in Netlify Domain Settings).
2. Verify SSL/TLS mode is **Full (strict)** so traffic between Cloudflare, Netlify, and Render is encrypted end-to-end.
3. If using Cloudflare R2 for product/CMS images, confirm the custom media subdomain (e.g. `media.virasatclub.com`) resolves to your R2 bucket and matches `R2_PUBLIC_URL` / `NEXT_PUBLIC_R2_PUBLIC_URL`.

---

## 4. Webhook URLs to Keep Configured

Do not delete or break these production webhook endpoints when rotating credentials:

- **Razorpay Dashboard → Webhooks:**
  - URL: `https://<your-render-backend-domain>/api/webhooks/razorpay`
  - Events: `payment.authorized`, `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed`
- **NimbusPost Dashboard → Webhooks:**
  - URL: `https://<your-render-backend-domain>/api/webhooks/logistics/nimbuspost`

*(Whenever you regenerate a webhook secret in Razorpay or NimbusPost, update the matching `RAZORPAY_WEBHOOK_SECRET` / `NIMBUSPOST_WEBHOOK_SECRET` in Render immediately.)*

---

## 5. Full Account Transfer Checklist

Transfer ownership (not just invite) or move billing/credentials to the owner's business email for all **9** accounts:

1. **GitHub** (`SamratShop/SamratFashion` repository admin/owner access)
2. **Render** (Backend web service, environment variables, billing)
3. **Netlify** (Frontend site, environment variables, custom domain, billing)
4. **MongoDB Atlas** (Organization/Project Owner, backup/PITR settings, Network Access IP whitelist, database users)
5. **Razorpay** (Merchant account, KYC/bank settlement, API keys, Webhook secret)
6. **Meta / WhatsApp Business** (Meta Business Portfolio, WhatsApp Cloud API phone number, `auth_otp` template, permanent System User token)
7. **Cloudflare** (Domain DNS, Turnstile site/secret keys, R2 bucket & API tokens)
8. **Upstash** (Redis database for rate limiting, REST URL & token)
9. **NimbusPost** (Courier wallet, warehouse/pickup address ID, API key/secret, webhook secret)
10. *(Email)* **Brevo / SMTP** (Sender domain SPF/DKIM/DMARC records and API/SMTP key)

---

## 6. Rotate All Secrets on Handover

After all accounts are transferred, rotate every secret below and update **Render** (backend env) and **Netlify** (frontend env, then trigger a frontend redeploy for `NEXT_PUBLIC_*` changes):

- `MONGODB_URI` (create a new Atlas DB user password, remove old user)
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (rotating invalidates existing sessions)
- `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`
- `NIMBUSPOST_API_KEY`, `NIMBUSPOST_API_SECRET`, `NIMBUSPOST_WEBHOOK_SECRET`
- `WHATSAPP_ACCESS_TOKEN` (Meta System User token)
- `TURNSTILE_SECRET_KEY`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`
- `UPSTASH_REDIS_REST_TOKEN`
- `BREVO_API_KEY` / `SMTP_PASS` / `RESEND_API_KEY`
- `OPS_SECRET`, `FRONTEND_REVALIDATE_SECRET`, `DIGEST_CRON_SECRET`
- `VAPID_PRIVATE_KEY` (if rotating web-push keys, update `VAPID_PUBLIC_KEY` and `NEXT_PUBLIC_VAPID_PUBLIC_KEY` together)
