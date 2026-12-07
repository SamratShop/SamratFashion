"use client";

import { Truck, ShieldCheck, RefreshCw, Lock } from "lucide-react";
import { useStoreSettings } from "@/lib/useStoreSettings";
import { formatFreeShippingRule } from "@/lib/storeSettingsDefaults";

const TRUST_PILLARS = [
  {
    icon: Truck,
    title: "EXPRESS DISPATCH",
    description: "Pan-India fulfillment with complimentary delivery on qualifying orders.",
  },
  {
    icon: ShieldCheck,
    title: "TAILORED QUALITY",
    description: "Breathable woven fabrics with structured collars and clean, lasting stitching.",
  },
  {
    icon: RefreshCw,
    title: "7-DAY RETURNS",
    description: "Hassle-free 7-day returns with doorstep pickup. Wrong size? Return it and re-order the right size — or ask support for a manual size exchange.",
  },
  {
    icon: Lock,
    title: "ENCRYPTED CHECKOUT",
    description: "100% secure prepaid checkout via Razorpay UPI, Credit/Debit cards, NetBanking & Wallets.",
  },
];

export function TrustPillarsBar({ className = "" }: { className?: string }) {
  const { freeShippingThreshold } = useStoreSettings();
  const pillars = TRUST_PILLARS.map((pillar) =>
    pillar.title === "EXPRESS DISPATCH"
      ? {
          ...pillar,
          description: `Pan-India fulfillment with ${formatFreeShippingRule(freeShippingThreshold).toLowerCase()}.`,
        }
      : pillar
  );

  return (
    <section
      aria-label="Customer Guarantees and Shipping Promises"
      className={`w-full py-10 sm:py-14 bg-surface-container-low border-y border-outline-variant/40 flex justify-center ${className}`}
    >
      <div className="w-full max-w-container-max mx-auto px-margin-mobile md:px-margin-desktop">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-6 sm:gap-8">
          {pillars.map((pillar, idx) => {
            const Icon = pillar.icon;
            return (
              <div
                key={idx}
                className="flex items-start gap-4 group"
              >
                <div className="w-10 h-10 rounded-md bg-surface-container-high/60 border border-outline-variant/60 flex items-center justify-center shrink-0 group-hover:bg-on-surface group-hover:text-white transition-colors duration-300">
                  <Icon className="w-4 h-4 text-on-surface group-hover:text-white transition-colors" />
                </div>
                <div className="space-y-1">
                  <h4 className="font-mono text-xs uppercase tracking-wider font-bold text-on-surface">
                    {pillar.title}
                  </h4>
                  <p className="text-on-surface-variant text-xs leading-relaxed">
                    {pillar.description}
                  </p>
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
