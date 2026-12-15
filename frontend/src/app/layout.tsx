import type { Metadata, Viewport } from "next";
import { Inter, Hanken_Grotesk } from "next/font/google";
import "./globals.css";
import { AuthProvider } from "@/components/providers/AuthProvider";
import { StoreSettingsProvider } from "@/components/providers/StoreSettingsProvider";
import { getServerStoreSettings } from "@/lib/storeSettingsServer";
import { serverFetch } from "@/lib/serverApi";

import { SITE_CONFIG, SITE_URL, GEO_METADATA_OTHER, getOrganizationJsonLd, getWebSiteJsonLd } from "@/lib/seo";
import { JsonLd } from "@/components/seo/JsonLd";
import { GoogleAnalytics } from "@/components/analytics/GoogleAnalytics";
import { Toaster } from "sonner";
import { AppDialogHost } from "@/components/ui/AppDialogHost";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
});

const hankenGrotesk = Hanken_Grotesk({
  variable: "--font-hanken-grotesk",
  subsets: ["latin"],
  display: "swap",
});

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: SITE_CONFIG.defaultTitle,
    template: SITE_CONFIG.titleTemplate,
  },
  description: SITE_CONFIG.description,
  applicationName: SITE_CONFIG.name,
  icons: {
    icon: [
      { url: "/favicon.ico" },
      { url: "/icon-192.png", sizes: "192x192", type: "image/png" },
    ],
    apple: "/apple-touch-icon.png",
  },
  keywords: [
    "nehru jacket india",
    "mens ethnic wear india",
    "classic nehru jacket",
    "coti for men",
    "festive menswear india",
    "formal waistcoat india",
    "sleeveless nehru jacket",
    "virasat club",
    "tailored menswear india",
    "wedding nehru jacket",
  ],
  authors: [{ name: SITE_CONFIG.name, url: SITE_URL }],
  creator: SITE_CONFIG.name,
  publisher: SITE_CONFIG.name,
  category: "clothing",
  formatDetection: {
    email: false,
    address: false,
    telephone: false,
  },
  alternates: {
    canonical: "/",
    languages: {
      "en-IN": "/",
      "en": "/",
    },
  },
  openGraph: {
    title: SITE_CONFIG.defaultTitle,
    description: SITE_CONFIG.description,
    url: SITE_URL,
    siteName: SITE_CONFIG.name,
    locale: "en_IN",
    type: "website",
    images: [
      {
        url: "/og-image.jpg",
        width: 1200,
        height: 630,
        alt: "Virasat Club - Premium Tailored Indian Menswear & Nehru Jackets",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: SITE_CONFIG.defaultTitle,
    description: SITE_CONFIG.description,
    creator: "@virasatclub",
    images: ["/og-image.jpg"],
  },
  robots: {
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      "max-video-preview": -1,
      "max-image-preview": "large",
      "max-snippet": -1,
    },
  },
  verification: {
    google: "google73af5e0512a55317",
  },
  other: GEO_METADATA_OTHER,
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  maximumScale: 5,
  viewportFit: "cover",
  themeColor: "#1c1917",
};


export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [storeSettings, catalogRes] = await Promise.all([
    getServerStoreSettings(),
    serverFetch<{ data?: { items?: Array<{ basePrice?: number; salePrice?: number; price?: number }> } }>(
      "/catalog/products",
      { params: { limit: 50 }, revalidate: 300 }
    ).catch(() => null),
  ]);
  const catalogProducts = Array.isArray(catalogRes?.data?.items) ? catalogRes.data.items : [];
  let r2Origin: string | null = null;
  const rawR2Url = process.env.NEXT_PUBLIC_R2_PUBLIC_URL?.trim();
  if (rawR2Url) {
    try {
      const parsed = new URL(rawR2Url);
      if (parsed.protocol === "https:") {
        r2Origin = parsed.origin;
      }
    } catch {
      r2Origin = null;
    }
  }

  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <link rel="dns-prefetch" href="https://res.cloudinary.com" />
        {r2Origin && <link rel="dns-prefetch" href={r2Origin} />}
        <link rel="preconnect" href="https://samratfashion-tbec.onrender.com" crossOrigin="anonymous" />
        <link rel="dns-prefetch" href="https://samratfashion-tbec.onrender.com" />
        <link rel="sitemap" type="application/xml" href="/sitemap.xml" />
      </head>
      <body
        suppressHydrationWarning
        className={`${inter.variable} ${hankenGrotesk.variable} antialiased min-h-dvh flex flex-col w-full`}
      >
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-4 focus:left-4 focus:z-50 focus:px-4 focus:py-2 focus:bg-neutral-900 focus:text-white focus:rounded-md focus:shadow-lg focus:outline-none focus:ring-2 focus:ring-primary font-sans text-xs font-bold uppercase tracking-wider"
        >
          Skip to main content
        </a>
        <StoreSettingsProvider initialSettings={storeSettings}>
          <AuthProvider>{children}</AuthProvider>
          <AppDialogHost />
          <Toaster position="top-right" theme="light" richColors closeButton />
        </StoreSettingsProvider>
        <JsonLd id="org-jsonld" data={getOrganizationJsonLd(catalogProducts)} />
        <JsonLd id="website-jsonld" data={getWebSiteJsonLd()} />
        <GoogleAnalytics />
      </body>
    </html>
  );
}
