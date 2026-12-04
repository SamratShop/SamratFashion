"use client";

import { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { api } from "@/lib/api";

type RangePreset = "week" | "month" | "year" | "all" | "custom";
type SortBy = "sales" | "redemptions" | "points";

interface InfluencerCouponItem {
  id: string;
  code: string;
  status: string;
  discountType: "PERCENTAGE" | "FIXED";
  discountValue: number;
  influencerRewardType: "PERCENTAGE" | "FIXED" | null;
  influencerRewardValue: number | null;
  redemptions: number;
  salesValue: number;
  pointsCredited: number;
}

interface InfluencerRow {
  rank: number;
  userId: string;
  name: string;
  email: string;
  phone: string;
  loyaltyPointsBalance: number;
  redemptions: number;
  salesValue: number;
  pointsCredited: number;
  coupons: InfluencerCouponItem[];
}

interface InfluencersResponse {
  range: RangePreset;
  summary: {
    totalInfluencers: number;
    totalCoupons: number;
    totalRedemptions: number;
    totalSalesValue: number;
    totalPointsCredited: number;
  };
  influencers: InfluencerRow[];
}

const RANGE_OPTIONS: Array<{ value: RangePreset; label: string }> = [
  { value: "week", label: "Week (7D)" },
  { value: "month", label: "Month (30D)" },
  { value: "year", label: "Year (1Y)" },
  { value: "all", label: "All Time" },
  { value: "custom", label: "Custom" },
];

export default function AdminInfluencersPage() {
  const [range, setRange] = useState<RangePreset>("all");
  const [customFrom, setCustomFrom] = useState("");
  const [customTo, setCustomTo] = useState("");
  const [sortBy, setSortBy] = useState<SortBy>("sales");
  const [search, setSearch] = useState("");
  const [data, setData] = useState<InfluencersResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const fetchInfluencers = useCallback(async () => {
    setLoading(true);
    try {
      const res = await api.get("/admin/influencers", {
        params: {
          range,
          sortBy,
          search: search.trim() || undefined,
          ...(range === "custom" && customFrom ? { from: customFrom } : {}),
          ...(range === "custom" && customTo ? { to: customTo } : {}),
        },
      });
      setData(res.data.data);
      setError("");
    } catch {
      setError("Failed to load influencer leaderboard");
    } finally {
      setLoading(false);
    }
  }, [range, sortBy, search, customFrom, customTo]);

  useEffect(() => {
    fetchInfluencers();
  }, [fetchInfluencers]);

  const rankBadgeClass = (rank: number) => {
    if (rank === 1) return "bg-amber-100 text-amber-900 border-amber-300";
    if (rank === 2) return "bg-zinc-200 text-zinc-900 border-zinc-300";
    if (rank === 3) return "bg-orange-100 text-orange-900 border-orange-300";
    return "bg-surface-container text-on-surface-variant border-outline-variant/40";
  };

  return (
    <div className="flex flex-col gap-element-gap md:gap-gutter">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 mb-1">
        <div>
          <h1 className="font-headline-lg text-2xl sm:text-3xl font-black text-on-background mb-1">
            Influencers &amp; Leaderboard
          </h1>
          <p className="font-body-md text-xs sm:text-sm text-on-surface-variant max-w-2xl">
            Ranked influencer partners, linked coupons, redemptions, sales value, and reward points across week, month, year, or custom date ranges.
          </p>
        </div>
        <Link
          href="/admin/coupons/new"
          className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-primary text-on-primary font-semibold text-xs rounded-lg hover:opacity-90 transition-opacity shadow-sm min-h-[40px]"
        >
          <span className="material-symbols-outlined text-[18px]">add</span>
          Create Influencer Coupon
        </Link>
      </div>

      {/* Summary KPIs */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-xl p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase text-on-surface-variant">Influencers</p>
          <p className="text-2xl font-extrabold text-on-surface tabular-nums mt-1">
            {data?.summary.totalInfluencers ?? 0}
          </p>
        </div>
        <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-xl p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase text-on-surface-variant">Redemptions</p>
          <p className="text-2xl font-extrabold text-on-surface tabular-nums mt-1">
            {data?.summary.totalRedemptions ?? 0}
          </p>
        </div>
        <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-xl p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase text-on-surface-variant">Sales Value</p>
          <p className="text-2xl font-extrabold text-on-surface tabular-nums mt-1">
            ₹{Math.round(data?.summary.totalSalesValue ?? 0).toLocaleString("en-IN")}
          </p>
        </div>
        <div className="bg-surface-container-lowest border border-outline-variant/20 rounded-xl p-4 shadow-sm">
          <p className="text-[11px] font-bold uppercase text-on-surface-variant">Points Credited</p>
          <p className="text-2xl font-extrabold text-emerald-700 tabular-nums mt-1">
            {(data?.summary.totalPointsCredited ?? 0).toLocaleString("en-IN")} pts
          </p>
        </div>
      </div>

      {/* Filters Toolbar */}
      <div className="bg-surface-container-lowest border border-outline-variant/25 rounded-xl p-4 space-y-3 shadow-sm">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          {/* Range Pills */}
          <div className="flex flex-wrap gap-1.5">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                onClick={() => setRange(opt.value)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-[color,background-color,border-color] duration-150 min-h-[36px] ${
                  range === opt.value
                    ? "bg-primary text-on-primary shadow-xs"
                    : "bg-surface-container-low text-on-surface-variant hover:text-on-surface border border-outline-variant/30"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>

          {/* Search & Sort */}
          <div className="flex flex-col sm:flex-row gap-2 w-full lg:w-auto">
            <div className="relative flex-1 sm:w-64">
              <span className="material-symbols-outlined absolute left-3 top-1/2 -translate-y-1/2 text-outline text-[18px]">
                search
              </span>
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search influencer or coupon..."
                className="w-full pl-9 pr-3 py-2 bg-surface-container-low border border-outline-variant/30 rounded-lg text-sm text-on-surface focus:outline-none focus:border-primary"
              />
            </div>

            <select
              value={sortBy}
              onChange={(e) => setSortBy(e.target.value as SortBy)}
              className="px-3 py-2 bg-surface-container-low border border-outline-variant/30 rounded-lg text-xs font-semibold text-on-surface cursor-pointer"
            >
              <option value="sales">Rank by Sales Value</option>
              <option value="redemptions">Rank by Redemptions</option>
              <option value="points">Rank by Points Credited</option>
            </select>
          </div>
        </div>

        {range === "custom" && (
          <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-outline-variant/20 text-xs">
            <label className="flex items-center gap-2">
              <span className="font-semibold text-on-surface-variant">From:</span>
              <input
                type="date"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                className="px-2.5 py-1.5 rounded border border-outline-variant/40 bg-surface text-on-surface"
              />
            </label>
            <label className="flex items-center gap-2">
              <span className="font-semibold text-on-surface-variant">To:</span>
              <input
                type="date"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                className="px-2.5 py-1.5 rounded border border-outline-variant/40 bg-surface text-on-surface"
              />
            </label>
          </div>
        )}
      </div>

      {error && (
        <div className="text-error bg-error-container/20 p-4 rounded-xl text-sm flex items-center gap-2">
          <span className="material-symbols-outlined text-[18px]">error_outline</span>
          {error}
        </div>
      )}

      {/* Leaderboard */}
      <div className="bg-surface-container-lowest border border-outline-variant/30 rounded-xl overflow-hidden shadow-sm">
        {loading ? (
          <div className="p-10 text-center text-xs text-on-surface-variant">
            Loading influencer leaderboard...
          </div>
        ) : !data || data.influencers.length === 0 ? (
          <div className="p-12 text-center space-y-2">
            <span className="material-symbols-outlined text-outline text-[44px]">diversity_3</span>
            <p className="text-sm font-semibold text-on-surface">No influencers found</p>
            <p className="text-xs text-on-surface-variant">
              Link a coupon to an influencer by email or mobile number to see them ranked here.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-outline-variant/25">
            {data.influencers.map((inf) => (
              <div key={inf.userId} className="p-4 sm:p-5 space-y-3 hover:bg-surface-container-low/40 transition-colors">
                <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
                  <div className="flex items-start sm:items-center gap-3">
                    <span
                      className={`inline-flex items-center justify-center w-9 h-9 rounded-full border text-xs font-extrabold tabular-nums shrink-0 ${rankBadgeClass(
                        inf.rank
                      )}`}
                    >
                      #{inf.rank}
                    </span>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-bold text-base text-on-surface">{inf.name || "Unnamed"}</h3>
                        <span className="text-[11px] px-2 py-0.5 rounded-full bg-surface-container text-on-surface-variant font-semibold tabular-nums">
                          Balance: {inf.loyaltyPointsBalance.toLocaleString("en-IN")} pts
                        </span>
                      </div>
                      <p className="text-xs text-on-surface-variant truncate mt-0.5">
                        {inf.email}
                        {inf.phone ? ` · ${inf.phone}` : ""}
                      </p>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-4 sm:gap-6 text-left md:text-right pt-2 md:pt-0 border-t md:border-t-0 border-outline-variant/20">
                    <div>
                      <p className="text-[10px] uppercase font-bold text-on-surface-variant">Redemptions</p>
                      <p className="text-sm sm:text-base font-extrabold text-on-surface tabular-nums">
                        {inf.redemptions}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase font-bold text-on-surface-variant">Sales</p>
                      <p className="text-sm sm:text-base font-extrabold text-on-surface tabular-nums">
                        ₹{Math.round(inf.salesValue).toLocaleString("en-IN")}
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] uppercase font-bold text-on-surface-variant">Credited</p>
                      <p className="text-sm sm:text-base font-extrabold text-emerald-700 tabular-nums">
                        {inf.pointsCredited.toLocaleString("en-IN")} pts
                      </p>
                    </div>
                  </div>
                </div>

                {/* Linked Coupons Breakdown */}
                <div className="flex flex-wrap gap-2 pl-0 sm:pl-12">
                  {inf.coupons.map((cp) => (
                    <Link
                      key={cp.id}
                      href={`/admin/coupons/${cp.id}/edit`}
                      className="inline-flex flex-wrap items-center gap-2 px-3 py-1.5 rounded-lg bg-surface border border-outline-variant/40 hover:border-primary/50 text-xs transition-colors"
                    >
                      <span className="font-mono font-bold text-primary">{cp.code}</span>
                      <span className="text-on-surface-variant">
                        ({cp.discountType === "PERCENTAGE" ? `${cp.discountValue}%` : `₹${cp.discountValue}`} off ·{" "}
                        Reward:{" "}
                        {cp.influencerRewardType === "PERCENTAGE"
                          ? `${cp.influencerRewardValue}%`
                          : `${cp.influencerRewardValue} pts`}
                        )
                      </span>
                      <span className="font-semibold text-on-surface tabular-nums">
                        {cp.redemptions} uses · ₹{Math.round(cp.salesValue).toLocaleString("en-IN")}
                      </span>
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                          cp.status === "ACTIVE"
                            ? "bg-emerald-100 text-emerald-800"
                            : "bg-neutral-100 text-neutral-600"
                        }`}
                      >
                        {cp.status}
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
