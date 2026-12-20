"use client";

import { useEffect, useState, useCallback, useRef } from "react";
import { api } from "@/lib/api";
import { markAdminSectionSeen } from "@/lib/adminUnread";
import { useRouter } from "next/navigation";
import { AdminStatusBadge } from "@/components/admin/AdminStatusBadge";

const STATUS_OPTIONS = ["", "REQUESTED", "INSPECTING", "APPROVED", "RECEIVED", "ACCEPTED", "REJECTED", "COMPLETED"];

function formatReturnDate(rawDate?: string): string {
  if (!rawDate) return "—";
  const d = new Date(rawDate);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function isReturnRowUnread(
  ret: { status?: string; createdAt?: string; requestedAt?: string },
  unreadCutoff: string | null | undefined
): boolean {
  if (unreadCutoff === undefined) return false;
  if (unreadCutoff === null) return ret.status === "REQUESTED";
  const retTime = new Date(ret.createdAt || ret.requestedAt || "").getTime();
  return !Number.isNaN(retTime) && retTime > new Date(unreadCutoff).getTime();
}

export default function AdminReturnsPage() {
  const router = useRouter();
  const [returns, setReturns] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [statusOpen, setStatusOpen] = useState(false);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);
  const [serverCounts, setServerCounts] = useState<{ total: number; pending: number; approved: number; completed: number; rejected: number; refundedAmount?: number } | null>(null);
  const [unreadCutoff, setUnreadCutoff] = useState<string | null | undefined>(undefined);
  const markedSeenRef = useRef(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const rawStatus = new URLSearchParams(window.location.search).get("status");
    const normalized = rawStatus ? rawStatus.trim().toUpperCase() : "";
    if (normalized && STATUS_OPTIONS.includes(normalized)) {
      setStatusFilter(normalized);
    }
  }, []);

  const fetchReturns = useCallback(async () => {
    setLoading(true);
    try {
      const params = new URLSearchParams({ page: String(page), limit: "20" });
      if (statusFilter) params.set("status", statusFilter);
      if (search.trim()) params.set("search", search.trim());
      const res = await api.get(`/admin/returns?${params.toString()}`);
      setReturns(res.data.data || []);
      setTotalPages(Math.max(1, res.data?.pagination?.pages || 1));
      if (res.data?.counts) setServerCounts(res.data.counts);
      setError("");
    } catch (err: any) {
      setError("Failed to load returns");
    } finally {
      setLoading(false);
    }
  }, [page, statusFilter, search]);

  useEffect(() => {
    fetchReturns();
    if (!markedSeenRef.current) {
      markedSeenRef.current = true;
      markAdminSectionSeen("returns").then((res) => {
        if (res) {
          setUnreadCutoff(res.previousSeenAt);
        }
      });
    }
  }, [fetchReturns]);


  const filteredReturns = returns.filter((r) => {
    const matchesSearch =
      !search ||
      r._id?.toLowerCase().includes(search.toLowerCase()) ||
      (r.orderNumber || "").toLowerCase().includes(search.toLowerCase()) ||
      String(r.orderId || "").toLowerCase().includes(search.toLowerCase()) ||
      (r.userId?.name || "").toLowerCase().includes(search.toLowerCase()) ||
      (r.userId?.email || "").toLowerCase().includes(search.toLowerCase());

    const matchesStatus = !statusFilter || r.status === statusFilter;
    return matchesSearch && matchesStatus;
  });

  // KPI counts (server-provided across all pages)
  const kpis = serverCounts || {
    total: returns.length,
    pending: returns.filter((r) => ["REQUESTED", "INSPECTING"].includes(r.status)).length,
    approved: returns.filter((r) => ["APPROVED", "RECEIVED", "ACCEPTED"].includes(r.status) && r.refundStatus !== "PROCESSED").length,
    completed: returns.filter((r) => r.status === "COMPLETED" || r.refundStatus === "PROCESSED").length,
    rejected: returns.filter((r) => ["REJECTED", "REJECTED_AFTER_INSPECTION"].includes(r.status)).length,
    refundedAmount: returns
      .filter((r) => r.refundStatus === "PROCESSED")
      .reduce((sum, r) => sum + Number(r.refundAmount ?? r.calculatedRefundAmount ?? r.creditNoteTotalRefundAmount ?? 0), 0),
  };

  return (
    <div className="flex flex-col gap-element-gap md:gap-gutter">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-2">
        <div>
          <h1 className="font-headline-lg text-headline-lg text-on-background mb-1">
            Returns Management
          </h1>
          <p className="font-body-md text-body-md text-on-surface-variant max-w-2xl">
            Manage customer returns, inspect items, and issue refunds.
          </p>
        </div>
        <button
          onClick={fetchReturns}
          className="flex items-center gap-2 px-4 py-2 border border-outline-variant text-on-surface font-label-caps text-label-caps rounded-lg hover:bg-surface-container-high transition-colors self-start md:self-auto"
        >
          <span className="material-symbols-outlined text-[18px]">refresh</span>
          Refresh
        </button>
      </div>

      {error && (
        <div className="text-error bg-error-container/20 p-4 rounded-md font-body-sm flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px]">error_outline</span>
          {error}
        </div>
      )}

      {/* KPI Cards */}
      <section className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 sm:gap-4">
        {[
          { label: "Total Returns", value: kpis.total, color: "text-on-surface" },
          { label: "Pending Review", value: kpis.pending, color: "text-secondary", accent: "border-l-4 border-l-secondary" },
          { label: "Approved", value: kpis.approved, color: "text-primary", accent: "border-l-4 border-l-primary" },
          { label: "Completed", value: kpis.completed, color: "text-[#003ea8]", accent: "" },
          { label: "Refunded", value: `₹${Math.round(kpis.refundedAmount ?? 0).toLocaleString("en-IN")}`, color: "text-emerald-700", accent: "border-l-4 border-l-emerald-600" },
          { label: "Rejected", value: kpis.rejected, color: "text-error", accent: "border-l-4 border-l-error" },
        ].map((kpi) => (
          <div
            key={kpi.label}
            className={`bg-surface border border-outline-variant rounded-lg p-4 flex flex-col justify-between h-24 hover:scale-[1.02] transition-transform ${kpi.accent}`}
          >
            <span className="font-label-caps text-label-caps text-on-surface-variant">{kpi.label}</span>
            <span className={`font-headline-sm text-headline-sm tabular-nums ${kpi.color}`}>
              {loading ? "—" : kpi.value}
            </span>
          </div>
        ))}
      </section>

      {/* Filter Toolbar */}
      <div className="flex flex-col md:flex-row gap-3 items-start md:items-center justify-between bg-surface-container-lowest p-4 rounded-t-xl border border-outline-variant/20 border-b-0">
        <div className="w-full md:w-auto flex-1 max-w-md relative">
          <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-outline text-[18px]">
            search
          </span>
          <input
            type="text"
            placeholder="Search return ID, order, or customer..."
            className="w-full pl-10 pr-4 py-2.5 bg-surface-container-low border border-outline-variant/30 rounded-lg focus:outline-none focus:border-primary focus:ring-1 focus:ring-primary font-body-sm text-body-sm text-on-surface transition-all placeholder:text-outline"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
          />
        </div>

        <div className="w-full md:w-auto flex flex-wrap gap-2 items-center">
          {/* Status Filter */}
          <div className="relative">
            <button
              onClick={() => setStatusOpen(!statusOpen)}
              className="flex items-center gap-2 px-3 py-2 bg-surface-container-low border border-outline-variant/30 rounded-lg font-label-caps text-label-caps text-on-surface-variant hover:bg-surface-container-highest transition-colors whitespace-nowrap"
            >
              Status: {statusFilter || "All"}
              <span className="material-symbols-outlined text-[18px]">keyboard_arrow_down</span>
            </button>
            {statusOpen && (
              <div className="absolute top-full left-0 mt-1 bg-surface-container-lowest border border-outline-variant/30 rounded-lg shadow-[0_12px_40px_rgba(15,23,42,0.08)] z-20 py-1 min-w-[160px]">
                {STATUS_OPTIONS.map((s) => (
                  <button
                    key={s}
                    className={`w-full text-left px-4 py-2 font-label-caps text-label-caps hover:bg-surface-container-high transition-colors ${
                      statusFilter === s ? "text-primary bg-primary-container/10" : "text-on-surface"
                    }`}
                    onClick={() => {
                      setStatusFilter(s);
                      setPage(1);
                      setStatusOpen(false);
                    }}
                  >
                    {s || "All"}
                  </button>
                ))}
              </div>
            )}
          </div>

          {(search || statusFilter) && (
            <button
              onClick={() => {
                setSearch("");
                setStatusFilter("");
              }}
              className="p-2 border border-outline-variant/30 rounded-lg text-on-surface-variant hover:bg-surface-container-high transition-colors"
              title="Clear filters"
            >
              <span className="material-symbols-outlined text-[18px]">filter_list_off</span>
            </button>
          )}
        </div>
      </div>

      {/* Data Table */}
      {/* Data Table Container */}
      <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-b-xl overflow-hidden">
        {/* Mobile Returns Card View (shown on screens < 768px) */}
        <div className="block md:hidden divide-y divide-outline-variant/20 p-3 space-y-3">
          {loading ? (
            <div className="py-12 text-center text-xs font-mono text-neutral-400">Loading returns...</div>
          ) : filteredReturns.length === 0 ? (
            <div className="py-12 text-center text-xs text-neutral-500 font-mono">No returns found</div>
          ) : (
            filteredReturns.map((ret) => {
              const isUnreadRow = isReturnRowUnread(ret, unreadCutoff);
              return (
              <div
                key={ret._id}
                onClick={() => router.push(`/admin/returns/${ret._id}`)}
                className={`bg-surface border rounded-xl p-3.5 space-y-2.5 shadow-xs cursor-pointer hover:border-primary transition-colors ${
                  isUnreadRow ? "border-amber-300 bg-amber-50/20" : "border-outline-variant/30"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 min-w-0">
                    {isUnreadRow && (
                      <span className="px-1.5 py-0.5 rounded bg-amber-500 text-neutral-950 text-[9px] font-bold uppercase tracking-wide shrink-0">
                        New
                      </span>
                    )}
                    <span className="font-mono text-xs font-bold text-primary truncate">
                      {ret.requestType === "EXCHANGE" ? "Exchange" : "Return"} #{ret._id?.slice(-8).toUpperCase()}
                    </span>
                  </div>
                  <AdminStatusBadge status={ret.status} />
                </div>

                <div className="flex items-start justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <p className="font-semibold text-on-surface truncate">{ret.userId?.name || "Customer"}</p>
                    <p className="text-[11px] text-on-surface-variant font-mono truncate">{ret.userId?.email || "—"}</p>
                  </div>
                  <div className="text-right shrink-0">
                    <span className="text-[10px] text-neutral-400 block font-mono uppercase">Order Ref</span>
                    <span className="font-mono text-xs font-bold text-primary">#{ret.orderNumber || ret.orderId?.slice(-8).toUpperCase()}</span>
                  </div>
                </div>

                {ret.reason && (
                  <div className="p-2 bg-surface-container-low rounded-lg text-xs font-mono text-neutral-600 border border-outline-variant/20">
                    <span className="text-neutral-400 text-[10px] uppercase font-bold block">Reason:</span>
                    <p className="line-clamp-2 mt-0.5">{ret.reason}</p>
                  </div>
                )}

                <div className="flex items-center justify-between pt-1 border-t border-outline-variant/15 text-[11px] font-mono text-neutral-500">
                  <span>{formatReturnDate(ret.createdAt || ret.requestedAt)}</span>
                  <span>
                    ₹{Number(ret.calculatedRefundAmount ?? ret.creditNoteTotalRefundAmount ?? 0).toLocaleString("en-IN")} ·{" "}
                    {ret.refundStatus || "PENDING"}
                    {ret.creditNoteNumber ? ` · CN ${ret.creditNoteNumber}` : ""}
                  </span>
                  <span className="text-primary font-bold inline-flex items-center gap-1">
                    <span>Review</span>
                    <span className="material-symbols-outlined text-[14px]">arrow_forward</span>
                  </span>
                </div>
              </div>
              );
            })
          )}
        </div>

        {/* Desktop Data Table (hidden on mobile, shown on md+) */}
        <div className="hidden md:block overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-surface-container-lowest border-b border-outline-variant/20">
                <th className="py-3 px-4 font-label-caps text-label-caps text-outline font-medium tracking-wider whitespace-nowrap">
                  Return ID
                </th>
                <th className="py-3 px-4 font-label-caps text-label-caps text-outline font-medium tracking-wider whitespace-nowrap">
                  Order
                </th>
                <th className="py-3 px-4 font-label-caps text-label-caps text-outline font-medium tracking-wider whitespace-nowrap">
                  Customer
                </th>
                <th className="py-3 px-4 font-label-caps text-label-caps text-outline font-medium tracking-wider whitespace-nowrap">
                  Reason
                </th>
                <th className="py-3 px-4 font-label-caps text-label-caps text-outline font-medium tracking-wider whitespace-nowrap text-center">
                  Status
                </th>
                <th className="py-3 px-4 font-label-caps text-label-caps text-outline font-medium tracking-wider whitespace-nowrap">
                  Refund &amp; Credit Note
                </th>
                <th className="py-3 px-4 font-label-caps text-label-caps text-outline font-medium tracking-wider whitespace-nowrap">
                  Date
                </th>
                <th className="py-3 px-4 font-label-caps text-label-caps text-outline font-medium tracking-wider w-16"></th>
              </tr>
            </thead>
            <tbody className="font-body-sm text-body-sm text-on-surface">
              {loading ? (
                <>
                  {[1, 2, 3, 4, 5].map((i) => (
                    <tr key={i} className="border-b border-outline-variant/10">
                      {[1, 2, 3, 4, 5, 6, 7].map((j) => (
                        <td key={j} className="py-3 px-4">
                          <div className="h-4 bg-surface-container-low rounded animate-pulse" />
                        </td>
                      ))}
                    </tr>
                  ))}
                </>
              ) : filteredReturns.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-16 px-4">
                    <div className="flex flex-col items-center gap-3 text-center">
                      <span className="material-symbols-outlined text-outline text-[48px]">
                        assignment_return
                      </span>
                      <p className="font-body-md text-body-md text-on-surface-variant">
                        {search || statusFilter ? "No returns match your filters" : "No returns yet"}
                      </p>
                      {(search || statusFilter) && (
                        <button
                          onClick={() => {
                            setSearch("");
                            setStatusFilter("");
                          }}
                          className="font-label-caps text-label-caps text-primary hover:underline"
                        >
                          Clear filters
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              ) : (
                filteredReturns.map((ret) => {
                  const isUnreadRow = isReturnRowUnread(ret, unreadCutoff);
                  return (
                  <tr
                    key={ret._id}
                    className={`border-b border-outline-variant/10 hover:bg-surface-container-lowest/50 cursor-pointer group transition-colors ${
                      isUnreadRow ? "bg-amber-50/25" : ""
                    }`}
                    onClick={() => router.push(`/admin/returns/${ret._id}`)}
                  >
                    <td className="py-3 px-4 font-label-caps text-[11px] text-on-surface-variant tracking-wider">
                      <div className="flex items-center gap-1.5">
                        {isUnreadRow && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-500 text-neutral-950 text-[9px] font-bold uppercase">
                            New
                          </span>
                        )}
                        <span>{ret._id?.slice(-8).toUpperCase()}</span>
                        {ret.requestType === "EXCHANGE" && (
                          <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200 text-[9px] font-bold">
                            EXCHANGE
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <button
                        className="font-label-caps text-label-caps text-primary hover:underline text-[11px]"
                        onClick={(e) => {
                          e.stopPropagation();
                          router.push(`/admin/orders/${ret.orderId}`);
                        }}
                      >
                        {ret.orderNumber || ret.orderId?.slice(-8).toUpperCase()}
                      </button>
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-medium">{ret.userId?.name || "Unknown"}</div>
                      <div className="text-xs text-on-surface-variant">{ret.userId?.email}</div>
                    </td>
                    <td className="py-3 px-4 text-on-surface-variant max-w-[180px] truncate">
                      {ret.reason || "—"}
                    </td>
                    <td className="py-3 px-4 text-center">
                      <AdminStatusBadge status={ret.effectiveStatus || ret.status} />
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-xs font-mono">
                      {(() => {
                        const amt = ret.refundAmount ?? ret.calculatedRefundAmount ?? ret.creditNoteTotalRefundAmount;
                        const hasAmt = typeof amt === "number" && amt > 0;
                        const statusLabel = ret.refundStatus || "PENDING";
                        return (
                          <>
                            <div className="font-semibold text-on-surface tabular-nums">
                              {hasAmt ? (
                                <>
                                  ₹{Number(amt).toLocaleString("en-IN")} ·{" "}
                                  <span className="text-[11px] text-on-surface-variant">{statusLabel}</span>
                                </>
                              ) : (
                                <span className="text-[11px] text-on-surface-variant">{statusLabel}</span>
                              )}
                            </div>
                            <div className="text-[11px] text-primary">
                              {ret.creditNoteNumber ? `CN: ${ret.creditNoteNumber}` : "CN: —"}
                            </div>
                          </>
                        );
                      })()}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap text-on-surface-variant">
                      {formatReturnDate(ret.createdAt || ret.requestedAt)}
                    </td>
                    <td className="py-3 px-4">
                      <button className="p-1.5 text-outline hover:text-on-surface hover:bg-surface-container-high rounded transition-colors opacity-0 group-hover:opacity-100 focus:opacity-100">
                        <span className="material-symbols-outlined text-[20px]">chevron_right</span>
                      </button>
                    </td>
                  </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-between px-4 py-3 bg-surface-container-lowest border border-outline-variant/20 rounded-xl mt-2">
          <span className="text-xs text-on-surface-variant">
            Page {page} of {totalPages}
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="px-3 py-1.5 text-xs font-semibold border border-outline-variant rounded-lg disabled:opacity-40 cursor-pointer"
            >
              Previous
            </button>
            <button
              type="button"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="px-3 py-1.5 text-xs font-semibold border border-outline-variant rounded-lg disabled:opacity-40 cursor-pointer"
            >
              Next
            </button>
          </div>
        </div>
      )}

      <div className="h-8" />
    </div>
  );
}
