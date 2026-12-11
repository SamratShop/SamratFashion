import type { NextConfig } from "next";

function getApiOrigin(): string {
  const configured = process.env.NEXT_PUBLIC_API_URL;
  if (!configured) return "http://localhost:5000";

  try {
    return new URL(configured).origin;
  } catch {
    return "";
  }
}

/**
 * Content-Security-Policy for the integrations this storefront actually uses:
 * Razorpay Checkout, Google Identity Services, Cloudflare Turnstile, Google
 * Analytics, Cloudinary product imagery and the Virasat Club API.
 *
 * No wildcard script source is permitted. Next.js injects inline bootstrap
 * scripts, and the payment/CAPTCHA vendors inject inline styles, so
 * 'unsafe-inline' is required for those two directives until a nonce-based
 * setup is introduced.
 */
function getR2PublicHostname(): string | null {
  const configured = process.env.NEXT_PUBLIC_R2_PUBLIC_URL?.trim();
  if (!configured) return null;

  try {
    const parsed = new URL(configured);
    return parsed.protocol === "https:" ? parsed.hostname : null;
  } catch {
    return null;
  }
}

const r2Hostname = getR2PublicHostname();
const apiOrigin = getApiOrigin();
const isProduction = process.env.NODE_ENV === "production";

const contentSecurityPolicy = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "form-action 'self' https://api.razorpay.com",
  "manifest-src 'self'",
  [
    "script-src 'self' 'unsafe-inline'",
    isProduction ? "" : "'unsafe-eval'",
    "https://www.googletagmanager.com",
    "https://*.googletagmanager.com",
    "https://www.google-analytics.com",
    "https://*.google-analytics.com",
    "https://checkout.razorpay.com",
    "https://accounts.google.com",
    "https://www.gstatic.com",
    "https://challenges.cloudflare.com",
  ]
    .filter(Boolean)
    .join(" "),
  // Google Fonts serves the Material Symbols stylesheet, whose @font-face
  // points at fonts.gstatic.com. Google Identity Services (GSI) loads its
  // button stylesheet from accounts.google.com.
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com https://accounts.google.com",
  [
    "img-src 'self' data: blob:",
    "https://res.cloudinary.com",
    ...(r2Hostname ? [`https://${r2Hostname}`] : []),
    "https://images.unsplash.com",
    "https://encrypted-tbn0.gstatic.com",
    "https://*.googleusercontent.com",
    "https://virasatclub.com",
    "https://*.virasatclub.com",
    "https://samratfashion.netlify.app",
    "https://*.netlify.app",
    "https://samrat-fashion.vercel.app",
    "https://www.google-analytics.com",
    "https://*.google-analytics.com",
    "https://www.googletagmanager.com",
    "https://*.googletagmanager.com",
    "https://www.google.com",
    "https://*.google.com",
    "https://*.g.doubleclick.net",
    "https://checkout.razorpay.com",
    "https://cdn.razorpay.com",
    "https://*.rzp.io",
  ].join(" "),
  "font-src 'self' data: https://fonts.gstatic.com",
  "media-src 'self' blob:",
  "worker-src 'self' blob:",
  [
    "connect-src 'self' data:",
    apiOrigin,
    "https://www.google-analytics.com",
    "https://*.google-analytics.com",
    "https://region1.google-analytics.com",
    "https://analytics.google.com",
    "https://*.analytics.google.com",
    "https://www.googletagmanager.com",
    "https://*.googletagmanager.com",
    "https://www.google.com",
    "https://*.google.com",
    "https://stats.g.doubleclick.net",
    "https://*.g.doubleclick.net",
    "https://checkout.razorpay.com",
    "https://api.razorpay.com",
    "https://lumberjack.razorpay.com",
    "https://lumberjack-cx.razorpay.com",
    "https://accounts.google.com",
    "https://challenges.cloudflare.com",
  ]
    .filter(Boolean)
    .join(" "),
  "frame-src 'self' https://checkout.razorpay.com https://api.razorpay.com https://*.razorpay.com https://accounts.google.com https://challenges.cloudflare.com",
  isProduction ? "upgrade-insecure-requests" : "",
]
  .filter(Boolean)
  .join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "X-DNS-Prefetch-Control", value: "on" },
  {
    key: "Permissions-Policy",
    value: "camera=(), microphone=(), geolocation=(), payment=(self \"https://checkout.razorpay.com\" \"https://api.razorpay.com\")",
  },
  ...(isProduction
    ? [{ key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" }]
    : []),
];

const nextConfig: NextConfig = {
  compress: true,
  compiler: {
    removeConsole: isProduction ? { exclude: ["error", "warn"] } : false,
  },
  experimental: {
    optimizePackageImports: ["lucide-react", "motion"],
  },
  images: {
    formats: ["image/avif", "image/webp"],
    deviceSizes: [640, 750, 828, 1080, 1200, 1920],
    imageSizes: [16, 32, 48, 64, 96, 128, 256, 384],
    minimumCacheTTL: 86400,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "res.cloudinary.com",
      },
      ...(r2Hostname
        ? [
            {
              protocol: "https" as const,
              hostname: r2Hostname,
            },
          ]
        : []),
      {
        protocol: "https",
        hostname: "images.unsplash.com",
      },
      {
        protocol: "https",
        hostname: "encrypted-tbn0.gstatic.com",
      },
      {
        protocol: "https",
        hostname: "*.googleusercontent.com",
      },
      {
        protocol: "https",
        hostname: "virasatclub.com",
      },
      {
        protocol: "https",
        hostname: "*.virasatclub.com",
      },
      {
        protocol: "https",
        hostname: "samratfashion.netlify.app",
      },
      {
        protocol: "https",
        hostname: "*.netlify.app",
      },
      {
        protocol: "https",
        hostname: "samrat-fashion.vercel.app",
      },
      {
        protocol: "https",
        hostname: "*.vercel.app",
      },
    ],
  },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: securityHeaders,
      },
      {
        source: "/admin/:path*",
        headers: [
          {
            key: "X-Robots-Tag",
            value: "noindex, nofollow, noarchive",
          },
        ],
      },
      {
        source: "/account/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/checkout",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/cart",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/login",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/register",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/forgot-password",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/reset-password",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/verify-email",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/order-confirmation/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
      {
        source: "/track/:path*",
        headers: [
          { key: "X-Robots-Tag", value: "noindex, nofollow, noarchive" },
        ],
      },
    ];
  },
  async rewrites() {
    const explicitBackendOrigin = process.env.BACKEND_API_ORIGIN?.trim().replace(/\/+$/, "");
    if (isProduction && explicitBackendOrigin && apiOrigin) {
      let parsedBackendOrigin = "";
      try {
        parsedBackendOrigin = new URL(explicitBackendOrigin).origin;
      } catch {
        throw new Error(`Invalid BACKEND_API_ORIGIN: ${explicitBackendOrigin}`);
      }
      if (parsedBackendOrigin !== apiOrigin) {
        throw new Error(
          `BACKEND_API_ORIGIN (${parsedBackendOrigin}) must match NEXT_PUBLIC_API_URL origin (${apiOrigin})`
        );
      }
    }
    const backendOrigin = (
      explicitBackendOrigin || apiOrigin || "https://samratfashion-tbec.onrender.com"
    ).replace(/\/+$/, "");
    return [
      {
        source: "/api/:path*",
        destination: `${backendOrigin}/api/:path*`,
      },
    ];
  },
  async redirects() {
    return [
      {
        source: "/:path*",
        has: [
          {
            type: "host",
            value: "samrat-fashion.vercel.app",
          },
        ],
        destination: "https://virasatclub.com/:path*",
        permanent: true,
      },
      {
        source: "/themes",
        destination: "/shop",
        permanent: false,
      },
      {
        source: "/wishlist",
        destination: "/account/wishlist",
        permanent: false,
      },
      {
        source: "/contact",
        destination: "/support",
        permanent: true,
      },
    ];
  },
};
export default nextConfig;
