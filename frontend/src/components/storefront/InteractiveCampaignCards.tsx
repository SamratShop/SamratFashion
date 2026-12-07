"use client";

import { useState } from "react";
import Link from "next/link";
import { Copy, Check, ArrowRight, Tag } from "lucide-react";
import { useStoreSettings } from "@/lib/useStoreSettings";
import { formatFreeShippingRule } from "@/lib/storeSettingsDefaults";

export interface CampaignItem {
  _id?: string;
  name: string;
  discountTag?: string;
  description?: string;
  couponId?: {
    code?: string;
    discountValue?: number;
    discountType?: string;
  };
}

interface InteractiveCampaignCardsProps {
  campaigns: CampaignItem[];
  className?: string;
}

export function InteractiveCampaignCards({
  campaigns = [],
  className = "",
}: InteractiveCampaignCardsProps) {
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
  const { freeShippingThreshold } = useStoreSettings();

  const handleCopy = async (code: string) => {
    try {
      await navigator.clipboard.writeText(code);
      setCopiedCode(code);
      setTimeout(() => {
        setCopiedCode(null);
      }, 2000);
    } catch {
      // Fallback
      setCopiedCode(code);
      setTimeout(() => setCopiedCode(null), 2000);
    }
  };

  if (!campaigns || campaigns.length === 0) {
    return (
      <div className="bg-gradient-to-br from-on-surface via-secondary to-on-surface rounded-2xl p-6 sm:p-8 md:p-12 border border-on-secondary-fixed-variant/60 text-white relative overflow-hidden flex flex-col md:flex-row items-start md:items-center justify-between gap-6 md:gap-8">
        <div className="space-y-3 max-w-xl z-10">
          <div className="inline-flex items-center gap-2 font-mono text-[11px] uppercase tracking-[0.2em] text-secondary-fixed-dim font-semibold">
            <Tag className="w-3.5 h-3.5 text-secondary-fixed-dim" />
            <span>LIMITED CAPSULES &amp; VOUCHERS</span>
          </div>
          <h3 className="font-headline-lg text-2xl md:text-3xl font-bold uppercase tracking-tight">
            SEASON OFFERS &amp; DISCOUNTS
          </h3>
          <p className="text-surface-dim text-xs sm:text-sm leading-relaxed">
            Explore exclusive promotional codes, seasonal discounts, and {formatFreeShippingRule(freeShippingThreshold).toLowerCase()} across our menswear collection.
          </p>
        </div>
        <div className="z-10 w-full sm:w-auto shrink-0 flex flex-col sm:flex-row gap-3">
          <Link
            href="/offers"
            className="w-full sm:w-auto px-8 py-4 bg-brand text-white font-mono text-xs uppercase font-bold tracking-wider rounded-md hover:bg-brand-hover transition-colors inline-flex items-center justify-center text-center min-h-[44px]"
          >
            EXPLORE OFFERS &rarr;
          </Link>
          <Link
            href="/shop"
            className="w-full sm:w-auto px-8 py-4 bg-secondary border border-on-secondary-fixed-variant text-white font-mono text-xs uppercase font-bold tracking-wider rounded-md hover:bg-surface hover:text-on-surface transition-colors inline-flex items-center justify-center text-center min-h-[44px]"
          >
            SHOP DROPS
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className={`space-y-6 ${className}`}>
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-3">
        <div>
          <h3 className="font-headline-lg text-2xl md:text-3xl font-bold text-on-surface uppercase tracking-tight">
            ACTIVE OFFERS &amp; PROMOS
          </h3>
        </div>
        <Link
          href="/offers"
          className="font-mono text-xs text-on-surface hover:text-brand font-bold uppercase tracking-wider flex items-center gap-1.5"
        >
          <span>View All Deals</span>
          <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
        {campaigns.slice(0, 2).map((camp) => {
          const couponCode = camp.couponId?.code;
          const isCopied = couponCode && copiedCode === couponCode;

          return (
            <div
              key={camp._id || camp.name}
              className="bg-on-surface text-white p-6 sm:p-8 rounded-2xl border border-on-secondary-fixed-variant/60 relative overflow-hidden flex flex-col justify-between streetwear-card"
            >
              <div className="space-y-3 z-10">
                {camp.discountTag && (
                  <span className="inline-block px-3 py-1 rounded-sm bg-secondary border border-on-secondary-fixed-variant text-white font-mono text-xs uppercase font-bold tracking-wider">
                    {camp.discountTag}
                  </span>
                )}
                <h4 className="font-headline-lg text-xl sm:text-2xl font-bold uppercase text-white tracking-tight">
                  {camp.name}
                </h4>
                {camp.description && (
                  <p className="text-secondary-fixed-dim text-xs sm:text-sm leading-relaxed max-w-lg">
                    {camp.description}
                  </p>
                )}
              </div>

              <div className="pt-6 mt-6 border-t border-on-secondary-fixed-variant/60 flex flex-wrap items-center justify-between gap-4 z-10">
                {couponCode ? (
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs text-secondary-fixed-dim uppercase">
                      CODE:
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopy(couponCode)}
                      title="Click to copy voucher code"
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-dashed transition-all cursor-pointer font-mono text-xs font-bold uppercase tracking-wider ${
                        isCopied
                          ? "border-emerald-500 bg-emerald-950/60 text-emerald-400"
                          : "border-secondary-fixed-dim/50 bg-white/5 text-white hover:border-secondary-fixed-dim hover:bg-white/10"
                      }`}
                    >
                      {isCopied ? (
                        <>
                          <Check className="w-3.5 h-3.5 text-emerald-400" />
                          <span>COPIED!</span>
                        </>
                      ) : (
                        <>
                          <span>{couponCode}</span>
                          <Copy className="w-3.5 h-3.5 opacity-60 ml-0.5" />
                        </>
                      )}
                    </button>
                  </div>
                ) : (
                  <span className="font-mono text-xs text-secondary-fixed-dim uppercase">
                    STOREWIDE PROMOTION
                  </span>
                )}

                <Link
                  href={couponCode ? `/shop?coupon=${encodeURIComponent(couponCode)}` : "/offers"}
                  className="px-6 py-2.5 sm:py-3 bg-surface text-on-surface font-mono text-xs uppercase font-bold rounded-md hover:bg-surface-container transition-colors inline-flex items-center gap-1.5"
                >
                  <span>CLAIM OFFER</span>
                  <ArrowRight className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
