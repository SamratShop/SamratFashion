"use client";

import Script from "next/script";
import { usePathname } from "next/navigation";
import { useEffect, useState, Suspense } from "react";
import { GA_MEASUREMENT_ID, trackPageView } from "@/lib/analytics";

function AnalyticsNavigationTracker() {
  const pathname = usePathname();

  useEffect(() => {
    if (!pathname) return;

    // Do not track admin routes to avoid polluting store metrics & staff tracking
    if (pathname.startsWith("/admin")) {
      if (typeof window !== "undefined" && GA_MEASUREMENT_ID) {
        (window as any)[`ga-disable-${GA_MEASUREMENT_ID}`] = true;
      }
      return;
    }

    // Re-enable tracking if navigating from admin back to storefront
    if (typeof window !== "undefined" && GA_MEASUREMENT_ID) {
      (window as any)[`ga-disable-${GA_MEASUREMENT_ID}`] = false;
    }

    // Never leak public tracking bearer tokens, reset/verify tokens, or PII query params to Google Analytics
    const sanitizedPath = pathname.startsWith("/track/") ? "/track/[token]" : pathname;
    trackPageView(sanitizedPath);
  }, [pathname]);

  return null;
}

export function GoogleAnalytics() {
  const pathname = usePathname();
  const isAdminRoute = pathname?.startsWith("/admin");
  const [shouldLoadGtag, setShouldLoadGtag] = useState(false);

  useEffect(() => {
    if (!GA_MEASUREMENT_ID || isAdminRoute || shouldLoadGtag) return;

    const activate = () => setShouldLoadGtag(true);
    const events: (keyof WindowEventMap)[] = ["pointerdown", "keydown", "scroll", "touchstart"];
    events.forEach((ev) => window.addEventListener(ev, activate, { once: true, passive: true }));
    const timer = window.setTimeout(activate, 3500);

    return () => {
      window.clearTimeout(timer);
      events.forEach((ev) => window.removeEventListener(ev, activate));
    };
  }, [isAdminRoute, shouldLoadGtag]);

  if (!GA_MEASUREMENT_ID || isAdminRoute) {
    return (
      <Suspense fallback={null}>
        <AnalyticsNavigationTracker />
      </Suspense>
    );
  }

  return (
    <>
      <Script
        id="google-analytics-queue"
        strategy="afterInteractive"
        dangerouslySetInnerHTML={{
          __html: `
            window.dataLayer = window.dataLayer || [];
            function gtag(){dataLayer.push(arguments);}
            gtag('js', new Date());
            gtag('config', '${GA_MEASUREMENT_ID}', {
              page_path: window.location.pathname,
              send_page_view: false
            });
          `,
        }}
      />
      {shouldLoadGtag && (
        <Script
          strategy="afterInteractive"
          src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
        />
      )}
      <Suspense fallback={null}>
        <AnalyticsNavigationTracker />
      </Suspense>
    </>
  );
}
