"use client";

import { useState, useEffect } from "react";
import { Award, Users, Clock, CheckCircle2, RotateCcw, ChevronDown } from "lucide-react";
import { api } from "@/lib/api";

interface LoyaltyHistoryItem {
  id: string;
  date: string;
  type: "EARN" | "REDEEM" | "REVERSAL";
  source: string;
  points: number;
  balanceAfter?: number;
  status: "PENDING" | "CREDITED" | "REVERSED";
  reason: string;
  orderNumber?: string;
}

interface LoyaltySummary {
  balance: number;
  pendingPoints: number;
  earnRatePercent: number;
  returnWindowDays: number;
  history: LoyaltyHistoryItem[];
}

interface InfluencerDashboardData {
  hasLinkedCoupons: boolean;
  balance: number;
  totals: {
    totalRedemptions: number;
    totalSalesValue: number;
    creditedPoints: number;
    pendingPoints: number;
  };
  coupons: Array<{
    id: string;
    code: string;
    discountType: "PERCENTAGE" | "FIXED";
    discountValue: number;
    influencerRewardType?: "PERCENTAGE" | "FIXED" | null;
    influencerRewardValue?: number | null;
    status: string;
    usedCount: number;
  }>;
  redemptions: Array<{
    date: string;
    orderAmount: number;
    pointsEarned: number;
    couponCode: string;
    customerNameMasked: string;
    status: "CREDITED" | "PENDING";
  }>;
}

