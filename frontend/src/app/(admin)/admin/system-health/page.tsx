"use client";

import { useEffect, useState, useCallback } from "react";
import Link from "next/link";
import { api } from "@/lib/api";
import { getPaymentHealthWidgetState } from "@/lib/adminDashboardUtils";
import { Activity, Database, CreditCard, Truck, Mail, Image as ImageIcon, RefreshCw, CheckCircle2, AlertTriangle, XCircle } from "lucide-react";

interface ServiceConfigStatus {
  provider: string;
  status: "CONFIGURED" | "NOT_CONFIGURED";
  verificationType: string;
}

interface DiagnosticsData {
  status: "HEALTHY" | "DEGRADED" | "UNAVAILABLE";
  database: "CONNECTED" | "DISCONNECTED";
  databaseDetails?: {
    dataSizeMb: number | null;
    storageSizeMb: number | null;
    limitMb: number;
    objects: number | null;
    collections: number | null;
  };
  paymentProvider: ServiceConfigStatus & {
    capturedTotalRupees?: number;
    capturedCount?: number;
    latestSettlementRupees?: number | null;
    latestSettledAt?: string | null;
  };
  logisticsProvider: ServiceConfigStatus & {
    walletBalanceRupees?: number | null;
  };
  emailProvider: ServiceConfigStatus & {
    remainingCredits?: number | null;
    planType?: string | null;
    isSmtpOnly?: boolean;
  };
  mediaProvider?: ServiceConfigStatus & {
    plan?: string | null;
    storageUsedMb?: number | null;
    storageLimitMb?: number | null;
    creditsUsed?: number | null;
    creditsLimit?: number | null;
    resources?: number | null;
  };
  requestId: string;
}

interface ServiceHealthStatus {
  database: { connected: boolean };
  razorpay: { configured: boolean; lastWebhookAt: string | null };
  email: { configured: boolean; provider: string; lastEmailSentAt: string | null; recentFailures: boolean };
  recoveryScheduler: { running: boolean; lastRunCompletedAt: string | null; status: string };
}

interface PaymentHealthCounts {
  webhooks: { processed: number; failed: number; unresolved?: number };
  attempts: { captured: number; pending: number; failed: number };
}

