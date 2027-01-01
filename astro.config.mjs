// @ts-check

import { writeFileSync } from "node:fs";
import cloudflare from "@astrojs/cloudflare";
import sitemap from "@astrojs/sitemap";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig, envField, fontProviders } from "astro/config";
import { ogCardsIntegration } from "./scripts/og/integration.ts";
import { isIndexableUrl } from "./src/lib/seo.ts";

// Build-time environment selector, injected by CI from GitHub environment
// variables ("Preview" | "Staging" | "Production"). Anything not exactly
// "Production" is treated as non-indexable (fail-safe).
const BUILD_TYPE = process.env.PUBLIC_BUILD_TYPE ?? "";
const IS_PRODUCTION = BUILD_TYPE === "Production";

// Canonical origin for the production sitemap and generated SEO URLs. CI
// injects PUBLIC_BASE_URL per GitHub environment (staging/production custom
// domains); the fallback keeps local production builds valid without the var.
// "" (unset env var passed through as empty by CI) must fall back too, not
// just undefined — otherwise Astro rejects site: "" as an Invalid URL.
const SITE_URL = process.env.PUBLIC_BASE_URL || "https://masrexach.com";

// _headers is generated here rather than kept in public/ so non-production
// builds can add X-Robots-Tag: noindex, nofollow (header-level hardening on
// top of the robots <meta>). The static security headers stay in all envs.
function envAwareHeaders() {
  return {
    name: "env-aware-headers",
    hooks: {
      "astro:build:done": ({ dir }) => {
        const headers = [
          "/*",
          "  Strict-Transport-Security: max-age=31536000; includeSubDomains; preload",
          "  X-Frame-Options: DENY",
          "  X-Content-Type-Options: nosniff",
          "  Referrer-Policy: strict-origin-when-cross-origin",
          "  Permissions-Policy: camera=(), microphone=(), geolocation=()",
          "  X-XSS-Protection: 1; mode=block",
          "  Cross-Origin-Opener-Policy: same-origin",
          "  Cross-Origin-Resource-Policy: same-origin",
          ...(IS_PRODUCTION ? [] : ["  X-Robots-Tag: noindex, nofollow"]),
          "  Cache-Control: public, max-age=3600",
          "",
          // Drop the value inherited from /* first: Cloudflare joins the headers
          // of all matching rules, and browsers use the first max-age.
          "/_astro/*",
          "  ! Cache-Control",
          "  Cache-Control: public, max-age=31536000, immutable",
          "",
          "/assets/*",
          "  ! Cache-Control",
          "  Cache-Control: public, max-age=31536000, immutable",
          "",
        ];
        writeFileSync(new URL("_headers", dir), headers.join("\n"));
      },
    },
  };
}

export default defineConfig({
  site: SITE_URL,
  adapter: cloudflare({ imageService: "compile" }),
  env: {
    schema: {
      RESEND_API_KEY: envField.string({
        context: "server",
        access: "secret",
        optional: true,
      }),
      TURNSTILE_SECRET: envField.string({
        context: "server",
        access: "secret",
        optional: true,
      }),
      // The CONTACT_* addresses are NOT secrets — they ship as Worker `var`
      // bindings injected per deployment by scripts/deploy.sh from GitHub
      // Variables (--var). They are still declared `access: "secret"` here
      // because that is Astro's only runtime-resolved access level: "public"
      // INLINES the value into the bundle at build time (see
      // astro/dist/env/vite-plugin-env.js), and CI builds before it deploys,
      // so a "public" field would bake `undefined` and ignore the var binding
      // entirely. "secret" compiles to a lookup against the adapter env, which
      // on Cloudflare reads plain vars and secrets alike.
      CONTACT_TO_EMAIL: envField.string({
        context: "server",
        access: "secret",
        optional: true,
      }),
      CONTACT_FROM_EMAIL: envField.string({
        context: "server",
        access: "secret",
        optional: true,
      }),
    },
  },
  security: {
    csp: {
      directives: [
        "default-src 'self'",
        "img-src 'self' data: https:",
        "font-src 'self'",
        "connect-src 'self'",
        "form-action 'self'",
        "base-uri 'self'",
        "object-src 'none'",
      ],
      scriptDirective: {
        resources: ["'self'"],
      },
    },
  },
  i18n: {
    locales: ["es", "ca", "en"],
    defaultLocale: "es",
    routing: { prefixDefaultLocale: false },
  },
  image: {
    quality: 72,
    format: ["webp", "jpeg"],
  },
  vite: {
    plugins: [tailwindcss()],
    define: {
      // Baked into the bundle at build time so the deployed Worker can report
      // the exact commit it was built from (src/pages/api/health.ts).
      // BUILD_SHA wins: a production deploy of a release tag builds a commit
      // other than the run's GITHUB_SHA, which a step cannot reliably override.
      __BUILD_SHA__: JSON.stringify(process.env.BUILD_SHA ?? process.env.GITHUB_SHA ?? "unknown"),
    },
  },
  integrations: [
    ogCardsIntegration(),
    // Sitemap only exists in production: it advertises indexable pages and is
    // referenced by robots.txt. Non-production robots.txt is Disallow: /, so no
    // sitemap. The filter drops every URL in the centralized noindex registry
    // (src/lib/seo.ts) — legal pages, error pages, /api/ — even from production.
    ...(IS_PRODUCTION
      ? [
          sitemap({
            i18n: {
              defaultLocale: "es",
              locales: {
                es: "es",
                ca: "ca",
                en: "en",
              },
            },
            filter: (page) => isIndexableUrl(page),
          }),
        ]
      : []),
    envAwareHeaders(),
  ],
  fonts: [
    {
      provider: fontProviders.local(),
      name: "Fraunces",
      cssVariable: "--font-heading",
      fallbacks: ["Georgia", "serif"],
      options: {
        variants: [
          {
            src: ["./src/assets/fonts/fraunces-latin-wght-normal.woff2"],
            weight: "100 900",
            style: "normal",
          },
        ],
      },
    },
    {
      provider: fontProviders.local(),
      name: "Instrument Sans",
      cssVariable: "--font-text",
      fallbacks: ["system-ui", "sans-serif"],
      options: {
        variants: [
          {
            src: ["./src/assets/fonts/instrument-sans-latin-wght-normal.woff2"],
            weight: "400 700",
            style: "normal",
          },
          {
            src: ["./src/assets/fonts/instrument-sans-latin-wght-italic.woff2"],
            weight: "400 700",
            style: "italic",
          },
        ],
      },
    },
  ],
});
