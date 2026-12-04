import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  experimental: {
    cpus: 1,
  },
  // Native / server-only modules must never be bundled into the client graph.
  serverExternalPackages: ["pino", "pino-pretty"],

  // Dev-only. Next blocks cross-origin access to `/_next/*` dev resources (chunk files,
  // fonts, HMR socket) unless the requesting host is allowlisted. Serving the app through
  // a tunnel such as ngrok therefore leaves the page without hydration: the header keeps
  // its loading skeleton and client-only data (login state, wallet) never arrives.
  // Entries are hostnames only - no scheme, no port. `**` matches one or more labels.
  allowedDevOrigins: [
    "127.0.0.1",
    "**.ngrok-free.dev",
    "**.ngrok-free.app",
    "**.ngrok.app",
    "**.ngrok.dev",
    "**.ngrok.io",
    "**.trycloudflare.com",
    "**.loca.lt",
  ],

  poweredByHeader: false,

  // Supplier product images come from arbitrary third-party hosts, so they are
  // rendered with plain <img>. Only our own assets go through the optimizer.
  images: {
    remotePatterns: [],
  },

  // The catalog is the home page now; keep old /products bookmarks working.
  // Detail pages (/products/[slug]) are untouched by this exact-path redirect.
  async redirects() {
    return [{ source: "/products", destination: "/", permanent: true }];
  },

  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "X-DNS-Prefetch-Control", value: "off" },
          {
            key: "Permissions-Policy",
            value:
              "camera=(), microphone=(), geolocation=(), interest-cohort=()",
          },
        ],
      },
    ];
  },
};

export default nextConfig;
