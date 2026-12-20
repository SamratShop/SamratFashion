"use client";

import { useEffect, useState, use, useCallback, useRef } from "react";
import { api } from "@/lib/api";
import { fetchAdminPermissions, canManage, type AdminPermissionsData } from "@/lib/adminPermissions";
import { markAdminSectionSeen } from "@/lib/adminUnread";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ReverseShippingManager } from "@/components/admin/ReverseShippingManager";
import { toast } from "sonner";
import { appConfirm, appPrompt } from "@/lib/dialog";

export default function AdminReturnDetail({ params }: { params: Promise<{ id: string }> }) {
  const unwrappedParams = use(params);
  const router = useRouter();
  const returnId = unwrappedParams.id;
  const [adminPerms, setAdminPerms] = useState<AdminPermissionsData | null>(null);
  const canManageReturns = canManage(adminPerms, "returns");
  
  const [ret, setRet] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusLoading, setStatusLoading] = useState(false);
  const [reverseShipment, setReverseShipment] = useState<any>(null);
  const markedSeenRef = useRef(false);

  const fetchReturn = useCallback(async () => {
    try {
      const res = await api.get(`/admin/returns/${returnId}`);
      setRet(res.data.data);
      try {
        const revRes = await api.get(`/admin/returns/${returnId}/reverse-shipment`);
        setReverseShipment(revRes.data?.data || null);
      } catch {
        setReverseShipment(null);
      }
    } catch (err: any) {
      setError(err.response?.data?.message || "Failed to load return details");
    } finally {
      setLoading(false);
    }
  }, [returnId]);

  useEffect(() => {
    fetchReturn();
    fetchAdminPermissions().then(setAdminPerms).catch(() => {});
    if (!markedSeenRef.current) {
      markedSeenRef.current = true;
      markAdminSectionSeen("returns");
    }
  }, [fetchReturn]);

  const handleAction = async (action: string) => {
    const note = await appPrompt({
      title: `Return Action: ${action.replace(/-/g, " ").toUpperCase()}`,
      description: "Enter an optional admin note for this action:",
      placeholder: "Optional note...",
      confirmLabel: "Proceed",
    });
    if (note === null) return;

    setStatusLoading(true);
    try {
      await api.post(`/admin/returns/${returnId}/${action}`, { adminNote: note });
      await fetchReturn();
    } catch (err: any) {
      toast.error(err.response?.data?.message || `Failed to ${action} return`);
    } finally {
      setStatusLoading(false);
    }
  };

  const getStatusColor = (status: string) => {
    switch(status) {
      case "REQUESTED": 
      case "INSPECTING": return "bg-secondary-container/10 text-secondary border-secondary/20";
      case "APPROVED": return "bg-primary-container/20 text-primary border-primary/20";
      case "RECEIVED": return "bg-primary-container/20 text-primary border-primary/20";
      case "ACCEPTED": 
      case "COMPLETED": return "bg-[#eef0ff] text-[#003ea8] border-[#b4c5ff]";
      case "REJECTED":
      case "REJECTED_AFTER_INSPECTION": return "bg-error-container/20 text-error border-error/20";
      default: return "bg-surface-container-high text-on-surface border-outline-variant/30";
    }
  };

  if (loading) return <div className="p-8 text-center text-on-surface-variant">Loading return details...</div>;
  if (error) return <div className="p-8 text-error bg-error-container/20">{error}</div>;
  if (!ret) return <div className="p-8 text-on-surface-variant">Return not found</div>;

  return (
    <div className="flex flex-col gap-element-gap md:gap-gutter">
      {/* Back Button */}
      <div>
        <Link href="/admin/returns" className="inline-flex items-center gap-2 text-on-surface-variant hover:text-primary transition-colors font-label-caps text-[12px]">
          <span className="material-symbols-outlined text-[16px]">arrow_back</span>
          BACK TO RETURNS
        </Link>
      </div>

      {/* Return Header */}
      <div className="flex flex-col md:flex-row justify-between items-start md:items-center gap-4 bg-surface-container-lowest p-6 rounded-xl border border-outline-variant/20 shadow-[0_4px_20px_rgba(15,23,42,0.02)]">
        <div>
          <div className="flex flex-wrap items-center gap-3 mb-1">
            <h2 className="font-headline-lg text-headline-lg text-on-surface">
              {ret.requestType === "EXCHANGE" ? "Exchange" : "Return"} #{ret._id}
            </h2>
            <span className={`px-3 py-1 border rounded-full font-label-caps text-[10px] flex items-center gap-1 ${getStatusColor(ret.effectiveStatus || ret.status)}`}>
              {ret.effectiveStatus || ret.status}
            </span>
            {ret.requestType === "EXCHANGE" && (
              <span className="px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-800 border border-blue-200 text-[10px] font-bold uppercase">
                Direct Exchange
              </span>
            )}
          </div>
          <p className="font-body-sm text-body-sm text-on-surface-variant flex items-center gap-2">
            <span className="material-symbols-outlined text-[16px]">calendar_today</span>
            {new Date(ret.createdAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-3 w-full md:w-auto mt-4 md:mt-0">
          {ret.exchangeOrderId && (
            <Link href={`/admin/orders/${ret.exchangeOrderId}`} className="px-4 py-2 bg-emerald-600 text-white rounded-lg font-label-caps text-[12px] hover:bg-emerald-700 transition-colors flex items-center gap-2">
              <span className="material-symbols-outlined text-[18px]">swap_horiz</span>
              Replacement Order #{ret.exchangeOrderNumber}
            </Link>
          )}
          <Link href={`/admin/orders/${ret.orderId}`} className="px-4 py-2 bg-surface-container-low text-on-surface border border-outline-variant/30 rounded-lg font-label-caps text-[12px] hover:bg-surface-container-high transition-colors flex items-center gap-2">
            <span className="material-symbols-outlined text-[18px]">receipt_long</span>
            View Original Order
          </Link>
        </div>
      </div>

      {/* Main Grid */}
      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        {/* Left Column (Wider) */}
        <div className="xl:col-span-2 space-y-6">
          {/* Return Items */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 overflow-hidden">
            <div className="p-4 border-b border-outline-variant/20 bg-surface-bright flex justify-between items-center">
              <h3 className="font-headline-sm text-headline-sm text-on-surface flex items-center gap-2">
                <span className="material-symbols-outlined text-[18px]">inventory_2</span> Return Items
              </h3>
              <span className="font-label-caps text-label-caps text-on-surface-variant">{ret.items.length} {ret.items.length === 1 ? 'Item' : 'Items'}</span>
            </div>
            <div className="p-4 space-y-4">
              {ret.items.map((item: any, i: number) => (
                <div key={i} className="flex flex-col sm:flex-row items-start gap-4 pb-4 border-b border-outline-variant/20 last:border-0 last:pb-0">
                  <div className="w-20 h-24 bg-surface-container-low rounded border border-outline-variant/20 flex items-center justify-center shrink-0 overflow-hidden">
                    {item.productImage ? (
                      <img src={item.productImage} alt={item.productName || "Returned item"} className="w-full h-full object-cover" />
                    ) : (
                      <span className="material-symbols-outlined text-outline">image</span>
                    )}
                  </div>
                  <div className="flex-1 min-w-0 w-full">
                    <div className="flex justify-between items-start">
                      <div>
                        <h4 className="font-headline-sm text-[16px] text-on-surface pr-2">
                          {item.productName || `Variant ID: ${item.variantId}`}
                        </h4>
                        <div className="flex flex-wrap items-center gap-2 mt-2">
                          {item.selectedColor && (
                            <span className="px-2 py-0.5 bg-surface-container rounded text-[10px] font-mono text-on-surface-variant">
                              Color: {item.selectedColor}
                            </span>
                          )}
                          {item.selectedSize && (
                            <span className="px-2 py-0.5 bg-surface-container rounded text-[10px] font-mono text-on-surface-variant">
                              Size: {item.selectedSize}
                            </span>
                          )}
                          {item.sku && (
                            <span className="px-2 py-0.5 bg-surface-container rounded text-[10px] font-mono text-on-surface-variant">
                              SKU: {item.sku}
                            </span>
                          )}
                          <span className="px-2 py-0.5 bg-surface-container-high rounded text-[10px] font-label-caps text-on-surface">Qty: {item.quantity}</span>
                        </div>
                      </div>
                    </div>
                    <div className="mt-4 p-3 bg-error/5 border border-error/10 rounded-lg">
                      <p className="font-label-caps text-[10px] text-error mb-1">
                        {ret.requestType === "EXCHANGE" ? "EXCHANGE REASON" : "RETURN REASON"}
                      </p>
                      <p className="font-body-sm text-body-sm text-on-surface">{item.reason}</p>
                    </div>
                    {ret.requestType === "EXCHANGE" && (item.exchangeSize || item.exchangeColor || item.exchangeSku) && (
                      <div className="mt-3 p-3 bg-blue-50 border border-blue-200 rounded-lg">
                        <p className="font-label-caps text-[10px] text-blue-800 mb-1">REPLACEMENT VARIANT REQUESTED</p>
                        <p className="font-body-sm text-body-sm text-blue-950 font-semibold">
                          Size: {item.exchangeSize || "—"} {item.exchangeColor ? `· Color: ${item.exchangeColor}` : ""} {item.exchangeSku ? `· SKU: ${item.exchangeSku}` : ""}
                        </p>
                      </div>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Notes */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 overflow-hidden">
             <div className="p-4 border-b border-outline-variant/20 bg-surface-bright">
              <h3 className="font-headline-sm text-headline-sm text-on-surface flex items-center gap-2">
                <span className="material-symbols-outlined text-[18px]">notes</span> Notes & Context
              </h3>
            </div>
            <div className="p-6 space-y-6">
              <div>
                <strong className="block mb-2 font-label-caps text-[10px] text-on-surface-variant">CUSTOMER NOTE</strong>
                <p className="font-body-sm text-[14px] text-on-surface bg-surface-container-low p-4 rounded-lg border border-outline-variant/10">
                  {ret.customerNote || <span className="italic text-on-surface-variant">No notes provided by customer.</span>}
                </p>
              </div>
              {ret.adminNote && (
                <div>
                  <strong className="block mb-2 font-label-caps text-[10px] text-primary">ADMIN NOTE</strong>
                  <p className="font-body-sm text-[14px] text-on-surface bg-primary/5 p-4 rounded-lg border border-primary/10">
                    {ret.adminNote}
                  </p>
                </div>
              )}
            </div>
          </div>

          {/* Reverse Courier Dispatch & Management */}
          <ReverseShippingManager
            returnId={returnId}
            orderId={ret.orderId}
            returnStatus={ret.status}
            defaultPickupAddress={ret.pickupAddress}
            existingReverseShipment={reverseShipment}
            onRefresh={fetchReturn}
          />
        </div>

        {/* Right Column */}
        <div className="space-y-6">
          {/* Customer Card */}
          {ret.userId && (
            <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 p-5 hover:border-primary/50 transition-colors cursor-pointer group" onClick={() => router.push(`/admin/customers/${ret.userId._id}`)}>
              <div className="flex justify-between items-start mb-4">
                <h3 className="font-headline-sm text-[16px] text-on-surface">Customer</h3>
                <span className="material-symbols-outlined text-on-surface-variant group-hover:text-primary transition-colors text-[20px]">arrow_outward</span>
              </div>
              <div className="flex items-center gap-3 mb-4">
                <div className="w-10 h-10 rounded-full bg-surface-container-highest flex items-center justify-center text-on-surface font-headline-sm font-bold uppercase">
                  {ret.userId.name?.substring(0, 2) || "U"}
                </div>
                <div>
                  <p className="font-headline-sm text-[15px] text-on-surface">{ret.userId.name || "Unknown"}</p>
                </div>
              </div>
              <div className="space-y-2 font-body-sm text-[13px] text-on-surface-variant break-all">
                <p className="flex items-center gap-2"><span className="material-symbols-outlined text-[16px]">mail</span> {ret.userId.email}</p>
              </div>
            </div>
          )}

          {/* Refund & Credit Note Summary */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 p-5 space-y-3">
            <h3 className="font-headline-sm text-[16px] text-on-surface">Refund &amp; Credit Note</h3>
            <div className="space-y-2 text-xs font-mono">
              <div className="flex justify-between items-center">
                <span className="text-on-surface-variant">Refund Amount</span>
                <span className="font-bold text-on-surface tabular-nums">
                  {typeof (ret.refundAmount ?? ret.calculatedRefundAmount) === "number" && (ret.refundAmount ?? ret.calculatedRefundAmount) > 0
                    ? `₹${Number(ret.refundAmount ?? ret.calculatedRefundAmount).toLocaleString("en-IN")}`
                    : "Pending"}
                </span>
              </div>
              <div className="flex justify-between items-center">
                <span className="text-on-surface-variant">Refund Status</span>
                <span className="font-bold text-on-surface">{ret.refundStatus || "PENDING"}</span>
              </div>
              {ret.refundProvider && (
                <div className="flex justify-between items-center">
                  <span className="text-on-surface-variant">Provider</span>
                  <span className="font-bold text-on-surface">{ret.refundProvider}</span>
                </div>
              )}
              <div className="flex justify-between items-center">
                <span className="text-on-surface-variant">Credit Note</span>
                <span className="font-bold text-primary">{ret.creditNoteNumber || "—"}</span>
              </div>
            </div>
          </div>

          {/* Workflow Actions */}
          <div className="bg-surface-container-lowest rounded-xl border border-outline-variant/20 p-5">
            <h3 className="font-headline-sm text-[16px] text-on-surface mb-4">Workflow Actions</h3>
            
            <div className="space-y-3">
              {ret.status === 'REQUESTED' && (
                <>
                  <button onClick={() => handleAction('approve')} disabled={statusLoading} className="w-full py-2.5 bg-primary text-on-primary rounded-lg font-label-caps text-[12px] hover:opacity-90 transition-opacity disabled:opacity-50">
                    Approve Return
                  </button>
                  <button onClick={() => handleAction('reject')} disabled={statusLoading} className="w-full py-2.5 bg-error-container/20 text-error border border-error/20 rounded-lg font-label-caps text-[12px] hover:bg-error-container/30 transition-colors disabled:opacity-50">
                    Reject Return
                  </button>
                </>
              )}
              {ret.status === 'APPROVED' && (
                <button onClick={() => handleAction('receive')} disabled={statusLoading} className="w-full py-2.5 bg-primary text-on-primary rounded-lg font-label-caps text-[12px] hover:opacity-90 transition-opacity disabled:opacity-50">
                  Mark as Received
                </button>
              )}
              {ret.status === 'RECEIVED' && (
                <button onClick={() => handleAction('inspect')} disabled={statusLoading} className="w-full py-2.5 bg-secondary text-on-secondary rounded-lg font-label-caps text-[12px] hover:opacity-90 transition-opacity disabled:opacity-50">
                  Begin Inspection
                </button>
              )}
              {ret.status === 'INSPECTING' && (
                <>
                  {ret.requestType === 'EXCHANGE' ? (
                    <button onClick={async () => {
                      const confirmed = await appConfirm({
                        title: "Accept & Create Replacement",
                        description: "Accepting will restore returned stock, deduct replacement stock, and create a confirmed replacement order. Proceed?",
                        confirmLabel: "Accept & Replace",
                      });
                      if (confirmed) {
                        handleAction('accept');
                      }
                    }} disabled={statusLoading} className="w-full py-2.5 bg-primary text-on-primary rounded-lg font-label-caps text-[12px] hover:opacity-90 transition-opacity disabled:opacity-50 flex flex-col items-center leading-tight cursor-pointer">
                      <span>Accept &amp; Create Replacement</span>
                      <span className="text-[9px] opacity-80 normal-case font-body-sm font-normal mt-0.5">(Swaps stock &amp; creates replacement order)</span>
                    </button>
                  ) : (
                    <button onClick={async () => {
                      const confirmed = await appConfirm({
                        title: "Accept & Trigger Auto-Refund",
                        description: "Accepting will AUTOMATICALLY trigger a Razorpay refund and restore inventory. Proceed?",
                        confirmLabel: "Accept & Refund",
                        variant: "danger",
                      });
                      if (confirmed) {
                        handleAction('accept');
                      }
                    }} disabled={statusLoading} className="w-full py-2.5 bg-primary text-on-primary rounded-lg font-label-caps text-[12px] hover:opacity-90 transition-opacity disabled:opacity-50 flex flex-col items-center leading-tight cursor-pointer">
                      <span>Accept &amp; Auto-Refund</span>
                      <span className="text-[9px] opacity-80 normal-case font-body-sm font-normal mt-0.5">(Refunds via Razorpay &amp; restores inventory)</span>
                    </button>
                  )}
                  <button onClick={() => handleAction('reject-after-inspection')} disabled={statusLoading} className="w-full py-2.5 bg-error-container/20 text-error border border-error/20 rounded-lg font-label-caps text-[12px] hover:bg-error-container/30 transition-colors disabled:opacity-50 cursor-pointer">
                    Reject (Failed Inspection)
                  </button>
                </>
              )}
              {['ACCEPTED', 'COMPLETED', 'REJECTED', 'REJECTED_AFTER_INSPECTION', 'CANCELLED'].includes(ret.status) && (
                <div className="p-4 bg-surface-container-low rounded-lg text-center space-y-3">
                  <div>
                    <span className="material-symbols-outlined text-[24px] text-on-surface-variant mb-2">lock</span>
                    <p className="font-body-sm text-[13px] text-on-surface-variant">This return workflow is locked. No further actions can be taken.</p>
                  </div>
                  {canManageReturns && ['REJECTED', 'REJECTED_AFTER_INSPECTION', 'CANCELLED'].includes(ret.status) && (
                    <button
                      type="button"
                      onClick={() => handleAction('reopen')}
                      disabled={statusLoading}
                      className="w-full py-2.5 px-3 bg-amber-500/15 text-amber-900 dark:text-amber-200 border border-amber-500/40 rounded-lg font-label-caps text-[11px] font-bold hover:bg-amber-500/25 active:scale-[0.97] transition-[background-color,transform] duration-150 ease-out disabled:opacity-50 cursor-pointer flex items-center justify-center gap-1.5"
                    >
                      <span className="material-symbols-outlined text-[16px]">lock_open</span>
                      <span>Reopen Workflow</span>
                    </button>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      
      <div className="h-8"></div>
    </div>
  );
}
