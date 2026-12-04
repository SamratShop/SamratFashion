"use client";

import { useEffect, useState, useCallback } from "react";
import { api } from "@/lib/api";
import { CreditCard, ChevronLeft, ChevronRight, Search } from "lucide-react";
import { AdminStatusBadge } from "@/components/admin/AdminStatusBadge";

interface PaymentAttemptItem {
  _id: string;
  orderId?: { _id: string; orderNumber: string; total: number; status: string };
  razorpayOrderId: string;
  razorpayPaymentId?: string;
  amount: number;
  currency: string;
  status: "PENDING" | "AUTHORIZED" | "PROCESSING" | "CAPTURED" | "FAILED";
  failureCode?: string;
  failureReason?: string;
  createdAt: string;
}

export default function AdminPaymentAttemptsPage() {
  const [attempts, setAttempts] = useState<PaymentAttemptItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [paymentIdFilter, setPaymentIdFilter] = useState("");
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [total, setTotal] = useState(0);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const razorpayOrderId = params.get("razorpayOrderId");
    const paymentId = params.get("paymentId");
    if (razorpayOrderId) setSearch(razorpayOrderId);
    if (paymentId) setPaymentIdFilter(paymentId);
  }, []);

  useEffect(() => {
    const handler = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 400);
    return () => clearTimeout(handler);
  }, [search]);

  const fetchAttempts = useCallback(async () => {
    setLoading(true);
    try {
      const params: Record<string, string | number> = { page, limit: 20 };
      if (statusFilter) params.status = statusFilter;
      if (debouncedSearch) params.razorpayOrderId = debouncedSearch;
      if (paymentIdFilter) params.paymentId = paymentIdFilter;

      const res = await api.get("/admin/payment-attempts", { params });
      if (res.data?.success) {
        setAttempts(res.data.data.items || []);
        setTotalPages(res.data.data.pagination?.totalPages || 1);
        setTotal(res.data.data.pagination?.total || 0);
      }
      setError("");
    } catch {
      setError("Failed to fetch payment attempt diagnostics");
    } finally {
      setLoading(false);
    }
  }, [statusFilter, debouncedSearch, paymentIdFilter, page]);

  useEffect(() => {
    fetchAttempts();
  }, [fetchAttempts]);


  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-b border-outline-variant/20 pb-5">
        <div>
          <h1 className="font-headline-lg text-2xl sm:text-3xl font-bold text-on-surface uppercase tracking-tight">
            Payment Attempt Diagnostics
          </h1>
          <p className="font-body-sm text-xs text-on-surface-variant mt-1">
            Audit gateway payment attempts, drop-off reasons, bank errors, and Razorpay transaction IDs.
          </p>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-50 text-red-600 border border-red-200 rounded-lg text-xs font-mono">
          {error}
        </div>
      )}

      {/* Filter Toolbar */}
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-3.5 sm:p-4 shadow-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 sm:gap-3 w-full sm:w-auto">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs uppercase text-on-surface-variant font-bold">Status:</span>
            <select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-1.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface font-mono uppercase"
            >
              <option value="">All Attempts</option>
              <option value="CAPTURED">Captured</option>
              <option value="PROCESSING">Processing</option>
              <option value="FAILED">Failed</option>
              <option value="PENDING">Pending</option>
              <option value="AUTHORIZED">Authorized</option>
            </select>
          </div>

          <div className="relative">
            <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search Razorpay Order ID..."
              className="pl-9 pr-3 py-1.5 text-xs bg-surface-container-low border border-outline-variant/50 rounded-lg focus:outline-none focus:border-primary text-on-surface font-mono placeholder:text-neutral-400"
            />
          </div>
        </div>

        <div className="text-xs font-mono text-on-surface-variant">
          Total Attempts Tracked: <strong>{total}</strong>
          {paymentIdFilter && (
            <span className="block mt-1 text-[10px]">
              Payment ID filter active ·{" "}
              <button type="button" onClick={() => setPaymentIdFilter("")} className="underline underline-offset-2">
                Clear
              </button>
            </span>
          )}
        </div>
      </div>

      {/* Attempts Container */}
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl overflow-hidden shadow-xs">
        {/* Mobile Attempts Card View (shown on screens < 768px) */}
        <div className="block md:hidden divide-y divide-outline-variant/20 p-3 space-y-3">
          {loading ? (
            <div className="py-12 text-center text-xs font-mono text-neutral-400">Loading payment diagnostics...</div>
          ) : attempts.length === 0 ? (
            <div className="py-12 text-center text-xs font-mono text-neutral-500 uppercase font-bold">No payment attempts logged</div>
          ) : (
            attempts.map((att) => {
              return (
                <div key={att._id} className="bg-surface border border-outline-variant/30 rounded-xl p-3.5 space-y-2.5 shadow-xs">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold text-primary truncate max-w-[180px]">{att.razorpayOrderId}</span>
                    <AdminStatusBadge status={att.status} />
                  </div>

                  <div className="text-[11px] font-mono">
                    <span className="text-[10px] text-neutral-400 block uppercase">Razorpay Payment ID</span>
                    <span className="text-on-surface break-all">{att.razorpayPaymentId || "—"}</span>
                  </div>

                  <div className="flex items-start justify-between gap-2 text-xs font-mono">
                    <div>
                      <span className="text-[10px] text-neutral-400 block uppercase">Order Reference</span>
                      <strong className="text-on-surface">{att.orderId?.orderNumber || "—"}</strong>
                      {att.orderId?.status && (
                        <span className="ml-1.5 text-[10px] px-1.5 py-0.5 rounded bg-surface-container text-on-surface-variant">
                          {att.orderId.status}
                        </span>
                      )}
                    </div>
                    <div className="text-right">
                      <span className="text-[10px] text-neutral-400 block uppercase">Amount</span>
                      <strong className="text-on-surface text-sm">
                        ₹{Number(att.amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
                      </strong>
                    </div>
                  </div>

                  {att.failureCode && (
                    <div className="p-2 bg-red-50 text-red-700 text-[11px] font-mono rounded border border-red-200">
                      <span className="font-bold">{att.failureCode}: </span>
                      <span>{att.failureReason || "Transaction incomplete"}</span>
                    </div>
                  )}

                  <div className="pt-1 text-[11px] font-mono text-neutral-500 border-t border-outline-variant/15 flex items-center justify-between">
                    <span>Date</span>
                    <span>{new Date(att.createdAt).toLocaleString("en-IN", { dateStyle: "short", timeStyle: "short" })}</span>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Desktop Table (hidden on mobile, shown on md+) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-surface-container-low border-b border-outline-variant/30 font-mono uppercase text-on-surface-variant text-[11px]">
                <th className="py-3 px-4">Date</th>
                <th className="py-3 px-4">Order #</th>
                <th className="py-3 px-4">Razorpay Order ID</th>
                <th className="py-3 px-4">Razorpay Payment ID</th>
                <th className="py-3 px-4">Amount</th>
                <th className="py-3 px-4">Status</th>
                <th className="py-3 px-4">Failure Code / Reason</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-outline-variant/20 font-body-sm">
              {loading ? (
                <tr>
                  <td colSpan={7} className="text-center py-12 text-neutral-400 font-mono">
                    Loading payment diagnostics...
                  </td>
                </tr>
              ) : attempts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="text-center py-12 space-y-2">
                    <CreditCard className="w-8 h-8 text-neutral-400 mx-auto" />
                    <p className="font-mono text-xs text-on-surface-variant uppercase font-bold">
                      No payment attempts logged
                    </p>
                  </td>
                </tr>
              ) : (
                attempts.map((att) => (
                  <tr key={att._id} className="hover:bg-surface-container/50 transition-colors">
                    <td className="py-3.5 px-4 font-mono text-neutral-500 whitespace-nowrap">
                      {new Date(att.createdAt).toLocaleString("en-IN", {
                        dateStyle: "short",
                        timeStyle: "short"
                      })}
                    </td>
                    <td className="py-3.5 px-4 font-mono font-bold text-primary whitespace-nowrap">
                      <div>{att.orderId?.orderNumber || "—"}</div>
                      {att.orderId?.status && (
                        <span className="text-[10px] font-normal text-neutral-500">
                          Order: {att.orderId.status}
                        </span>
                      )}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-on-surface font-semibold whitespace-nowrap">
                      {att.razorpayOrderId}
                    </td>
                    <td className="py-3.5 px-4 font-mono text-on-surface whitespace-nowrap">
                      {att.razorpayPaymentId || "—"}
                    </td>
                    <td className="py-3.5 px-4 font-mono font-bold text-on-surface whitespace-nowrap">
                      ₹{Number(att.amount || 0).toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}
                    </td>
                    <td className="py-3.5 px-4 whitespace-nowrap">
                      <AdminStatusBadge status={att.status} />
                    </td>
                    <td className="py-3.5 px-4 font-mono text-[11px] text-neutral-500">
                      {att.failureCode ? (
                        <div>
                          <span className="text-red-500 font-bold">{att.failureCode}: </span>
                          <span>{att.failureReason || "Transaction incomplete"}</span>
                        </div>
                      ) : (
                        att.status === "CAPTURED" ? <span className="text-emerald-600 font-bold">Success (Payment Captured)</span> : "—"
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {totalPages > 1 && (
          <div className="flex items-center justify-between px-4 py-3 border-t border-outline-variant/20 bg-surface-container-lowest font-mono text-xs">
            <span className="text-neutral-500">Page {page} of {totalPages}</span>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="p-1.5 rounded border border-outline-variant/40 disabled:opacity-30 hover:bg-surface-container cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => p + 1)}
                className="p-1.5 rounded border border-outline-variant/40 disabled:opacity-30 hover:bg-surface-container cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
