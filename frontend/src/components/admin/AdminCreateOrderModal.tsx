"use client";

import { useState, useEffect } from "react";
import { api } from "@/lib/api";
import { toast } from "sonner";

interface ProductVariantOption {
  _id: string;
  size: string;
  color: string;
  sku?: string;
  stock: number;
  additionalPrice?: number;
  isAvailable?: boolean;
}

interface ProductSearchItem {
  _id: string;
  name: string;
  basePrice: number;
  images?: string[];
  variants: ProductVariantOption[];
}

interface SelectedOrderItem {
  productId: string;
  variantId: string;
  productName: string;
  size: string;
  color: string;
  unitPrice: number;
  quantity: number;
  maxStock: number;
}

interface AdminCreateOrderModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreated: (orderId: string) => void;
}

export function AdminCreateOrderModal({ isOpen, onClose, onCreated }: AdminCreateOrderModalProps) {
  const [customerName, setCustomerName] = useState("");
  const [customerPhone, setCustomerPhone] = useState("");
  const [customerEmail, setCustomerEmail] = useState("");

  const [fullName, setFullName] = useState("");
  const [addressPhone, setAddressPhone] = useState("");
  const [addressLine1, setAddressLine1] = useState("");
  const [addressLine2, setAddressLine2] = useState("");
  const [city, setCity] = useState("");
  const [stateName, setStateName] = useState("");
  const [postalCode, setPostalCode] = useState("");

  const [productQuery, setProductQuery] = useState("");
  const [searchResults, setSearchResults] = useState<ProductSearchItem[]>([]);
  const [searching, setSearching] = useState(false);
  const [selectedItems, setSelectedItems] = useState<SelectedOrderItem[]>([]);

  const [paymentMode, setPaymentMode] = useState<"PENDING" | "PAID_UPI" | "PAID_BANK_TRANSFER" | "PAID_CASH">("PENDING");
  const [paymentReference, setPaymentReference] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState<{ code: string; discount: number } | null>(null);
  const [applyingCoupon, setApplyingCoupon] = useState(false);
  const [manualDiscount, setManualDiscount] = useState("");
  const [freeShipping, setFreeShipping] = useState(false);
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [customerFoundNote, setCustomerFoundNote] = useState("");

  useEffect(() => {
    if (!isOpen) return;
    const digits = customerPhone.replace(/\D/g, "");
    if (digits.length !== 10) {
      setCustomerFoundNote("");
      return;
    }
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const res = await api.get("/admin/customers", { params: { search: digits, limit: 1 } });
        const list = res.data?.data?.customers || res.data?.data?.items || res.data?.data || [];
        const match = Array.isArray(list) ? list[0] : null;
        if (!cancelled && match) {
          if (!customerName.trim() && match.name) setCustomerName(match.name);
          if (!fullName.trim() && match.name) setFullName(match.name);
          if (!customerEmail.trim() && match.email && !String(match.email).endsWith(".local")) {
            setCustomerEmail(match.email);
          }
          setCustomerFoundNote(`Existing customer: ${match.name}`);
        } else if (!cancelled) {
          setCustomerFoundNote("");
        }
      } catch {
        // Ignore lookup failure
      }
    }, 350);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [isOpen, customerPhone]);

  useEffect(() => {
    if (!isOpen) return;
    const trimmed = productQuery.trim();
    const timer = setTimeout(async () => {
      setSearching(true);
      try {
        const res = await api.get("/admin/products", {
          params: { search: trimmed || undefined, status: "ACTIVE", limit: 8 },
        });
        const items = res.data?.data?.products || res.data?.data?.items || res.data?.data || [];
        setSearchResults(Array.isArray(items) ? items : []);
      } catch {
        setSearchResults([]);
      } finally {
        setSearching(false);
      }
    }, 250);
    return () => clearTimeout(timer);
  }, [isOpen, productQuery]);

  if (!isOpen) return null;

  const handleAddVariant = (product: ProductSearchItem, variant: ProductVariantOption) => {
    if ((variant.stock ?? 0) <= 0 || variant.isAvailable === false) {
      toast.error("This variant is out of stock.");
      return;
    }
    const unitPrice = Math.round(product.basePrice + (variant.additionalPrice || 0));
    setSelectedItems((prev) => {
      const existing = prev.find((i) => i.variantId === variant._id);
      if (existing) {
        if (existing.quantity >= variant.stock) {
          toast.error(`Only ${variant.stock} units available in stock.`);
          return prev;
        }
        return prev.map((i) =>
          i.variantId === variant._id ? { ...i, quantity: i.quantity + 1 } : i
        );
      }
      return [
        ...prev,
        {
          productId: product._id,
          variantId: variant._id,
          productName: product.name,
          size: variant.size,
          color: variant.color,
          unitPrice,
          quantity: 1,
          maxStock: variant.stock,
        },
      ];
    });
  };

  const subtotal = selectedItems.reduce((sum, item) => sum + item.unitPrice * item.quantity, 0);
  const effectiveDiscount = appliedCoupon
    ? appliedCoupon.discount
    : Math.max(0, Math.min(subtotal > 0 ? subtotal - 1 : 0, Math.round(Number(manualDiscount) || 0)));
  const estimatedTotal = Math.max(selectedItems.length > 0 ? 1 : 0, subtotal - effectiveDiscount);

  const handleApplyCoupon = async () => {
    const code = couponInput.trim().toUpperCase();
    if (!code) return;
    if (selectedItems.length === 0) {
      toast.error("Add at least one item before applying a coupon.");
      return;
    }
    setApplyingCoupon(true);
    try {
      const res = await api.post("/admin/orders/validate-coupon", {
        couponCode: code,
        customerPhone: customerPhone.trim() || undefined,
        items: selectedItems.map((i) => ({
          productId: i.productId,
          variantId: i.variantId,
          quantity: i.quantity,
        })),
      });
      const disc = Number(res.data?.data?.discountAmount) || 0;
      setAppliedCoupon({ code, discount: disc });
      setManualDiscount("");
      toast.success(`Coupon ${code} applied (-₹${disc.toLocaleString("en-IN")})`);
    } catch (err: any) {
      setAppliedCoupon(null);
      toast.error(err.response?.data?.message || "Invalid or inapplicable coupon.");
    } finally {
      setApplyingCoupon(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    if (selectedItems.length === 0) {
      toast.error("Please add at least one product item.");
      return;
    }
    if (paymentMode !== "PENDING" && paymentReference.trim().length < 4) {
      toast.error("Payment reference / UTR ID (min 4 chars) is required for paid orders.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await api.post("/admin/orders", {
        customer: {
          name: customerName.trim(),
          phone: customerPhone.trim(),
          email: customerEmail.trim() || undefined,
        },
        shippingAddress: {
          fullName: (fullName || customerName).trim(),
          phone: (addressPhone || customerPhone).trim(),
          addressLine1: addressLine1.trim(),
          addressLine2: addressLine2.trim() || undefined,
          city: city.trim(),
          state: stateName.trim(),
          postalCode: postalCode.trim(),
        },
        items: selectedItems.map((i) => ({
          productId: i.productId,
          variantId: i.variantId,
          quantity: i.quantity,
        })),
        paymentMode,
        paymentReference: paymentMode !== "PENDING" ? paymentReference.trim() : undefined,
        couponCode: appliedCoupon?.code || undefined,
        manualDiscount: !appliedCoupon && effectiveDiscount > 0 ? effectiveDiscount : undefined,
        freeShipping,
        notes: notes.trim() || undefined,
      });
      toast.success(res.data?.message || "Order placed on behalf of customer.");
      onCreated(res.data?.data?._id);
    } catch (err: any) {
      toast.error(err.response?.data?.message || "Failed to create order.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-3 sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="create-order-modal-title"
    >
      <div className="bg-surface-container-lowest border border-outline-variant/40 rounded-xl shadow-2xl w-full max-w-2xl max-h-[92vh] flex flex-col overflow-hidden">
        <div className="px-5 py-4 border-b border-outline-variant/30 flex items-center justify-between bg-surface">
          <div>
            <h2 id="create-order-modal-title" className="font-headline-sm text-base font-bold text-on-surface">
              Place Order on Behalf of Customer
            </h2>
            <p className="text-[11px] text-on-surface-variant font-mono mt-0.5">
              Assisted order for WhatsApp, Phone, or Walk-in customers
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 text-on-surface-variant hover:text-on-surface rounded-lg cursor-pointer"
            aria-label="Close modal"
          >
            <span className="material-symbols-outlined text-[20px]">close</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 overflow-y-auto space-y-5 flex-1">
          {/* Customer Details */}
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-mono text-xs font-bold uppercase text-on-surface">1. Customer Details</h3>
              {customerFoundNote && (
                <span className="font-mono text-[10px] font-bold text-emerald-700 bg-emerald-50 border border-emerald-200 px-2 py-0.5 rounded-full">
                  {customerFoundNote}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                type="text"
                required
                value={customerName}
                onChange={(e) => {
                  setCustomerName(e.target.value);
                  if (!fullName) setFullName(e.target.value);
                }}
                placeholder="Customer Name *"
                className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface"
              />
              <input
                type="tel"
                required
                value={customerPhone}
                onChange={(e) => {
                  setCustomerPhone(e.target.value);
                  if (!addressPhone) setAddressPhone(e.target.value);
                }}
                placeholder="10-digit Phone *"
                className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface font-mono"
              />
              <input
                type="email"
                value={customerEmail}
                onChange={(e) => setCustomerEmail(e.target.value)}
                placeholder="Email (Optional)"
                className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface"
              />
            </div>
          </div>

          {/* Shipping Address */}
          <div className="space-y-2.5">
            <h3 className="font-mono text-xs font-bold uppercase text-on-surface">2. Shipping Address</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <input
                type="text"
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Recipient Full Name *"
                className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface"
              />
              <input
                type="tel"
                required
                value={addressPhone}
                onChange={(e) => setAddressPhone(e.target.value)}
                placeholder="Delivery Phone *"
                className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface font-mono"
              />
              <input
                type="text"
                required
                value={addressLine1}
                onChange={(e) => setAddressLine1(e.target.value)}
                placeholder="Address Line 1 (House, Street, Area) *"
                className="sm:col-span-2 px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface"
              />
              <input
                type="text"
                value={addressLine2}
                onChange={(e) => setAddressLine2(e.target.value)}
                placeholder="Landmark / Line 2 (Optional)"
                className="sm:col-span-2 px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface"
              />
              <input
                type="text"
                required
                value={city}
                onChange={(e) => setCity(e.target.value)}
                placeholder="City *"
                className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface"
              />
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  required
                  value={stateName}
                  onChange={(e) => setStateName(e.target.value)}
                  placeholder="State *"
                  className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface"
                />
                <input
                  type="text"
                  required
                  maxLength={6}
                  value={postalCode}
                  onChange={(e) => setPostalCode(e.target.value)}
                  placeholder="PIN (6 digits) *"
                  className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface font-mono"
                />
              </div>
            </div>
          </div>

          {/* Product Picker */}
          <div className="space-y-2.5">
            <h3 className="font-mono text-xs font-bold uppercase text-on-surface">3. Add Products (Name or SKU / Code)</h3>
            <input
              type="text"
              value={productQuery}
              onChange={(e) => setProductQuery(e.target.value)}
              placeholder="Search active products by name, slug, or SKU / product code..."
              className="w-full px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface"
            />
            {searching ? (
              <p className="text-[11px] font-mono text-on-surface-variant">Searching products...</p>
            ) : (
              <div className="max-h-40 overflow-y-auto space-y-1.5 border border-outline-variant/30 rounded-lg p-2 bg-surface-container-low/40">
                {searchResults.length === 0 ? (
                  <p className="text-[11px] font-mono text-on-surface-variant px-2 py-1">No active products found.</p>
                ) : (
                  searchResults.map((prod) => (
                    <div key={prod._id} className="p-2 rounded bg-surface border border-outline-variant/30 space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-on-surface truncate">{prod.name}</span>
                        <span className="font-mono text-[11px] text-on-surface-variant tabular-nums shrink-0">
                          Base ₹{prod.basePrice.toLocaleString("en-IN")}
                        </span>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {(prod.variants || []).map((v) => {
                          const out = (v.stock ?? 0) <= 0 || v.isAvailable === false;
                          const queryTrimmed = productQuery.trim().toLowerCase();
                          const skuMatched = Boolean(queryTrimmed && v.sku?.toLowerCase().includes(queryTrimmed));
                          return (
                            <button
                              key={v._id}
                              type="button"
                              disabled={out}
                              onClick={() => handleAddVariant(prod, v)}
                              title={v.sku ? `SKU: ${v.sku}` : undefined}
                              className={`px-2 py-1 rounded border text-[10px] font-mono text-on-surface disabled:opacity-40 cursor-pointer ${
                                skuMatched
                                  ? "border-primary bg-primary/10 font-bold"
                                  : "border-outline-variant/60 bg-surface-container-low hover:border-primary"
                              }`}
                            >
                              + {v.color} / {v.size}{v.sku ? ` · ${v.sku}` : ""} ({v.stock})
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  ))
                )}
              </div>
            )}

            {selectedItems.length > 0 && (
              <div className="space-y-1.5 pt-1">
                {selectedItems.map((item) => (
                  <div
                    key={item.variantId}
                    className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-primary/5 border border-primary/20 text-xs"
                  >
                    <div className="min-w-0 flex-1">
                      <p className="font-semibold text-on-surface truncate">{item.productName}</p>
                      <p className="font-mono text-[10px] text-on-surface-variant">
                        {item.color} · {item.size} · ₹{item.unitPrice.toLocaleString("en-IN")} each
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0 font-mono">
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedItems((prev) =>
                            prev
                              .map((i) => (i.variantId === item.variantId ? { ...i, quantity: i.quantity - 1 } : i))
                              .filter((i) => i.quantity > 0)
                          )
                        }
                        className="w-6 h-6 rounded border border-outline-variant bg-surface text-on-surface font-bold cursor-pointer"
                      >
                        -
                      </button>
                      <span className="w-6 text-center font-bold tabular-nums">{item.quantity}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedItems((prev) =>
                            prev.map((i) =>
                              i.variantId === item.variantId && i.quantity < i.maxStock
                                ? { ...i, quantity: i.quantity + 1 }
                                : i
                            )
                          )
                        }
                        className="w-6 h-6 rounded border border-outline-variant bg-surface text-on-surface font-bold cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
                {/* Coupon & Discount */}
                <div className="pt-2 border-t border-outline-variant/30 space-y-2">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <div className="flex gap-1.5">
                      <input
                        type="text"
                        value={couponInput}
                        onChange={(e) => setCouponInput(e.target.value.toUpperCase())}
                        disabled={Boolean(appliedCoupon)}
                        placeholder="Coupon Code (e.g. SAVE10)"
                        className="flex-1 min-w-0 px-2.5 py-1.5 text-xs bg-surface border border-outline-variant rounded-lg font-mono uppercase text-on-surface disabled:opacity-60"
                      />
                      {appliedCoupon ? (
                        <button
                          type="button"
                          onClick={() => {
                            setAppliedCoupon(null);
                            setCouponInput("");
                          }}
                          className="px-3 py-1.5 rounded-lg border border-outline-variant text-xs font-bold text-error hover:bg-error/10 cursor-pointer"
                        >
                          Remove
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={handleApplyCoupon}
                          disabled={applyingCoupon || !couponInput.trim()}
                          className="px-3 py-1.5 rounded-lg bg-neutral-900 text-white text-xs font-bold hover:bg-neutral-800 disabled:opacity-40 cursor-pointer"
                        >
                          {applyingCoupon ? "..." : "Apply"}
                        </button>
                      )}
                    </div>
                    {!appliedCoupon && (
                      <input
                        type="number"
                        min={0}
                        max={Math.max(0, subtotal - 1)}
                        value={manualDiscount}
                        onChange={(e) => setManualDiscount(e.target.value)}
                        placeholder="Or Manual Flat Discount (₹)"
                        className="px-2.5 py-1.5 text-xs bg-surface border border-outline-variant rounded-lg font-mono text-on-surface tabular-nums"
                      />
                    )}
                  </div>
                  <div className="space-y-1 font-mono text-xs pt-1">
                    <div className="flex justify-between text-on-surface-variant">
                      <span>Subtotal</span>
                      <span className="tabular-nums">₹{subtotal.toLocaleString("en-IN")}</span>
                    </div>
                    {effectiveDiscount > 0 && (
                      <div className="flex justify-between text-emerald-700 font-semibold">
                        <span>Discount {appliedCoupon ? `(${appliedCoupon.code})` : "(Manual)"}</span>
                        <span className="tabular-nums">-₹{effectiveDiscount.toLocaleString("en-IN")}</span>
                      </div>
                    )}
                    <div className="flex justify-between font-bold text-on-surface border-t border-outline-variant/20 pt-1">
                      <span>Payable Total (excl. shipping)</span>
                      <span className="tabular-nums">₹{estimatedTotal.toLocaleString("en-IN")}</span>
                    </div>
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Payment & Shipping Options */}
          <div className="space-y-2.5">
            <h3 className="font-mono text-xs font-bold uppercase text-on-surface">4. Payment &amp; Notes</h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as any)}
                className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface font-mono"
              >
                <option value="PENDING">Awaiting Payment (Pending)</option>
                <option value="PAID_UPI">Already Paid — UPI</option>
                <option value="PAID_BANK_TRANSFER">Already Paid — Bank Transfer</option>
                <option value="PAID_CASH">Already Paid — Cash</option>
              </select>
              {paymentMode !== "PENDING" && (
                <input
                  type="text"
                  required
                  minLength={4}
                  value={paymentReference}
                  onChange={(e) => setPaymentReference(e.target.value)}
                  placeholder="UTR / Receipt Reference ID *"
                  className="px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface font-mono"
                />
              )}
            </div>
            <label className="flex items-center gap-2 text-xs font-mono text-on-surface cursor-pointer select-none">
              <input
                type="checkbox"
                checked={freeShipping}
                onChange={(e) => setFreeShipping(e.target.checked)}
                className="rounded border-outline-variant text-primary cursor-pointer"
              />
              <span>Waive shipping fee (Free Shipping)</span>
            </label>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Staff Note (Optional, e.g. Ordered via WhatsApp)"
              className="w-full px-3 py-2 text-xs bg-surface border border-outline-variant rounded-lg text-on-surface"
            />
          </div>

          <div className="pt-2 border-t border-outline-variant/30 flex justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 rounded-lg border border-outline-variant text-xs font-bold text-on-surface hover:bg-surface-container-low cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting || selectedItems.length === 0}
              className="px-5 py-2 rounded-lg bg-primary text-on-primary text-xs font-bold hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {submitting ? "Placing Order..." : "Create Order"}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