export default function AdminSystemHealthPage() {
  const [data, setData] = useState<DiagnosticsData | null>(null);
  const [services, setServices] = useState<ServiceHealthStatus | null>(null);
  const [paymentHealth, setPaymentHealth] = useState<PaymentHealthCounts | null>(null);
  const [reconSummary, setReconSummary] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [lastChecked, setLastChecked] = useState<string>("");

  const formatServiceTime = (isoString?: string | null) => {
    if (!isoString) return "never";
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return "never";
    return d.toLocaleString("en-IN", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  };

  const fetchDiagnostics = useCallback(async () => {
    setLoading(true);
    try {
      const [diagRes, dashRes, reconRes] = await Promise.allSettled([
        api.get("/admin/diagnostics"),
        api.get("/admin/dashboard"),
        api.get("/admin/payment-reconciliation", { params: { limit: 1 } }),
      ]);

      if (diagRes.status === "fulfilled" && diagRes.value.data) {
        setData(diagRes.value.data);
        setLastChecked(new Date().toLocaleTimeString("en-IN"));
        setError("");
      } else {
        setError("Failed to fetch system diagnostics. Check server connectivity.");
      }

      if (dashRes.status === "fulfilled" && dashRes.value.data?.data) {
        setServices(dashRes.value.data.data.services || null);
        setPaymentHealth(dashRes.value.data.data.paymentHealth || null);
      }

      if (reconRes.status === "fulfilled" && reconRes.value.data?.success) {
        setReconSummary(reconRes.value.data.data?.summary || null);
      }
    } catch {
      setError("Failed to fetch system diagnostics. Check server connectivity.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchDiagnostics();
  }, [fetchDiagnostics]);

  const getServiceBadge = (st?: "CONFIGURED" | "NOT_CONFIGURED") => {
    if (loading && !data) {
      return {
        label: "CHECKING...",
        badgeClass: "bg-neutral-100 text-neutral-600 border-neutral-200 dark:bg-neutral-800 dark:text-neutral-300 dark:border-neutral-700",
        icon: RefreshCw,
        spin: true,
      };
    }
    if (st === "CONFIGURED") {
      return {
        label: "CONFIGURED",
        badgeClass: "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400",
        icon: CheckCircle2,
        spin: false,
      };
    }
    return {
      label: "NOT CONFIGURED",
      badgeClass: "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-400",
      icon: AlertTriangle,
      spin: false,
    };
  };

  if (loading && !data && !services) {
    return (
      <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading system health">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-4">
          <div className="space-y-2">
            <div className="h-8 w-72 bg-surface-container rounded" />
            <div className="h-4 w-96 max-w-full bg-surface-container-low rounded" />
          </div>
          <div className="h-10 w-44 bg-surface-container rounded-lg" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5 sm:gap-4">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 min-h-[11.5rem] flex flex-col justify-between">
              <div className="flex justify-between items-start">
                <div className="w-8 h-8 rounded-lg bg-surface-container" />
                <div className="w-24 h-5 rounded-full bg-surface-container" />
              </div>
              <div className="space-y-2">
                <div className="h-4 w-32 bg-surface-container rounded" />
                <div className="h-3 w-24 bg-surface-container-low rounded" />
              </div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-4">
        <div>
          <h1 className="font-headline-lg text-2xl sm:text-3xl font-bold text-on-surface uppercase tracking-tight">
            System Health &amp; Diagnostics
          </h1>
          <p className="font-body-sm text-xs text-on-surface-variant mt-1">
            Live operational status &amp; usage across MongoDB, Razorpay, NimbusPost, Brevo, and {data?.mediaProvider?.provider === "R2" ? "Cloudflare R2" : "Cloudinary"}.
          </p>
        </div>
        <div className="flex flex-wrap items-center justify-between sm:justify-end gap-3 w-full sm:w-auto">
          {lastChecked && (
            <span className="font-mono text-xs text-neutral-400">
              Checked: {lastChecked}
            </span>
          )}
          <button
            type="button"
            onClick={fetchDiagnostics}
            disabled={loading}
            className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 bg-neutral-900 text-white font-mono text-xs uppercase font-bold tracking-wider rounded-lg hover:bg-neutral-800 transition-colors disabled:opacity-50 cursor-pointer min-h-[40px]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Refresh Diagnostics</span>
          </button>
        </div>
      </div>

      {error && (
        <div className="p-4 bg-red-50 text-red-600 border border-red-200 rounded-lg text-xs font-mono">
          {error}
        </div>
      )}

      {/* Grid of Service Nodes (5 Providers) */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5 sm:gap-4">
        {/* Database */}
        {(() => {
          const usedMb = data?.databaseDetails?.storageSizeMb ?? data?.databaseDetails?.dataSizeMb;
          const limitMb = data?.databaseDetails?.limitMb ?? 512;
          const pct = usedMb != null ? Math.min(100, Math.round((usedMb / limitMb) * 100)) : null;
          if (loading && !data && !services) {
    return (
      <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading system health">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-4">
          <div className="space-y-2">
            <div className="h-8 w-72 bg-surface-container rounded" />
            <div className="h-4 w-96 max-w-full bg-surface-container-low rounded" />
          </div>
          <div className="h-10 w-44 bg-surface-container rounded-lg" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5 sm:gap-4">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 min-h-[11.5rem] flex flex-col justify-between">
              <div className="flex justify-between items-start">
                <div className="w-8 h-8 rounded-lg bg-surface-container" />
                <div className="w-24 h-5 rounded-full bg-surface-container" />
              </div>
              <div className="space-y-2">
                <div className="h-4 w-32 bg-surface-container rounded" />
                <div className="h-3 w-24 bg-surface-container-low rounded" />
              </div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
        </div>
      </div>
    );
  }

  return (
            <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-5 shadow-xs flex flex-col justify-between min-h-[11.5rem] gap-3">
              <div className="flex justify-between items-start gap-2">
                <div className="p-2 rounded-lg bg-surface-container-low border border-outline-variant/40">
                  <Database className="w-4 h-4 text-on-surface" />
                </div>
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold uppercase ${
                  loading && !data
                    ? "bg-neutral-100 text-neutral-600 border-neutral-200 dark:bg-neutral-800 dark:text-neutral-300 dark:border-neutral-700"
                    : data?.database === "CONNECTED"
                    ? "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400"
                    : "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/40 dark:text-red-400"
                }`}>
                  {loading && !data ? (
                    <RefreshCw className="w-3 h-3 animate-spin" />
                  ) : data?.database === "CONNECTED" ? (
                    <CheckCircle2 className="w-3 h-3" />
                  ) : (
                    <XCircle className="w-3 h-3" />
                  )}
                  <span>{loading && !data ? "CHECKING..." : data?.database || "UNAVAILABLE"}</span>
                </span>
              </div>
              <div className="space-y-1.5">
                <h2 className="font-headline-sm text-xs font-bold text-on-surface uppercase">Database (MongoDB)</h2>
                {usedMb != null ? (
                  <>
                    <div className="flex items-baseline justify-between font-mono text-xs tabular-nums">
                      <span className="font-bold text-on-surface">{usedMb.toFixed(1)} MB</span>
                      <span className="text-[10px] text-neutral-500">/ {limitMb} MB ({pct}%)</span>
                    </div>
                    <div className="w-full h-1.5 bg-neutral-200 dark:bg-neutral-800 rounded-full overflow-hidden">
                      <div
                        className={`h-full rounded-full ${pct && pct > 80 ? "bg-amber-500" : "bg-emerald-600"}`}
                        style={{ width: `${Math.max(2, pct || 0)}%` }}
                      />
                    </div>
                    <p className="text-[10px] font-mono text-neutral-500 tabular-nums">
                      {data?.databaseDetails?.objects?.toLocaleString("en-IN") ?? 0} docs · {data?.databaseDetails?.collections ?? 0} cols
                    </p>
                  </>
                ) : (
                  <p className="text-[11px] text-neutral-400 font-body-sm">
                    Active cluster connection &amp; document storage.
                  </p>
                )}
              </div>
            </div>
          );
        })()}

        {/* Payment Gateway */}
        {(() => {
          const badge = getServiceBadge(data?.paymentProvider?.status);
          const Icon = badge.icon;
          const settled = data?.paymentProvider?.latestSettlementRupees;
          const captured = data?.paymentProvider?.capturedTotalRupees;
          if (loading && !data && !services) {
    return (
      <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading system health">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-4">
          <div className="space-y-2">
            <div className="h-8 w-72 bg-surface-container rounded" />
            <div className="h-4 w-96 max-w-full bg-surface-container-low rounded" />
          </div>
          <div className="h-10 w-44 bg-surface-container rounded-lg" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5 sm:gap-4">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 min-h-[11.5rem] flex flex-col justify-between">
              <div className="flex justify-between items-start">
                <div className="w-8 h-8 rounded-lg bg-surface-container" />
                <div className="w-24 h-5 rounded-full bg-surface-container" />
              </div>
              <div className="space-y-2">
                <div className="h-4 w-32 bg-surface-container rounded" />
                <div className="h-3 w-24 bg-surface-container-low rounded" />
              </div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
        </div>
      </div>
    );
  }

  return (
            <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-5 shadow-xs flex flex-col justify-between min-h-[11.5rem] gap-3">
              <div className="flex justify-between items-start gap-2">
                <div className="p-2 rounded-lg bg-surface-container-low border border-outline-variant/40">
                  <CreditCard className="w-4 h-4 text-on-surface" />
                </div>
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold uppercase ${badge.badgeClass}`}>
                  <Icon className={`w-3 h-3 ${badge.spin ? "animate-spin" : ""}`} />
                  <span>{badge.label}</span>
                </span>
              </div>
              <div className="space-y-1">
                <h2 className="font-headline-sm text-xs font-bold text-on-surface uppercase">Razorpay Gateway</h2>
                <div className="font-mono text-xs tabular-nums">
                  {settled != null ? (
                    <p className="font-bold text-on-surface">
                      Last Settled: ₹{settled.toLocaleString("en-IN")}
                    </p>
                  ) : (
                    <p className="text-[11px] text-neutral-500">Settlement: Check Razorpay</p>
                  )}
                  <p className="text-[10px] text-neutral-500 mt-0.5">
                    Captured (excl. refunded): ₹{(captured ?? 0).toLocaleString("en-IN")} ({data?.paymentProvider?.capturedCount ?? 0} txns)
                  </p>
                </div>
              </div>
            </div>
          );
        })()}

        {/* Logistics Provider */}
        {(() => {
          const badge = getServiceBadge(data?.logisticsProvider?.status);
          const Icon = badge.icon;
          const wallet = data?.logisticsProvider?.walletBalanceRupees;
          if (loading && !data && !services) {
    return (
      <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading system health">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-4">
          <div className="space-y-2">
            <div className="h-8 w-72 bg-surface-container rounded" />
            <div className="h-4 w-96 max-w-full bg-surface-container-low rounded" />
          </div>
          <div className="h-10 w-44 bg-surface-container rounded-lg" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5 sm:gap-4">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 min-h-[11.5rem] flex flex-col justify-between">
              <div className="flex justify-between items-start">
                <div className="w-8 h-8 rounded-lg bg-surface-container" />
                <div className="w-24 h-5 rounded-full bg-surface-container" />
              </div>
              <div className="space-y-2">
                <div className="h-4 w-32 bg-surface-container rounded" />
                <div className="h-3 w-24 bg-surface-container-low rounded" />
              </div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
        </div>
      </div>
    );
  }

  return (
            <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-5 shadow-xs flex flex-col justify-between min-h-[11.5rem] gap-3">
              <div className="flex justify-between items-start gap-2">
                <div className="p-2 rounded-lg bg-surface-container-low border border-outline-variant/40">
                  <Truck className="w-4 h-4 text-on-surface" />
                </div>
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold uppercase ${badge.badgeClass}`}>
                  <Icon className={`w-3 h-3 ${badge.spin ? "animate-spin" : ""}`} />
                  <span>{badge.label}</span>
                </span>
              </div>
              <div className="space-y-1">
                <h2 className="font-headline-sm text-xs font-bold text-on-surface uppercase">
                  {data?.logisticsProvider?.provider || "LOGISTICS"} Logistics
                </h2>
                {wallet != null ? (
                  <p className="font-mono text-sm font-bold text-on-surface tabular-nums">
                    Wallet: ₹{wallet.toLocaleString("en-IN")}
                  </p>
                ) : (
                  <p className="text-[11px] text-neutral-500 font-mono">
                    Wallet balance via NimbusPost dashboard
                  </p>
                )}
              </div>
            </div>
          );
        })()}

        {/* Email Provider */}
        {(() => {
          const badge = getServiceBadge(data?.emailProvider?.status);
          const Icon = badge.icon;
          const credits = data?.emailProvider?.remainingCredits;
          if (loading && !data && !services) {
    return (
      <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading system health">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-4">
          <div className="space-y-2">
            <div className="h-8 w-72 bg-surface-container rounded" />
            <div className="h-4 w-96 max-w-full bg-surface-container-low rounded" />
          </div>
          <div className="h-10 w-44 bg-surface-container rounded-lg" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5 sm:gap-4">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 min-h-[11.5rem] flex flex-col justify-between">
              <div className="flex justify-between items-start">
                <div className="w-8 h-8 rounded-lg bg-surface-container" />
                <div className="w-24 h-5 rounded-full bg-surface-container" />
              </div>
              <div className="space-y-2">
                <div className="h-4 w-32 bg-surface-container rounded" />
                <div className="h-3 w-24 bg-surface-container-low rounded" />
              </div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
        </div>
      </div>
    );
  }

  return (
            <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-5 shadow-xs flex flex-col justify-between min-h-[11.5rem] gap-3">
              <div className="flex justify-between items-start gap-2">
                <div className="p-2 rounded-lg bg-surface-container-low border border-outline-variant/40">
                  <Mail className="w-4 h-4 text-on-surface" />
                </div>
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold uppercase ${badge.badgeClass}`}>
                  <Icon className={`w-3 h-3 ${badge.spin ? "animate-spin" : ""}`} />
                  <span>{badge.label}</span>
                </span>
              </div>
              <div className="space-y-1">
                <h2 className="font-headline-sm text-xs font-bold text-on-surface uppercase">
                  {data?.emailProvider?.provider || "EMAIL"} Provider
                </h2>
                {credits != null ? (
                  <div className="font-mono text-xs tabular-nums">
                    <p className="font-bold text-on-surface">
                      {credits.toLocaleString("en-IN")} credits left
                    </p>
                    {data?.emailProvider?.planType && (
                      <p className="text-[10px] text-neutral-500 mt-0.5">
                        Plan: {data.emailProvider.planType}
                      </p>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-neutral-500 font-mono">
                    {data?.emailProvider?.isSmtpOnly ? "SMTP mode (limit on Brevo)" : "Transactional delivery active"}
                  </p>
                )}
              </div>
            </div>
          );
        })()}

        {/* Media Provider (R2 or Cloudinary) */}
        {(() => {
          const badge = getServiceBadge(data?.mediaProvider?.status);
          const Icon = badge.icon;
          const isR2 = data?.mediaProvider?.provider === "R2";
          const storageUsed = data?.mediaProvider?.storageUsedMb;
          const creditsUsed = data?.mediaProvider?.creditsUsed;
          const creditsLimit = data?.mediaProvider?.creditsLimit;
          if (loading && !data && !services) {
    return (
      <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading system health">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-4">
          <div className="space-y-2">
            <div className="h-8 w-72 bg-surface-container rounded" />
            <div className="h-4 w-96 max-w-full bg-surface-container-low rounded" />
          </div>
          <div className="h-10 w-44 bg-surface-container rounded-lg" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5 sm:gap-4">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 min-h-[11.5rem] flex flex-col justify-between">
              <div className="flex justify-between items-start">
                <div className="w-8 h-8 rounded-lg bg-surface-container" />
                <div className="w-24 h-5 rounded-full bg-surface-container" />
              </div>
              <div className="space-y-2">
                <div className="h-4 w-32 bg-surface-container rounded" />
                <div className="h-3 w-24 bg-surface-container-low rounded" />
              </div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
        </div>
      </div>
    );
  }

  return (
            <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-4 sm:p-5 shadow-xs flex flex-col justify-between min-h-[11.5rem] gap-3">
              <div className="flex justify-between items-start gap-2">
                <div className="p-2 rounded-lg bg-surface-container-low border border-outline-variant/40">
                  <ImageIcon className="w-4 h-4 text-on-surface" />
                </div>
                <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border font-mono text-[10px] font-bold uppercase ${badge.badgeClass}`}>
                  <Icon className={`w-3 h-3 ${badge.spin ? "animate-spin" : ""}`} />
                  <span>{badge.label}</span>
                </span>
              </div>
              <div className="space-y-1">
                <h2 className="font-headline-sm text-xs font-bold text-on-surface uppercase">
                  {isR2 ? "R2 Media" : "Cloudinary Media"}
                </h2>
                {storageUsed != null ? (
                  <div className="font-mono text-xs tabular-nums">
                    <p className="font-bold text-on-surface">
                      {storageUsed.toFixed(1)} MB stored
                    </p>
                    <p className="text-[10px] text-neutral-500 mt-0.5">
                      {creditsUsed != null && creditsLimit != null
                        ? `Credits: ${creditsUsed.toFixed(1)} / ${creditsLimit}`
                        : `${data?.mediaProvider?.resources ?? 0} assets`}
                      {data?.mediaProvider?.plan ? ` · ${data.mediaProvider.plan}` : ""}
                    </p>
                  </div>
                ) : (
                  <p className="text-[11px] text-neutral-400 font-body-sm">
                    {isR2 ? "Cloudflare R2 object storage." : "CDN image hosting & optimization."}
                  </p>
                )}
              </div>
            </div>
          );
        })()}
      </div>

      {/* Relocated Operations & Health Bento: Payment Reconciliation Health & System Services */}
      {(() => {
        const unresolvedTotal = reconSummary?.unresolvedTotal ?? 0;
        const paymentHealthState = getPaymentHealthWidgetState(unresolvedTotal);
        const webhooksProcessed = reconSummary?.webhooks?.processed ?? paymentHealth?.webhooks?.processed ?? 0;
        const webhooksFailed = reconSummary?.webhooks?.failed ?? reconSummary?.failedRazorpayWebhooks ?? paymentHealth?.webhooks?.failed ?? 0;
        const attemptsCaptured = reconSummary?.attempts?.captured ?? paymentHealth?.attempts?.captured ?? 0;
        const attemptsPending = reconSummary?.attempts?.pending ?? paymentHealth?.attempts?.pending ?? 0;
        const attemptsFailed = reconSummary?.attempts?.failed ?? paymentHealth?.attempts?.failed ?? 0;

        if (loading && !data && !services) {
    return (
      <div className="space-y-6 animate-pulse" aria-busy="true" aria-label="Loading system health">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-outline-variant/20 pb-4">
          <div className="space-y-2">
            <div className="h-8 w-72 bg-surface-container rounded" />
            <div className="h-4 w-96 max-w-full bg-surface-container-low rounded" />
          </div>
          <div className="h-10 w-44 bg-surface-container rounded-lg" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-3.5 sm:gap-4">
          {[1, 2, 3, 4, 5].map((i) => (
            <div key={i} className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 min-h-[11.5rem] flex flex-col justify-between">
              <div className="flex justify-between items-start">
                <div className="w-8 h-8 rounded-lg bg-surface-container" />
                <div className="w-24 h-5 rounded-full bg-surface-container" />
              </div>
              <div className="space-y-2">
                <div className="h-4 w-32 bg-surface-container rounded" />
                <div className="h-3 w-24 bg-surface-container-low rounded" />
              </div>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
          <div className="bg-surface border border-outline-variant rounded-xl p-6 h-56" />
        </div>
      </div>
    );
  }

  return (
          <section className="grid grid-cols-1 lg:grid-cols-2 gap-4 sm:gap-6">
            {/* Payment Reconciliation Health */}
            <div className={`bg-surface border rounded-xl p-5 sm:p-6 flex flex-col justify-between gap-5 ${
              unresolvedTotal > 0 ? "border-amber-300/80 shadow-xs" : "border-outline-variant"
            }`}>
              <div className="flex justify-between items-start gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-primary text-[20px]">account_balance</span>
                    <h2 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface">
                      Payment Reconciliation Health
                    </h2>
                  </div>
                  <p className="font-body-sm text-xs text-on-surface-variant mt-1">
                    Gateway webhook delivery and payment attempt states
                  </p>
                </div>
                {paymentHealthState.isHealthy ? (
                  <span className="px-2.5 py-1 rounded-md text-[11px] font-mono font-bold uppercase bg-emerald-50 text-emerald-800 border border-emerald-300 inline-flex items-center gap-1 shrink-0">
                    <span className="material-symbols-outlined text-[14px] text-emerald-700">check</span> {paymentHealthState.statusText}
                  </span>
                ) : (
                  <span className={`px-2.5 py-1 rounded-md text-[11px] font-mono font-bold uppercase ${paymentHealthState.badgeClass} shrink-0`}>
                    {paymentHealthState.statusText}
                  </span>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 sm:gap-3 text-xs">
                <div className="bg-surface-container-low p-3 rounded-lg border border-outline-variant/50 flex flex-col">
                  <span className="font-label-caps text-neutral-600 text-[10px] uppercase font-bold">Webhooks</span>
                  <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
                    <span className="text-emerald-700 font-mono font-bold text-base">{webhooksProcessed}</span>
                    <span className="text-[10px] text-neutral-500 font-medium">proc</span>
                    <span className="text-neutral-400">/</span>
                    <span className={`font-mono font-bold text-base ${webhooksFailed > 0 ? "text-red-600" : "text-neutral-700"}`}>
                      {webhooksFailed}
                    </span>
                    <span className="text-[10px] text-neutral-500 font-medium">fail</span>
                  </div>
                </div>

                <div className="bg-surface-container-low p-3 rounded-lg border border-outline-variant/50 flex flex-col">
                  <span className="font-label-caps text-neutral-600 text-[10px] uppercase font-bold">Attempts: Captured</span>
                  <span className="mt-1 text-emerald-700 font-mono font-bold text-base tabular-nums">{attemptsCaptured}</span>
                </div>

                <div className="bg-surface-container-low p-3 rounded-lg border border-outline-variant/50 flex flex-col col-span-2 sm:col-span-1">
                  <span className="font-label-caps text-neutral-600 text-[10px] uppercase font-bold">Attempts: Pend / Fail</span>
                  <div className="mt-1 flex items-baseline gap-1.5 tabular-nums">
                    <span className="text-amber-700 font-mono font-bold text-base">{attemptsPending}</span>
                    <span className="text-[10px] text-neutral-500 font-medium">pend</span>
                    <span className="text-neutral-400">/</span>
                    <span className={`font-mono font-bold text-base ${attemptsFailed > 0 ? "text-red-600" : "text-neutral-700"}`}>
                      {attemptsFailed}
                    </span>
                    <span className="text-[10px] text-neutral-500 font-medium">fail</span>
                  </div>
                </div>
              </div>

              <div className="pt-2 border-t border-outline-variant/30 flex justify-between items-center">
                <span className="text-xs font-mono text-on-surface-variant">
                  {unresolvedTotal > 0 ? "Manual action needed on pending events" : "No lingering payment incidents"}
                </span>
                <Link
                  href="/admin/payment-reconciliation"
                  className="min-h-[44px] px-3 py-2 text-xs font-mono font-bold text-primary hover:underline inline-flex items-center gap-1"
                >
                  Open reconciliation →
                </Link>
              </div>
            </div>

            {/* System Services (Live Status) */}
            <div className="bg-surface border border-outline-variant rounded-xl p-5 sm:p-6 flex flex-col justify-between gap-5">
              <div className="flex justify-between items-start gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-primary text-[20px]">dns</span>
                    <h2 className="font-headline-sm text-base sm:text-lg font-bold text-on-surface">
                      System Services (Live Status)
                    </h2>
                  </div>
                  <p className="font-body-sm text-xs text-on-surface-variant mt-1">
                    Real operational state, delivery history &amp; scheduler
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/30 flex flex-col gap-1">
                  <div className="flex justify-between items-center">
                    <span className="font-label-caps font-bold text-on-surface-variant text-[10px]">DATABASE</span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                      loading && !services
                        ? "bg-neutral-100 text-neutral-600 border border-neutral-200"
                        : services?.database?.connected
                        ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        : "bg-red-50 text-red-700 border border-red-200"
                    }`}>
                      {loading && !services ? "CHECKING..." : services?.database?.connected ? "CONNECTED" : "DISCONNECTED"}
                    </span>
                  </div>
                  <span className="text-[11px] text-on-surface-variant truncate">MongoDB core replica</span>
                </div>

                <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/30 flex flex-col gap-1">
                  <div className="flex justify-between items-center">
                    <span className="font-label-caps font-bold text-on-surface-variant text-[10px]">RAZORPAY GATEWAY</span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                      loading && !services
                        ? "bg-neutral-100 text-neutral-600 border border-neutral-200"
                        : services?.razorpay?.configured
                        ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        : "bg-amber-50 text-amber-700 border border-amber-200"
                    }`}>
                      {loading && !services ? "CHECKING..." : services?.razorpay?.configured ? "CONFIGURED" : "MISSING KEY"}
                    </span>
                  </div>
                  <span className="text-[11px] text-on-surface-variant truncate">
                    Last webhook: {formatServiceTime(services?.razorpay?.lastWebhookAt)}
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/30 flex flex-col gap-1">
                  <div className="flex justify-between items-center">
                    <span className="font-label-caps font-bold text-on-surface-variant text-[10px]">
                      EMAIL ({services?.email?.provider || "BREVO"})
                    </span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                      loading && !services
                        ? "bg-neutral-100 text-neutral-600 border border-neutral-200"
                        : services?.email?.recentFailures
                        ? "bg-red-50 text-red-700 border border-red-200"
                        : services?.email?.configured
                          ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          : "bg-amber-50 text-amber-700 border border-amber-200"
                    }`}>
                      {loading && !services
                        ? "CHECKING..."
                        : services?.email?.recentFailures
                          ? "SENDS FAILING"
                          : services?.email?.configured ? "ACTIVE" : "UNCONFIGURED"}
                    </span>
                  </div>
                  <span className="text-[11px] text-on-surface-variant truncate">
                    Last sent: {formatServiceTime(services?.email?.lastEmailSentAt)}
                  </span>
                </div>

                <div className="p-3 rounded-lg bg-surface-container-low border border-outline-variant/30 flex flex-col gap-1">
                  <div className="flex justify-between items-center">
                    <span className="font-label-caps font-bold text-on-surface-variant text-[10px]">RECOVERY SCHEDULER</span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-mono font-bold ${
                      loading && !services
                        ? "bg-neutral-100 text-neutral-600 border border-neutral-200"
                        : services?.recoveryScheduler?.running
                        ? "bg-emerald-50 text-emerald-700 border border-emerald-200"
                        : "bg-neutral-100 text-neutral-600 border border-neutral-300"
                    }`}>
                      {loading && !services ? "CHECKING..." : services?.recoveryScheduler?.running ? "RUNNING" : "NOT RUNNING"}
                    </span>
                  </div>
                  <span className="text-[11px] text-on-surface-variant truncate">
                    Last run: {formatServiceTime(services?.recoveryScheduler?.lastRunCompletedAt)}
                  </span>
                </div>
              </div>
            </div>
          </section>
        );
      })()}

      {/* Non-intrusive notice */}
      <div className="p-3.5 bg-surface-container-low rounded-xl border border-outline-variant/30 font-mono text-[11px] text-neutral-500 leading-relaxed">
        <strong className="text-on-surface font-bold uppercase">Note on provider diagnostics: </strong>
        Third-party payment, courier, and email providers display verified environment configuration status. Non-intrusive checks avoid incurring synthetic test charges or bookings on live logistics and payment networks.
      </div>

      {/* Observability Details Card */}
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl p-5 shadow-xs space-y-3 font-mono text-xs">
        <div className="flex items-center gap-2 text-on-surface font-bold uppercase text-[11px]">
          <Activity className="w-4 h-4 text-primary" />
          <span>Active Request Observability Context</span>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-neutral-600 bg-surface-container-low p-3.5 rounded-lg">
          <div>
            <span className="text-neutral-400">REQUEST ID: </span>
            <span className="font-semibold text-on-surface">{data?.requestId || "obs_direct"}</span>
          </div>
          <div>
            <span className="text-neutral-400">ENVIRONMENT: </span>
            <span className="font-semibold text-emerald-600">PRODUCTION READY</span>
          </div>
        </div>
      </div>
    </div>
  );
}