export function LoyaltySection() {
  const [loyalty, setLoyalty] = useState<LoyaltySummary | null>(null);
  const [influencer, setInfluencer] = useState<InfluencerDashboardData | null>(null);
  const [showHistory, setShowHistory] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.allSettled([
      api.get("/loyalty/me"),
      api.get("/loyalty/influencer-dashboard"),
    ]).then(([loyaltyRes, influencerRes]) => {
      if (!active) return;
      if (loyaltyRes.status === "fulfilled" && loyaltyRes.value.data?.success) {
        setLoyalty(loyaltyRes.value.data.data);
      }
      if (influencerRes.status === "fulfilled" && influencerRes.value.data?.success) {
        setInfluencer(influencerRes.value.data.data);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  if (!loyalty) {
    return null;
  }

  return (
    <div className="space-y-4">
      {/* Customer Reward Points Balance Card */}
      <section className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-5 sm:p-6 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <div className="w-12 h-12 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Award className="w-6 h-6" />
            </div>
            <div>
              <p className="text-xs font-label-caps uppercase text-on-surface-variant font-bold">
                Reward Points Balance
              </p>
              <div className="flex items-baseline gap-2 mt-0.5">
                <span className="text-2xl sm:text-3xl font-extrabold text-on-surface tabular-nums">
                  {loyalty.balance.toLocaleString("en-IN")} pts
                </span>
                <span className="text-xs text-on-surface-variant tabular-nums">
                  (= ₹{loyalty.balance.toLocaleString("en-IN")})
                </span>
              </div>
              <p className="text-xs text-on-surface-variant mt-0.5">
                Earn {loyalty.earnRatePercent}% back on every delivered order after the {loyalty.returnWindowDays}-day return window.
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {loyalty.pendingPoints > 0 && (
              <span className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-xs font-semibold tabular-nums">
                <Clock className="w-3.5 h-3.5" />
                {loyalty.pendingPoints.toLocaleString("en-IN")} pts Pending
              </span>
            )}
            <button
              type="button"
              onClick={() => setShowHistory((prev) => !prev)}
              className="px-3.5 py-2 rounded-xl border border-outline-variant text-xs font-semibold text-on-surface hover:bg-surface-container-low transition-colors inline-flex items-center gap-1.5"
            >
              <span>Points History ({loyalty.history.length})</span>
              <ChevronDown
                className={`w-4 h-4 transition-transform duration-150 ${showHistory ? "rotate-180" : ""}`}
              />
            </button>
          </div>
        </div>

        {showHistory && (
          <div className="border-t border-outline-variant/20 pt-4">
            {loyalty.history.length === 0 ? (
              <p className="text-xs text-on-surface-variant py-3">
                No reward points activity yet. Place an order to start earning {loyalty.earnRatePercent}% points!
              </p>
            ) : (
              <div className="divide-y divide-outline-variant/20 max-h-80 overflow-y-auto">
                {loyalty.history.map((item) => {
                  const isPositive = item.points > 0;
                  return (
                    <div
                      key={item.id}
                      className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs"
                    >
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-semibold text-on-surface">{item.reason}</span>
                          {item.orderNumber && (
                            <span className="font-mono text-[11px] px-1.5 py-0.5 rounded bg-surface-container text-on-surface-variant">
                              #{item.orderNumber}
                            </span>
                          )}
                        </div>
                        <p className="text-on-surface-variant">
                          {new Date(item.date).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}
                        </p>
                      </div>

                      <div className="flex items-center gap-3 self-end sm:self-center">
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            item.status === "PENDING"
                              ? "bg-amber-50 text-amber-800 border border-amber-200"
                              : item.status === "REVERSED"
                              ? "bg-neutral-100 text-neutral-700 border border-neutral-200"
                              : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          }`}
                        >
                          {item.status === "PENDING" ? (
                            <Clock className="w-3 h-3" />
                          ) : item.status === "REVERSED" ? (
                            <RotateCcw className="w-3 h-3" />
                          ) : (
                            <CheckCircle2 className="w-3 h-3" />
                          )}
                          {item.status === "PENDING"
                            ? "Pending"
                            : item.status === "REVERSED"
                            ? "Reversed"
                            : "Credited"}
                        </span>

                        <span
                          className={`font-bold text-sm tabular-nums ${
                            isPositive ? "text-emerald-700" : "text-red-600"
                          }`}
                        >
                          {isPositive ? `+${item.points}` : item.points} pts
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </section>

      {/* Influencer Partner Dashboard (visible ONLY when user has >= 1 linked coupon) */}
      {influencer?.hasLinkedCoupons && (
        <section className="bg-surface-container-lowest border border-outline-variant/20 rounded-2xl p-5 sm:p-6 shadow-sm space-y-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-primary/10 text-primary flex items-center justify-center shrink-0">
              <Users className="w-5 h-5" />
            </div>
            <div>
              <h2 className="font-headline-sm text-lg font-bold text-on-surface">
                Influencer Partner Dashboard
              </h2>
              <p className="text-xs text-on-surface-variant">
                Track redemptions and reward points earned from your linked coupon codes.
              </p>
            </div>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-surface p-3.5 rounded-xl border border-outline-variant/20">
              <p className="text-[11px] font-bold uppercase text-on-surface-variant">Redemptions</p>
              <p className="text-xl font-extrabold text-on-surface tabular-nums mt-1">
                {influencer.totals.totalRedemptions}
              </p>
            </div>
            <div className="bg-surface p-3.5 rounded-xl border border-outline-variant/20">
              <p className="text-[11px] font-bold uppercase text-on-surface-variant">Sales Value</p>
              <p className="text-xl font-extrabold text-on-surface tabular-nums mt-1">
                ₹{Math.round(influencer.totals.totalSalesValue).toLocaleString("en-IN")}
              </p>
            </div>
            <div className="bg-surface p-3.5 rounded-xl border border-outline-variant/20">
              <p className="text-[11px] font-bold uppercase text-on-surface-variant">Credited Points</p>
              <p className="text-xl font-extrabold text-emerald-700 tabular-nums mt-1">
                {influencer.totals.creditedPoints.toLocaleString("en-IN")} pts
              </p>
            </div>
            <div className="bg-surface p-3.5 rounded-xl border border-outline-variant/20">
              <p className="text-[11px] font-bold uppercase text-on-surface-variant">Pending Points</p>
              <p className="text-xl font-extrabold text-amber-700 tabular-nums mt-1">
                {influencer.totals.pendingPoints.toLocaleString("en-IN")} pts
              </p>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            {influencer.coupons.map((c) => (
              <span
                key={c.id}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-surface-container border border-outline-variant/30 text-xs"
              >
                <span className="font-mono font-bold text-primary">{c.code}</span>
                <span className="text-on-surface-variant">
                  Reward:{" "}
                  {c.influencerRewardType === "PERCENTAGE"
                    ? `${c.influencerRewardValue}%`
                    : `${c.influencerRewardValue} pts`}
                </span>
              </span>
            ))}
          </div>

          {influencer.redemptions.length === 0 ? (
            <p className="text-xs text-on-surface-variant">
              No redemptions on your linked coupons yet.
            </p>
          ) : (
            <div className="overflow-x-auto border border-outline-variant/20 rounded-xl">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-surface-container-low border-b border-outline-variant/30 text-on-surface-variant">
                    <th className="p-3 font-semibold">Date</th>
                    <th className="p-3 font-semibold">Coupon</th>
                    <th className="p-3 font-semibold">Customer</th>
                    <th className="p-3 font-semibold">Order Amount</th>
                    <th className="p-3 font-semibold">Points</th>
                    <th className="p-3 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-outline-variant/20">
                  {influencer.redemptions.map((r, idx) => (
                    <tr key={`${r.couponCode}_${idx}`}>
                      <td className="p-3 whitespace-nowrap text-on-surface-variant">
                        {new Date(r.date).toLocaleDateString("en-IN", {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </td>
                      <td className="p-3 font-mono font-bold text-primary">{r.couponCode}</td>
                      <td className="p-3 font-medium text-on-surface">{r.customerNameMasked}</td>
                      <td className="p-3 tabular-nums text-on-surface">
                        ₹{Math.round(r.orderAmount).toLocaleString("en-IN")}
                      </td>
                      <td className="p-3 font-bold tabular-nums text-emerald-700">
                        +{r.pointsEarned} pts
                      </td>
                      <td className="p-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            r.status === "PENDING"
                              ? "bg-amber-50 text-amber-800 border border-amber-200"
                              : "bg-emerald-50 text-emerald-700 border border-emerald-200"
                          }`}
                        >
                          {r.status === "PENDING" ? "Pending" : "Credited"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
