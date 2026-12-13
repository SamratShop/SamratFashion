/**
 * Isolated Full-Stack Playwright E2E Harness for WhatsApp OTP Authentication.
 *
 * Prerequisites:
 *   - Built backend (`cd backend && npm run build`)
 *   - Built frontend (`cd frontend && npm run build`)
 *   - Isolated MongoDB replica set (`TEST_MONGODB_URI`)
 *   - Playwright installed (`PLAYWRIGHT_PATH` or `playwright` in NODE_PATH)
 *
 * Zero real WhatsApp messages or production credentials are used.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const playwrightPath = process.env.PLAYWRIGHT_PATH || "playwright";
const { chromium } = await import(playwrightPath);

const express = require(path.resolve("backend/node_modules/express"));
const cookieParser = require(path.resolve("backend/node_modules/cookie-parser"));
const cors = require(path.resolve("backend/node_modules/cors"));

const BACKEND_PORT = Number(process.env.E2E_BACKEND_PORT || 5000);
const FRONTEND_PORT = Number(process.env.E2E_FRONTEND_PORT || 3099);
const FRONTEND_URL = `http://127.0.0.1:${FRONTEND_PORT}`;

function assert(cond, msg) {
  if (!cond) throw new Error(`E2E ASSERTION FAILED: ${msg}`);
}

async function waitForServer(url, timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 404 || res.status === 401) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

async function run() {
  process.env.TEST_MONGODB_URI =
    process.env.TEST_MONGODB_URI ||
    "mongodb://127.0.0.1:27019/samrat_fashion_test_isolated?replicaSet=rs0";
  process.env.USE_MEMORY_RATE_LIMIT_IN_TEST = "true";
  process.env.TURNSTILE_ENABLED = "false";
  process.env.ALLOW_EMAIL_MOCK = "true";
  process.env.ALLOW_AUTH_MOCK = "true";
  process.env.ENABLE_WHATSAPP_OTP = "true";
  process.env.FRONTEND_URL = FRONTEND_URL;
  process.env.ALLOWED_ORIGINS = `${FRONTEND_URL},http://localhost:3000`;
  process.env.JWT_ACCESS_SECRET =
    process.env.JWT_ACCESS_SECRET || "test_e2e_jwt_access_secret_min_32_characters";
  process.env.JWT_REFRESH_SECRET =
    process.env.JWT_REFRESH_SECRET || "test_e2e_jwt_refresh_secret_min_32_characters";

  const mongoose = require(path.resolve("backend/node_modules/mongoose"));
  const bcrypt = require(path.resolve("backend/node_modules/bcryptjs"));
  const { connectSafeTestDb } = require(path.resolve("backend/dist/tests/testHelpers.js"));
  const authRoutes = require(path.resolve("backend/dist/routes/authRoutes.js")).default;
  const orderRoutes = require(path.resolve("backend/dist/routes/orderRoutes.js")).default;
  const cartRoutes = require(path.resolve("backend/dist/routes/cartRoutes.js")).default;
  const addressRoutes = require(path.resolve("backend/dist/routes/addressRoutes.js")).default;
  const { otpService } = require(path.resolve("backend/dist/services/otpProvider.js"));
  const { User, UserRole, UserStatus } = require(path.resolve("backend/dist/models/User.js"));
  const { Product, ProductStatus } = require(path.resolve("backend/dist/models/Product.js"));
  const { PhoneOtpToken } = require(path.resolve("backend/dist/models/PhoneOtpToken.js"));
  const { PendingPhoneRegistration } = require(
    path.resolve("backend/dist/models/PendingPhoneRegistration.js")
  );
  const { PhoneOtpCooldown } = require(path.resolve("backend/dist/models/PhoneOtpCooldown.js"));
  const { Address } = require(path.resolve("backend/dist/models/Address.js"));
  const { Cart } = require(path.resolve("backend/dist/models/Cart.js"));
  const { Order } = require(path.resolve("backend/dist/models/Order.js"));

  await connectSafeTestDb();
  process.env.NODE_ENV = "development";
  process.env.DISABLE_RATE_LIMIT = "true";

  const otpStore = new Map();
  otpService.setProvider({
    name: "mock-e2e-whatsapp",
    async sendOtp(phone, otp) {
      otpStore.set(phone, otp);
      return { sent: true, provider: "mock-e2e-whatsapp", messageId: `wamid.e2e.${Date.now()}` };
    },
  });

  const e2ePhones = ["9876511101", "9876511102", "9876511103"];
  const e2eEmails = [
    "e2e_existing@example.com",
    "e2e_admin@example.com",
    "e2e_linked@example.com",
  ];

  const cleanup = async () => {
    const users = await User.find({
      $or: [{ phone: { $in: e2ePhones } }, { email: { $in: e2eEmails } }],
    }).select("_id");
    const uids = users.map((u) => u._id);
    await User.deleteMany({ _id: { $in: uids } });
    await Address.deleteMany({ userId: { $in: uids } });
    await Cart.deleteMany({ userId: { $in: uids } });
    await Order.deleteMany({ userId: { $in: uids } });
    await Product.deleteMany({ slug: "e2e-virasat-kurta" });
    await PhoneOtpToken.deleteMany({ phone: { $in: e2ePhones } });
    await PendingPhoneRegistration.deleteMany({ phone: { $in: e2ePhones } });
    await PhoneOtpCooldown.deleteMany({});
  };
  await cleanup();

  const passHash = await bcrypt.hash("VirasatPass#2026", 12);
  await User.create({
    name: "Existing Email User",
    email: e2eEmails[0],
    emailVerified: true,
    passwordHash: passHash,
    role: UserRole.CUSTOMER,
    status: UserStatus.ACTIVE,
  });
  await User.create({
    name: "Admin User",
    email: e2eEmails[1],
    phone: e2ePhones[2],
    phoneVerified: true,
    emailVerified: true,
    passwordHash: passHash,
    role: UserRole.ADMIN,
    status: UserStatus.ACTIVE,
  });
  const testProduct = await Product.create({
    name: "E2E Virasat Kurta",
    slug: "e2e-virasat-kurta",
    description: "E2E test product",
    categoryId: new mongoose.Types.ObjectId(),
    basePrice: 1499,
    mrp: 1999,
    status: ProductStatus.ACTIVE,
    variants: [
      {
        sku: "E2E-KURTA-M",
        size: "M",
        color: "Ivory",
        additionalPrice: 0,
        stock: 10,
        isAvailable: true,
      },
    ],
    images: ["https://example.com/kurta.jpg"],
  });

  const app = express();
  app.use(cors({ origin: [FRONTEND_URL, "http://localhost:3000"], credentials: true }));
  app.use(express.json());
  app.use(cookieParser());
  app.use("/api/auth", authRoutes);
  app.use("/api/cart", cartRoutes);
  app.use("/api/addresses", addressRoutes);
  app.use("/api/orders", orderRoutes);
  app.get("/api/catalog/banners", (_req, res) => res.json({ success: true, data: [] }));
  app.get("/api/store-settings", (_req, res) => res.json({ success: true, data: {} }));
  app.use((err, _req, res, _next) => {
    res.status(err?.statusCode || 500).json({
      success: false,
      message: err?.message || "Internal server error",
      code: err?.code || "INTERNAL_ERROR",
    });
  });

  const backendServer = app.listen(BACKEND_PORT);
  await new Promise((r) => backendServer.on("listening", r));

  const nextProc = spawn("npx", ["next", "start", "-p", String(FRONTEND_PORT)], {
    cwd: path.resolve("frontend"),
    shell: true,
    stdio: "pipe",
  });

  try {
    await waitForServer(`${FRONTEND_URL}/login`);
    const browser = await chromium
      .launch({ headless: true, channel: "chrome" })
      .catch(() => chromium.launch({ headless: true, channel: "msedge" }));

    try {
      // 1. Feature-disabled compatibility check
      process.env.ENABLE_WHATSAPP_OTP = "false";
      const ctxOff = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const pageOff = await ctxOff.newPage();
      await pageOff.goto(`${FRONTEND_URL}/login`, { waitUntil: "networkidle" });
      assert(
        (await pageOff.getByRole("button", { name: /WhatsApp OTP/i }).count()) === 0,
        "OTP tab must be hidden when disabled"
      );
      await ctxOff.close();

      // 2. Enable WhatsApp OTP & run full browser workflows
      process.env.ENABLE_WHATSAPP_OTP = "true";
      const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
      const page = await ctx.newPage();
      await page.route("https://challenges.cloudflare.com/**", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/javascript",
          body: `window.turnstile = { render: function(_el, opts){ setTimeout(function(){ if(opts && opts.callback) opts.callback("e2e-turnstile-token"); }, 50); return "w1"; }, reset: function(){}, remove: function(){} };`,
        })
      );

      // 2a. New phone-only registration -> OTP verify
      await page.goto(`${FRONTEND_URL}/register`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /WhatsApp Mobile/i }).click();
      await page.getByLabel(/Full Name/i).fill("E2E Phone Customer");
      await page.getByLabel(/Phone Number/i).fill(e2ePhones[0]);
      await page.locator('input[type="checkbox"]').check();
      await page.waitForTimeout(150);
      await page.getByRole("button", { name: /Create Account/i }).click();
      await Promise.race([
        page.getByLabel(/6-Digit WhatsApp OTP/i).waitFor({ state: "visible", timeout: 10000 }),
        page.getByRole("button", { name: /Send WhatsApp OTP/i }).waitFor({ state: "visible", timeout: 10000 }),
      ]);
      await page.waitForTimeout(300);
      if (!(await page.getByLabel(/6-Digit WhatsApp OTP/i).isVisible())) {
        await page.getByRole("button", { name: /Send WhatsApp OTP/i }).click();
        await page.getByLabel(/6-Digit WhatsApp OTP/i).waitFor({ state: "visible", timeout: 10000 });
      }
      const regOtp = otpStore.get(e2ePhones[0]);
      assert(regOtp, "Mock WhatsApp provider must have received registration OTP");
      await page.getByLabel(/6-Digit WhatsApp OTP/i).fill(regOtp);
      await page.getByRole("button", { name: /Verify Mobile Number/i }).click();
      await page.getByText(/verified successfully/i).waitFor({ state: "visible", timeout: 10000 });

      // 2b. OTP login -> /account
      await page.goto(`${FRONTEND_URL}/login`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /WhatsApp OTP/i }).click();
      await page.getByLabel(/Mobile Number/i).fill(e2ePhones[0]);
      await page.getByRole("button", { name: /Send WhatsApp OTP/i }).click();
      await page.getByLabel(/6-Digit WhatsApp OTP/i).waitFor({ state: "visible", timeout: 10000 });
      await page.getByLabel(/6-Digit WhatsApp OTP/i).fill(otpStore.get(e2ePhones[0]));
      await page.getByRole("button", { name: /Verify & Sign In/i }).click();
      await page.waitForURL("**/account", { timeout: 10000 });
      await page.getByText(/Welcome back, E2E Phone Customer/i).waitFor({ state: "visible", timeout: 10000 });

      // 2c. Phone-only customer cart & checkout without email
      const createdPhoneUser = await User.findOne({ phone: e2ePhones[0] });
      const addr = await Address.create({
        userId: createdPhoneUser._id,
        fullName: "E2E Phone Customer",
        phone: e2ePhones[0],
        addressLine1: "12 Virasat Marg",
        city: "Lucknow",
        state: "Uttar Pradesh",
        postalCode: "226001",
        country: "India",
        isDefault: true,
      });
      const cartRes = await page.evaluate(
        async ({ pid, vid }) => {
          const r = await fetch("/api/cart/items", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ productId: pid, variantId: vid, quantity: 1 }),
          });
          return { status: r.status, body: await r.json().catch(() => null) };
        },
        { pid: testProduct._id.toString(), vid: testProduct.variants[0]._id.toString() }
      );
      assert(cartRes.status === 200 || cartRes.status === 201, `Cart add failed: ${JSON.stringify(cartRes)}`);
      const orderRes = await page.evaluate(
        async ({ aid }) => {
          const r = await fetch("/api/orders", {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              addressId: aid,
              paymentMethod: "COD",
              idempotencyKey: "e2e-phone-checkout-1",
            }),
          });
          return { status: r.status, body: await r.json().catch(() => null) };
        },
        { aid: addr._id.toString() }
      );
      assert(orderRes.status === 201 || orderRes.status === 200, `Checkout failed: ${JSON.stringify(orderRes)}`);

      // 2d. Password creation (SetPasswordCard)
      await PhoneOtpCooldown.deleteMany({});
      await page.getByRole("button", { name: /^Send OTP$/i }).click();
      await page.locator("#set-password-otp").waitFor({ state: "visible", timeout: 10000 });
      await page.locator("#set-password-otp").fill(otpStore.get(e2ePhones[0]));
      await page.locator("#set-password-new").fill("VirasatSet#2026");
      await page.locator("#set-password-confirm").fill("VirasatSet#2026");
      await page.waitForTimeout(150);
      await page.getByRole("button", { name: /Save Password/i }).click();
      await page.getByText(/Password set successfully/i).waitFor({ state: "visible", timeout: 10000 });

      // 2e. Email linking (EditProfileModal)
      await page.getByRole("button", { name: /Edit Profile/i }).click();
      await page.getByPlaceholder("you@example.com").fill(e2eEmails[2]);
      await page.getByRole("button", { name: /Save Changes/i }).click();
      await page.getByText(e2eEmails[2]).waitFor({ state: "visible", timeout: 10000 });

      // 2f. Phone + Password login & OTP Password Recovery
      await page.evaluate(() => fetch("/api/auth/logout", { method: "POST", credentials: "include" }));
      await page.goto(`${FRONTEND_URL}/login`, { waitUntil: "networkidle" });
      await page.getByLabel(/Email or Mobile Number/i).fill(e2ePhones[0]);
      await page.getByLabel(/^Password$/i).fill("VirasatSet#2026");
      await page.getByRole("button", { name: /^Sign In$/i }).click();
      await page.waitForURL("**/account", { timeout: 10000 });

      await PhoneOtpCooldown.deleteMany({});
      await page.evaluate(() => fetch("/api/auth/logout", { method: "POST", credentials: "include" }));
      await page.goto(`${FRONTEND_URL}/forgot-password`, { waitUntil: "networkidle" });
      await page.getByRole("button", { name: /WhatsApp OTP/i }).click();
      await page.getByLabel(/Mobile Number/i).fill(e2ePhones[0]);
      await page.getByRole("button", { name: /Send WhatsApp OTP/i }).click();
      await page.locator("#reset-otp").waitFor({ state: "visible", timeout: 10000 });
      await page.locator("#reset-otp").fill(otpStore.get(e2ePhones[0]));
      await page.locator("#reset-new-password").fill("VirasatRecovered#2026");
      await page.locator("#reset-confirm-password").fill("VirasatRecovered#2026");
      await page.waitForTimeout(150);
      await page.getByRole("button", { name: /Reset Password/i }).click();
      await page.getByText(/Password reset successful/i).waitFor({ state: "visible", timeout: 10000 });

      // 2g. Existing email/password login + mobile enrollment
      await page.goto(`${FRONTEND_URL}/login`, { waitUntil: "networkidle" });
      await page.getByLabel(/Email or Mobile Number/i).fill(e2eEmails[0]);
      await page.getByLabel(/^Password$/i).fill("VirasatPass#2026");
      await page.getByRole("button", { name: /^Sign In$/i }).click();
      await page.waitForURL("**/account", { timeout: 10000 });

      await page.getByRole("button", { name: /Edit Profile/i }).click();
      await page.locator("#edit-profile-phone").fill(e2ePhones[1]);
      await page.getByRole("button", { name: /Verify via WhatsApp/i }).click();
      await page.locator("#enroll-phone-otp").waitFor({ state: "visible", timeout: 10000 });
      await page.locator("#enroll-phone-otp").fill(otpStore.get(e2ePhones[1]));
      await page.waitForTimeout(150);
      await page.getByRole("button", { name: /Verify Mobile/i }).click();
      await page.getByText(/Mobile number verified and linked/i).waitFor({ state: "visible", timeout: 10000 });

      // 2h. Admin protection
      await page.evaluate(
        async ({ adminPhone }) => {
          await fetch("/api/auth/phone/send-otp", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ phone: adminPhone, purpose: "login" }),
          });
        },
        { adminPhone: e2ePhones[2] }
      );
      assert(!otpStore.has(e2ePhones[2]), "Admin phone must NEVER receive customer OTP");

      await ctx.close();
      console.log("✅ FULL ISOLATED END-TO-END BROWSER WORKFLOWS PASSED!");
    } finally {
      await browser.close();
    }
  } finally {
    if (nextProc.pid) {
      spawn("taskkill", ["/F", "/T", "/PID", String(nextProc.pid)], { shell: true });
    }
    backendServer.close();
    await cleanup();
    await mongoose.disconnect();
  }
}

run().catch((err) => {
  console.error("❌ FULL E2E FAILED:", err);
  process.exit(1);
});
