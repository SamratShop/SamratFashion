"use client";

import Link from "next/link";
import Image from "next/image";
import { Mail, Phone, Clock, MapPin, Truck, Shirt, ShieldCheck, Lock } from "lucide-react";
import { CategoryItem, filterStorefrontCategories } from "@/lib/catalog";
import { NewsletterForm } from "./NewsletterForm";
import { useStoreSettings } from "@/lib/useStoreSettings";
import { formatFreeShippingRule } from "@/lib/storeSettingsDefaults";
import { SITE_CONFIG } from "@/lib/seo";

export function Footer({ categories }: { categories?: CategoryItem[] }) {
  const { freeShippingThreshold } = useStoreSettings();
  const filteredCategories = filterStorefrontCategories(categories || []);

  return (
    <footer className="bg-on-surface text-surface-dim font-body-sm text-body-sm w-full overflow-x-clip border-t border-on-secondary-fixed-variant/60 mt-10 sm:mt-16 md:mt-20 pb-[calc(5.25rem+env(safe-area-inset-bottom,0px))] lg:pb-10">
      {/* Value Proposition Strip */}
      <div className="border-b border-on-secondary-fixed-variant/50 py-4 sm:py-7 md:py-8 px-margin-mobile md:px-margin-desktop">
        <div className="max-w-container-max mx-auto grid grid-cols-2 md:grid-cols-4 gap-2.5 sm:gap-6">
          <div className="flex items-start gap-2 sm:gap-3">
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-md bg-secondary border border-on-secondary-fixed-variant/60 flex items-center justify-center text-white shrink-0 mt-0.5">
              <Truck className="w-3.5 h-3.5 sm:w-5 sm:h-5 text-inverse-on-surface" />
            </div>
            <div className="min-h-[34px] sm:min-h-[40px] flex flex-col justify-center">
              <p className="font-mono text-[10px] sm:text-xs uppercase font-bold text-inverse-on-surface leading-tight">Free Express Shipping</p>
              <p className="text-[10px] sm:text-[12px] text-secondary-fixed-dim mt-0.5 leading-tight">{formatFreeShippingRule(freeShippingThreshold)}</p>
            </div>
          </div>
          <div className="flex items-start gap-2 sm:gap-3">
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-md bg-secondary border border-on-secondary-fixed-variant/60 flex items-center justify-center text-white shrink-0 mt-0.5">
              <Shirt className="w-3.5 h-3.5 sm:w-5 sm:h-5 text-inverse-on-surface" />
            </div>
            <div className="min-h-[34px] sm:min-h-[40px] flex flex-col justify-center">
              <p className="font-mono text-[10px] sm:text-xs uppercase font-bold text-inverse-on-surface leading-tight">Tailored Craftsmanship</p>
              <p className="text-[10px] sm:text-[12px] text-secondary-fixed-dim mt-0.5 leading-tight">Structured fit &amp; breathable weaves</p>
            </div>
          </div>
          <div className="flex items-start gap-2 sm:gap-3">
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-md bg-secondary border border-on-secondary-fixed-variant/60 flex items-center justify-center text-white shrink-0 mt-0.5">
              <ShieldCheck className="w-3.5 h-3.5 sm:w-5 sm:h-5 text-inverse-on-surface" />
            </div>
            <div className="min-h-[34px] sm:min-h-[40px] flex flex-col justify-center">
              <p className="font-mono text-[10px] sm:text-xs uppercase font-bold text-inverse-on-surface leading-tight">7-Day Easy Returns</p>
              <p className="text-[10px] sm:text-[12px] text-secondary-fixed-dim mt-0.5 leading-tight">Doorstep pickup &amp; easy returns</p>
            </div>
          </div>
          <div className="flex items-start gap-2 sm:gap-3">
            <div className="w-7 h-7 sm:w-9 sm:h-9 rounded-md bg-secondary border border-on-secondary-fixed-variant/60 flex items-center justify-center text-white shrink-0 mt-0.5">
              <Lock className="w-3.5 h-3.5 sm:w-5 sm:h-5 text-inverse-on-surface" />
            </div>
            <div className="min-h-[34px] sm:min-h-[40px] flex flex-col justify-center">
              <p className="font-mono text-[10px] sm:text-xs uppercase font-bold text-inverse-on-surface leading-tight">Secure Payments</p>
              <p className="text-[10px] sm:text-[12px] text-secondary-fixed-dim mt-0.5 leading-tight">Razorpay encrypted checkout</p>
            </div>
          </div>
        </div>
      </div>

      <div className="w-full px-margin-mobile md:px-margin-desktop py-8 sm:py-12 md:py-14 grid grid-cols-2 md:grid-cols-12 gap-x-4 gap-y-6 md:gap-8 max-w-container-max mx-auto">
        <div className="col-span-2 md:col-span-4 flex flex-col gap-3 md:gap-4">
          <Link href="/" className="inline-flex items-center w-fit">
            <Image
              src="/logo-footer.png"
              alt="Virasat Club"
              width={1935}
              height={547}
              sizes="(max-width: 640px) 156px, 200px"
              className="w-[156px] sm:w-[180px] md:w-[200px] h-auto"
            />
          </Link>
          <p className="text-secondary-fixed-dim max-w-sm text-xs leading-relaxed">
            Contemporary Indian menswear crafted for festive, formal, and everyday wear. Structured Nehru jackets, coti, and timeless wardrobe essentials.
          </p>
          <div className="pt-1 flex flex-wrap md:flex-col gap-x-4 gap-y-1.5 md:gap-2 text-xs text-surface-dim">
            <a
              href={`mailto:${SITE_CONFIG.email}`}
              className="flex items-center gap-2 hover:text-white transition-colors"
            >
              <Mail className="w-3.5 h-3.5 text-secondary-fixed-dim shrink-0" />
              <span>{SITE_CONFIG.email}</span>
            </a>
            <a
              href={`tel:${SITE_CONFIG.telephone.replace(/[^+\d]/g, "")}`}
              className="flex items-center gap-2 hover:text-white transition-colors"
            >
              <Phone className="w-3.5 h-3.5 text-secondary-fixed-dim shrink-0" />
              <span>{SITE_CONFIG.telephone}</span>
            </a>
            <p className="flex items-center gap-2 text-secondary-fixed-dim">
              <Clock className="w-3.5 h-3.5 text-secondary-fixed-dim/80 shrink-0" />
              <span>Mon–Sat, 10:00 AM – 7:00 PM IST</span>
            </p>
            <p className="flex items-center gap-2 text-secondary-fixed-dim font-mono text-[11px]">
              <MapPin className="w-3.5 h-3.5 text-secondary-fixed-dim shrink-0" />
              <span>VIRASAT CLUB &bull; RAEBARELI, LUCKNOW, INDIA</span>
            </p>
          </div>
        </div>

        <div className="col-span-1 md:col-span-2 flex flex-col gap-2 md:gap-2.5">
          <h3 className="font-mono text-xs uppercase text-inverse-on-surface font-bold tracking-wider mb-0.5 md:mb-1">COLLECTIONS</h3>
          {filteredCategories.length > 0 ? (
            filteredCategories.slice(0, 5).map((cat) => (
              <Link
                key={cat._id}
                href={`/shop?category=${encodeURIComponent(cat.slug)}`}
                className="text-secondary-fixed-dim hover:text-white transition-colors text-xs"
              >
                {cat.name}
              </Link>
            ))
          ) : null}
          <Link href="/shop" className="text-secondary-fixed-dim hover:text-white transition-colors text-xs">All Collections</Link>
        </div>
        <div className="col-span-1 md:col-span-2 flex flex-col gap-2 md:gap-2.5">
          <h3 className="font-mono text-xs uppercase text-inverse-on-surface font-bold tracking-wider mb-0.5 md:mb-1">CUSTOMER CARE</h3>
          <Link href="/support" className="text-secondary-fixed-dim hover:text-white transition-colors text-xs">Contact Us</Link>
          <Link href="/support#about" className="text-secondary-fixed-dim hover:text-white transition-colors text-xs">About Us</Link>
          <Link href="/offers" className="text-secondary-fixed-dim hover:text-white transition-colors text-xs">Special Offers &amp; Deals</Link>
          <Link href="/account/orders" className="text-secondary-fixed-dim hover:text-white transition-colors text-xs">My Orders</Link>
          <Link href="/account/wishlist" className="text-secondary-fixed-dim hover:text-white transition-colors text-xs">Saved Wishlist</Link>
          <Link href="/support" className="text-secondary-fixed-dim hover:text-white transition-colors text-xs">Help &amp; FAQs</Link>
        </div>
        <div className="col-span-2 md:col-span-4 flex flex-col gap-2.5 md:gap-3">
          <h3 className="font-mono text-xs uppercase text-inverse-on-surface font-bold tracking-wider mb-0.5 md:mb-1">STAY UPDATED</h3>
          <p className="text-xs text-secondary-fixed-dim leading-relaxed">
            Join our mailing list for new arrivals, festive edits, and seasonal offers from Virasat Club.
          </p>
          <NewsletterForm />
          <p className="text-[11px] text-secondary-fixed-dim">
            By subscribing, you agree to our{" "}
            <Link href="/privacy" className="underline hover:text-white transition-colors">
              Privacy Policy
            </Link>
            .
          </p>
        </div>
        <div className="col-span-2 md:col-span-12 mt-2 md:mt-8 pt-5 md:pt-6 border-t border-on-secondary-fixed-variant/50 flex flex-col md:flex-row justify-between items-center gap-3 md:gap-4 text-xs text-secondary-fixed-dim text-center md:text-left">
          <p className="font-mono text-[11px]">
            &copy; {new Date().getFullYear()} VIRASAT CLUB. ALL RIGHTS RESERVED.
          </p>
          <div className="flex flex-wrap justify-center md:justify-end gap-x-4 gap-y-2 sm:gap-6 font-mono text-[11px]">
            <Link href="/support#about" aria-label="About Virasat Club brand" className="hover:text-white transition-colors">About Us</Link>
            <Link href="/support" aria-label="Contact Virasat Club support" className="hover:text-white transition-colors">Contact Us</Link>
            <Link href="/terms" className="hover:text-white transition-colors">Terms of Service</Link>
            <Link href="/privacy" className="hover:text-white transition-colors">Privacy Policy</Link>
            <Link href="/shipping-returns" className="hover:text-white transition-colors">Shipping &amp; Returns</Link>
          </div>
        </div>
      </div>
    </footer>
  );
}
