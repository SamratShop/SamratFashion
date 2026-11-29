"use client";

import { useState, useEffect } from "react";
import { api } from "@/lib/api";
import { X, AlertCircle, RefreshCw, RotateCcw } from "lucide-react";
import Image from "next/image";

interface ExchangeVariantOption {
  _id: string;
  size: string;
  color: string;
  sku: string;
  stock: number;
  additionalPrice: number;
  isAvailable: boolean;
}

export function ReturnRequestModal({ order, onClose, onSuccess }: { order: any, onClose: () => void, onSuccess: () => void }) {
  const [requestType, setRequestType] = useState<"EXCHANGE" | "RETURN">("EXCHANGE");
  const [loading, setLoading] = useState(false);
  const [optionsLoading, setOptionsLoading] = useState(true);
  const [exchangeOptions, setExchangeOptions] = useState<Record<string, ExchangeVariantOption[]>>({});
  const [error, setError] = useState("");
  const [customerNote, setCustomerNote] = useState("");

  useEffect(() => {
    let active = true;
    const loadOptions = async () => {
      try {
        const res = await api.get(`/orders/${order._id}/exchange-options`);
        if (active && res.data?.success && res.data.data) {
          setExchangeOptions(res.data.data);
        }
      } catch {
        // Keep empty options; return & refund still works
      } finally {
        if (active) setOptionsLoading(false);
      }
    };
    loadOptions();
    return () => {
      active = false;
    };
  }, [order._id]);

  // Calculate returnable items
  const returnedQuantities: Record<string, number> = {};
  if (order.returns) {
    order.returns.forEach((r: any) => {
      if (!['CANCELLED', 'REJECTED', 'REJECTED_AFTER_INSPECTION'].includes(r.status)) {
        r.items.forEach((item: any) => {
          returnedQuantities[item.variantId] = (returnedQuantities[item.variantId] || 0) + item.quantity;
        });
      }
    });
  }

  const returnableItems = order.items.map((item: any) => ({
    ...item,
    returnableQty: item.quantity - (returnedQuantities[item.variantId] || 0),
    selectedQty: 0,
    reason: 'WRONG_SIZE',
    exchangeVariantId: '',
  })).filter((item: any) => item.returnableQty > 0);

  const [items, setItems] = useState(returnableItems);

  const handleSubmit = async () => {
    const selectedRaw = items.filter((i: any) => i.selectedQty > 0);
    if (selectedRaw.length === 0) {
      setError(`Please select at least one item to ${requestType === "EXCHANGE" ? "exchange" : "return"}`);
      return;
    }

    if (requestType === "EXCHANGE") {
      const missingTarget = selectedRaw.find((i: any) => !i.exchangeVariantId);
      if (missingTarget) {
        setError(`Please select a replacement size/color for ${missingTarget.productName}`);
        return;
      }
    }

    const selectedItems = selectedRaw.map((i: any) => ({
      variantId: i.variantId,
      quantity: i.selectedQty,
      reason: i.reason,
      ...(requestType === "EXCHANGE" ? { exchangeVariantId: i.exchangeVariantId } : {}),
    }));

    setLoading(true);
    setError("");

    try {
      await api.post(`/orders/${order._id}/returns`, {
        requestType,
        items: selectedItems,
        customerNote
      });
      onSuccess();
    } catch (err: any) {
      setError(err.response?.data?.message || `Failed to submit ${requestType === "EXCHANGE" ? "exchange" : "return"} request`);
    } finally {
      setLoading(false);
    }
  };

  if (returnableItems.length === 0) {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
        <div className="bg-surface-container-lowest p-5 sm:p-6 rounded-xl w-full max-w-md relative">
          <button onClick={onClose} aria-label="Close" className="absolute right-3 top-3 p-2 min-w-[40px] min-h-[40px] flex items-center justify-center text-on-surface-variant hover:text-on-surface"><X className="w-5 h-5"/></button>
          <h2 className="font-headline-sm text-lg sm:text-headline-sm mb-4 pr-10">Request Return</h2>
          <p className="text-sm text-on-surface-variant">There are no items eligible for return in this order.</p>
        </div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-3 sm:p-4">
      <div className="bg-surface-container-lowest rounded-xl w-full max-w-2xl max-h-[92vh] sm:max-h-[90vh] overflow-y-auto relative border border-outline-variant/20 shadow-xl">
        <div className="sticky top-0 bg-surface-container-lowest z-10 px-4 sm:px-6 py-3.5 sm:py-4 border-b border-outline-variant/20 flex justify-between items-center gap-3">
          <h2 className="font-headline-sm text-lg sm:text-headline-sm">Return or Exchange Items</h2>
          <button onClick={onClose} aria-label="Close" className="p-2 -mr-2 min-w-[40px] min-h-[40px] flex items-center justify-center text-on-surface-variant hover:text-on-surface cursor-pointer"><X className="w-6 h-6"/></button>
        </div>

        <div className="p-4 sm:p-6 space-y-5 sm:space-y-6">
          {/* Request Type Switcher */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
            <button
              type="button"
              onClick={() => { setRequestType("EXCHANGE"); setError(""); }}
              className={`p-3.5 rounded-xl border text-left transition-colors active:scale-[0.98] cursor-pointer flex items-start gap-3 ${
                requestType === "EXCHANGE"
                  ? "bg-primary/5 border-primary ring-1 ring-primary text-on-surface"
                  : "bg-surface border-outline-variant/40 text-on-surface-variant hover:border-outline-variant"
              }`}
            >
              <RefreshCw className={`w-5 h-5 shrink-0 mt-0.5 ${requestType === "EXCHANGE" ? "text-primary" : "text-on-surface-variant"}`} />
              <div>
                <div className="font-bold text-sm text-on-surface">Direct Exchange</div>
                <div className="text-xs text-on-surface-variant mt-0.5">
                  Swap for another size or color (or same item if damaged)
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => { setRequestType("RETURN"); setError(""); }}
              className={`p-3.5 rounded-xl border text-left transition-colors active:scale-[0.98] cursor-pointer flex items-start gap-3 ${
                requestType === "RETURN"
                  ? "bg-primary/5 border-primary ring-1 ring-primary text-on-surface"
                  : "bg-surface border-outline-variant/40 text-on-surface-variant hover:border-outline-variant"
              }`}
            >
              <RotateCcw className={`w-5 h-5 shrink-0 mt-0.5 ${requestType === "RETURN" ? "text-primary" : "text-on-surface-variant"}`} />
              <div>
                <div className="font-bold text-sm text-on-surface">Return &amp; Refund</div>
                <div className="text-xs text-on-surface-variant mt-0.5">
                  Get a refund back to your original payment method
                </div>
              </div>
            </button>
          </div>

          {error && (
            <div className="p-4 bg-red-50 text-red-700 rounded-lg flex items-center gap-2 text-sm">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="space-y-4">
            <h3 className="font-title-md text-title-md font-semibold">
              {requestType === "EXCHANGE" ? "Select items to exchange" : "Select items to return"}
            </h3>
            {items.map((item: any, idx: number) => {
              const pid = String(item.productId?._id || item.productId || "");
              const variants = exchangeOptions[pid] || [];
              const origVariant = variants.find((v) => v._id === String(item.variantId));
              const origAdditional = origVariant?.additionalPrice ?? 0;

              return (
              <div key={idx} className="flex gap-3 sm:gap-4 p-3 sm:p-4 border border-outline-variant/20 rounded-lg bg-surface">
                <div className="w-14 h-[72px] sm:w-16 sm:h-20 bg-surface-container rounded shrink-0 relative overflow-hidden">
                  <Image src={item.productImage || '/placeholder.png'} alt={item.productName} fill className="object-cover" />
                </div>
                <div className="flex-1 min-w-0 flex flex-col justify-between gap-2.5">
                  <div>
                    <h4 className="font-label-lg font-bold text-sm sm:text-base leading-snug">{item.productName}</h4>
                    <p className="text-xs sm:text-sm text-on-surface-variant">Size: {item.selectedSize} | Color: {item.selectedColor}</p>
                  </div>
                  <div className="flex flex-col sm:flex-row gap-3 sm:gap-4 sm:items-center">
                    <div className="flex-1">
                      <label className="text-[11px] sm:text-xs text-on-surface-variant block mb-1">
                        {requestType === "EXCHANGE" ? "Exchange Qty" : "Return Qty"} (Max {item.returnableQty})
                      </label>
                      <select
                        value={item.selectedQty}
                        onChange={(e) => {
                          const newItems = [...items];
                          newItems[idx].selectedQty = parseInt(e.target.value);
                          setItems(newItems);
                        }}
                        className="w-full bg-surface-container border border-outline-variant/30 rounded p-1.5 text-sm focus:outline-primary"
                      >
                        <option value={0}>0</option>
                        {Array.from({length: item.returnableQty}, (_, i) => i + 1).map(num => (
                          <option key={num} value={num}>{num}</option>
                        ))}
                      </select>
                    </div>
                    {item.selectedQty > 0 && (
                      <div className="flex-[2]">
                        <label className="text-xs text-on-surface-variant block mb-1">Reason</label>
                        {!!item.customDesignId || (item.customizationSnapshot && !!item.customizationSnapshot.previewImage) ? (
                          <>
                            <select
                              value={['DAMAGED', 'WRONG_PRODUCT'].includes(item.reason) ? item.reason : 'DAMAGED'}
                              onChange={(e) => {
                                const newItems = [...items];
                                newItems[idx].reason = e.target.value;
                                setItems(newItems);
                              }}
                              className="w-full bg-surface-container border border-outline-variant/30 rounded p-1.5 text-sm focus:outline-primary font-bold text-red-700"
                            >
                              <option value="DAMAGED">Damaged Item</option>
                              <option value="WRONG_PRODUCT">Wrong Product / Wrong Package</option>
                            </select>
                            <span className="text-[10px] text-amber-700 font-bold block mt-1">
                              Custom-printed items can only be returned or exchanged if damaged or wrong product.
                            </span>
                          </>
                        ) : (
                          <select
                            value={item.reason}
                            onChange={(e) => {
                              const newItems = [...items];
                              newItems[idx].reason = e.target.value;
                              setItems(newItems);
                            }}
                            className="w-full bg-surface-container border border-outline-variant/30 rounded p-1.5 text-sm focus:outline-primary"
                          >
                            <option value="WRONG_SIZE">Wrong Size</option>
                            <option value="WRONG_PRODUCT">Wrong Product</option>
                            <option value="DAMAGED">Damaged</option>
                            <option value="DEFECTIVE">Defective</option>
                            <option value="NOT_AS_DESCRIBED">Not as Described</option>
                            <option value="OTHER">Other</option>
                          </select>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Direct Exchange Target Variant Picker */}
                  {requestType === "EXCHANGE" && item.selectedQty > 0 && (
                    <div className="pt-1">
                      <label className="text-xs font-semibold text-on-surface block mb-1">
                        Replace With (Size / Color)
                      </label>
                      {optionsLoading ? (
                        <p className="text-xs text-on-surface-variant">Loading available sizes...</p>
                      ) : variants.length === 0 ? (
                        <p className="text-xs text-amber-700">
                          No replacement variants found for this product. You can choose Return &amp; Refund instead.
                        </p>
                      ) : (
                        <select
                          value={item.exchangeVariantId}
                          onChange={(e) => {
                            const newItems = [...items];
                            newItems[idx].exchangeVariantId = e.target.value;
                            setItems(newItems);
                          }}
                          className="w-full bg-surface-container border border-outline-variant/40 rounded p-2 text-sm focus:outline-primary"
                        >
                          <option value="">-- Choose replacement size / color --</option>
                          {variants.map((v) => {
                            const hasStock = v.isAvailable && v.stock >= item.selectedQty;
                            const samePrice = v.additionalPrice === origAdditional;
                            const isCurrent = v._id === String(item.variantId);
                            const disabled = !hasStock || !samePrice;
                            const labelParts = [
                              v.size || "Free Size",
                              v.color || "",
                              isCurrent ? "(Same variant)" : "",
                              !hasStock ? "— Out of stock" : !samePrice ? "— Price differs" : `(${v.stock} in stock)`,
                            ].filter(Boolean);
                            return (
                              <option key={v._id} value={v._id} disabled={disabled}>
                                {labelParts.join(" · ")}
                              </option>
                            );
                          })}
                        </select>
                      )}
                    </div>
                  )}
                </div>
              </div>
              );
            })}
          </div>

          <div>
            <label className="font-title-md text-title-md font-semibold block mb-2">Additional Notes (Optional)</label>
            <textarea
              value={customerNote}
              onChange={(e) => setCustomerNote(e.target.value)}
              className="w-full bg-surface-container border border-outline-variant/30 rounded-lg p-3 min-h-[100px] focus:outline-primary"
              placeholder={
                requestType === "EXCHANGE"
                  ? "Any notes about your exchange request..."
                  : "Tell us more about why you are returning these items..."
              }
            ></textarea>
          </div>
        </div>

        <div className="sticky bottom-0 bg-surface-container-lowest z-10 px-4 sm:px-6 py-3 sm:py-4 border-t border-outline-variant/20 flex flex-col-reverse sm:flex-row justify-end gap-2 sm:gap-4">
          <button onClick={onClose} disabled={loading} className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 rounded-lg font-label-lg font-bold hover:bg-surface-container disabled:opacity-50 transition-colors cursor-pointer">Cancel</button>
          <button onClick={handleSubmit} disabled={loading} className="w-full sm:w-auto min-h-[44px] px-6 py-2.5 bg-primary text-on-primary rounded-lg font-label-lg font-bold hover:bg-primary/90 active:scale-[0.97] disabled:opacity-50 flex items-center justify-center gap-2 transition-[opacity,transform] cursor-pointer">
            {loading ? (
              <>
                <span className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                <span>{requestType === "EXCHANGE" ? "Submitting Exchange..." : "Submitting Return..."}</span>
              </>
            ) : (
              <span>{requestType === "EXCHANGE" ? "Submit Exchange Request" : "Submit Return"}</span>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
