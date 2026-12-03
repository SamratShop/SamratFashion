import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  saveFormDraft,
  loadFormDraft,
  clearFormDraft,
  type StorageLike,
} from "../lib/formDraft.ts";

function createMemoryStorage(): StorageLike & { store: Map<string, string> } {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (key) => store.get(key) ?? null,
    setItem: (key, value) => {
      store.set(key, value);
    },
    removeItem: (key) => {
      store.delete(key);
    },
  };
}

test("formDraft: saves, loads, and clears form draft round-trip", () => {
  const storage = createMemoryStorage();
  saveFormDraft(
    "auth_register",
    { name: "Aditya Raj", email: "aditya@example.com", phone: "9876543210", acceptTerms: true },
    60_000,
    storage
  );

  const restored = loadFormDraft<{
    name: string;
    email: string;
    phone: string;
    acceptTerms: boolean;
  }>("auth_register", storage);

  assert.deepStrictEqual(restored, {
    name: "Aditya Raj",
    email: "aditya@example.com",
    phone: "9876543210",
    acceptTerms: true,
  });

  clearFormDraft("auth_register", storage);
  assert.strictEqual(loadFormDraft("auth_register", storage), null);
});

test("formDraft: expires stale drafts and ignores corrupted JSON", () => {
  const storage = createMemoryStorage();
  saveFormDraft("auth_login", { email: "user@example.com" }, 1000, storage);

  assert.strictEqual(
    loadFormDraft("auth_login", storage, Date.now() + 5000),
    null
  );
  assert.strictEqual(storage.store.size, 0);

  storage.setItem("vc_form_draft:broken", "{bad-json");
  assert.strictEqual(loadFormDraft("broken", storage), null);
  assert.strictEqual(storage.store.has("vc_form_draft:broken"), false);
});

test("formDraft: register and login drafts never store password fields", () => {
  const registerPath = path.resolve(
    import.meta.dirname,
    "../app/(auth)/register/page.tsx"
  );
  const registerSrc = fs.readFileSync(registerPath, "utf-8");
  const registerDraftBlock = registerSrc.match(
    /saveFormDraft\("auth_register",\s*\{[\s\S]*?\}\)/
  )?.[0];
  assert.ok(registerDraftBlock, "Register page should call saveFormDraft");
  assert.doesNotMatch(registerDraftBlock, /password|confirmPassword/i);

  const loginPath = path.resolve(
    import.meta.dirname,
    "../app/(auth)/login/page.tsx"
  );
  const loginSrc = fs.readFileSync(loginPath, "utf-8");
  const loginDraftBlock = loginSrc.match(
    /saveFormDraft\("auth_login",\s*\{[\s\S]*?\}\)/
  )?.[0];
  assert.ok(loginDraftBlock, "Login page should call saveFormDraft");
  assert.doesNotMatch(loginDraftBlock, /password/i);
});
