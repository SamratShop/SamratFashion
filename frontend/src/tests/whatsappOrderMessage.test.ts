import test from "node:test";
import assert from "node:assert/strict";
import { buildAdminOrderWhatsAppMessage } from "../lib/whatsappOrderMessage.ts";

test("buildAdminOrderWhatsAppMessage includes order number, product details, product link, and order link", () => {
  const msg = buildAdminOrderWhatsAppMessage({
    orderId: "67a1234567890abcdef12345",
    orderNumber: "SF-2026-692268",
    customerName: "Aditya",
    baseUrl: "https://virasatclub.com",
    items: [
      {
        productName: "Classic Mandarin Collar Textured Nehru Jacket",
        selectedSize: "L",
        selectedColor: "Sage Green",
        quantity: 2,
        productId: {
          _id: "prod1",
          slug: "classic-mandarin-collar-textured-nehru-jacket",
        },
      },
    ],
  });

  assert.match(msg, /#SF-2026-692268/);
  assert.match(msg, /Hello Aditya/);
  assert.match(
    msg,
    /Classic Mandarin Collar Textured Nehru Jacket \(Size: L, Color: Sage Green, Qty: 2\)/
  );
  assert.match(
    msg,
    /Product Link: https:\/\/virasatclub\.com\/shop\/classic-mandarin-collar-textured-nehru-jacket\?color=Sage%20Green/
  );
  assert.match(
    msg,
    /Order Link \(sign in required\): https:\/\/virasatclub\.com\/account\/orders\/67a1234567890abcdef12345/
  );
});

test("buildAdminOrderWhatsAppMessage omits product link gracefully when slug is unavailable", () => {
  const msg = buildAdminOrderWhatsAppMessage({
    orderId: "ord-123",
    orderNumber: "SF-2026-000001",
    baseUrl: "https://virasatclub.com/",
    items: [
      {
        productName: "Festive Kurta",
        selectedSize: "M",
        quantity: 1,
        productId: "raw-id-only",
      },
    ],
  });

  assert.match(msg, /#SF-2026-000001/);
  assert.match(msg, /Festive Kurta \(Size: M, Qty: 1\)/);
  assert.doesNotMatch(msg, /Product Link:/);
  assert.match(msg, /https:\/\/virasatclub\.com\/account\/orders\/ord-123/);
});
