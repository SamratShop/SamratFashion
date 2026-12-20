import type { Metadata } from "next";
import CustomerSupportClient from "@/components/support/CustomerSupportClient";
import { getBreadcrumbJsonLd, getFaqPageJsonLd } from "@/lib/seo";
import { JsonLd } from "@/components/seo/JsonLd";
import {
  STORE_DELIVERY_ESTIMATE,
  STORE_DISPATCH_PROMISE,
  STORE_STUDIO_LOCATION_CITY_STATE,
} from "@/lib/storeSettingsDefaults";

export const revalidate = 60;

export const metadata: Metadata = {
  title: "Customer Support Center & FAQs",
  description:
    "Get instant help with order tracking, returns, payments, and Nehru jacket & menswear care at Virasat Club. Express Pan-India support.",
  alternates: {
    canonical: "/support",
  },
  openGraph: {
    title: "Customer Support & FAQs",
    description:
      "Get instant help with your Virasat Club orders, delivery tracking, returns, and garment care.",
    url: "/support",
    type: "website",
  },
};

const SUPPORT_FAQS = [
  {
    q: "How do I track my order delivery?",
    a: `${STORE_DISPATCH_PROMISE} via our trusted express courier partners (estimated delivery: ${STORE_DELIVERY_ESTIMATE}). You can view real-time tracking milestones in your 'Orders' section or through the tracking link sent via email.`,
  },
  {
    q: "What is the return policy?",
    a: "We offer a 7-day doorstep return policy for unworn, unwashed garments with original tags intact. To return, open your delivered order in My Orders and submit a return (choose WRONG_SIZE if the size didn't fit). After pickup and quality check, your refund is credited within 5–7 business days — you can then re-order the right size. For a direct size swap without re-ordering, raise a 'Size Exchange & Returns' support ticket and our team will arrange a manual exchange.",
  },
  {
    q: "How do I choose the right Nehru jacket size?",
    a: "Measure around the fullest part of your chest over a shirt or kurta and match it with the Size Guide on the product page (sizes S to 2XL). If you prefer a relaxed fit for layering, consider sizing up.",
  },
  {
    q: "What payment methods do you support?",
    a: "We support 100% encrypted prepaid online checkout via Razorpay: UPI (Google Pay, PhonePe, Paytm, BHIM), all major Credit & Debit cards (Visa, MasterCard, RuPay), NetBanking, and Wallets.",
  },
  {
    q: "How do I care for my Nehru jacket and tailored menswear?",
    a: "Dry clean recommended to preserve collar structure and woven texture, or gently hand wash cold with mild detergent. Dry in shade and warm iron on the reverse side.",
  },
];
export default function CustomerSupportPage() {
  return (
    <main
      id="main-content"
      tabIndex={-1}
      className="flex-grow w-full max-w-5xl mx-auto px-margin-mobile md:px-margin-desktop pt-4 sm:pt-6 md:pt-8 pb-28 lg:pb-12 outline-none"
    >
      <JsonLd
        id="support-breadcrumbs-jsonld"
        data={getBreadcrumbJsonLd([
          { name: "Home", url: "/" },
          { name: "Support", url: "/support" },
        ])}
      />
      <JsonLd id="support-faq-jsonld" data={getFaqPageJsonLd(SUPPORT_FAQS)} />
      <CustomerSupportClient />
      <section
        id="about"
        aria-labelledby="about-virasat-heading"
        className="mt-12 pt-8 border-t border-outline-variant/40 space-y-3"
      >
        <h2 id="about-virasat-heading" className="text-xl font-bold text-on-surface">
          About Virasat Club
        </h2>
        <p className="text-sm text-on-surface-variant leading-relaxed max-w-[65ch]">
          Virasat Club crafts tailored Indian menswear, classic Nehru jackets, and festive cotis designed for weddings, celebrations, and everyday elegance. Every garment is tailored in breathable woven fabrics and dispatched Pan-India from our ${STORE_STUDIO_LOCATION_CITY_STATE} studio.
        </p>
      </section>
    </main>
  );
}
