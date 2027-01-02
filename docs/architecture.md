# Architecture and feature guide

This guide describes the current implementation, not the sequence used to build
it. Source code and tests are the final authority. See the [README](../README.md)
for setup and the [verification guide](ci-verification.md) for checks.

## Rendering and entry points

Astro prerenders the content pages. The Cloudflare adapter emits static files in
`dist/client/` and a Worker in `dist/server/`; image processing happens at build
time (`imageService: "compile"`). The dynamic application entry points are the
contact Action in `src/actions/index.ts` and `/api/health` in
`src/pages/api/health.ts`. The health endpoint reports the build commit and uses
`Cache-Control: no-store`. It does not verify email delivery.

`astro.config.mjs` owns the adapter, CSP, generated headers, sitemap integration,
local fonts, and Tailwind's Vite plugin. Keep Tailwind under `vite.plugins`, not
Astro integrations. `src/layouts/Base.astro` provides the shared page shell.
Scripts and fonts are served locally, except Cloudflare's Turnstile script on the
contact page. Only that page allows `https://challenges.cloudflare.com` in its CSP.
Contact email goes from the Worker to Resend, not directly from a visitor's browser.

## Languages and public URLs

`src/i18n/{es,ca,en}.ts` are the current content dictionaries, checked against
`src/i18n/types.ts` and parity tests. Pages under `src/pages/[...locale]/` use
`localeRoutes()` from `src/i18n/index.ts`: Spanish is unprefixed, Catalan uses
`/ca/`, and English `/en/`. Use `localizedPath()` for directory-style URLs with
trailing slashes; use the existing helpers for canonical and alternate-language
links. Do not introduce `/es/` as the default-locale prefix.

The main sections are home, biography, catalogue, exhibitions, contact, and legal.
Changes to public URLs need redirects or an explicitly reviewed breaking release;
see [release conventions](releases.md).

## Catalogue and artwork images

`src/data/artworks.ts` owns the 25 artwork records, localized captions, featured
selection, status (`available`, `sold`, `nfs`), and adjacent-artwork helpers.
Each record has its own `slug`: `albufera` produces `/catalogo/albufera/` (and
localized equivalents). The title and the image filename do not affect the URL.
Changing a `slug` changes a public URL, so it needs a redirect; see
[legacy painting URLs](legacy-redirects.md).

The homepage links featured works to individual artwork pages. The catalogue
groups works by availability; detail pages show the image, caption, status,
previous/next links, and an enquiry link for available work. This is page-based
navigation, not the lightbox from the original implementation plan.

An enquiry uses `/contacto/?obra=<slug>` with its locale prefix. The contact
script resolves known slugs to localized labels; arbitrary query values are not
trusted artwork metadata. Preserve original paintings and photographs: do not
replace them with generated recreations. Follow [asset rights](../ASSET_RIGHTS.md)
and [image performance](image-performance.md), including synchronization of
`src/lib/thumbnail.ts` with the homepage/catalogue layouts.

## Contact and email boundary

`src/components/ContactForm.astro` and `src/scripts/contact-form.ts` submit to
the `sendContact` Astro Action. The server validates name (1–200 characters),
email (at most 320), message (1–4000), and optional artwork (at most 100).
A line break in the message counts as one character. The `maxlength` values in
the form repeat these limits; change both together. The submit button stays
disabled until the script runs, and `<noscript>` shows the email address.
The `company` honeypot must be empty. Server checks, not client validation, are
the security boundary.

The Cloudflare `CONTACT_RATE_LIMITER` binding permits five submissions per sender
per minute. `src/lib/rate-limit.ts` counts an IPv4 sender per address and an IPv6
sender per /64 network. The counters are per-location/eventually consistent.
Missing binding or client-IP header currently bypasses throttling; verify
production bindings rather than relying on that development fallback.

Cloudflare Turnstile checks that a person sends the message. The check runs when
the visitor presses Send, once per send, and stays invisible unless Cloudflare
wants a click. Catalan pages show it in Spanish, because Turnstile has no Catalan.
`src/scripts/turnstile.ts` downloads Cloudflare's script at the first focus in the
form and gets a token. The Action works in this order:

1. Validate the input, including the token and the honeypot.
2. Count the message against the limit of the sender.
3. Stop if a setting is missing.
4. Ask Cloudflare about the token (`src/lib/turnstile.ts`, at most 10 seconds).
   The action must be `CONTACT_CHECK_ACTION` and the host name must be the host of
   the request. If Cloudflare refuses or does not answer, the message is refused.
5. Send the email.

A refused check logs only the reason, never the token, the IP address or the secret.
`PUBLIC_TURNSTILE_SITEKEY` is public and read at build time; `TURNSTILE_SECRET` is
read at runtime in the Worker. Without the sitekey, the form refuses every message.
Cloudflare's public test keys do not pass the check of the action and host name.

`RESEND_API_KEY`, `CONTACT_FROM_EMAIL`, `CONTACT_TO_EMAIL`, and `TURNSTILE_SECRET`
are required to send, but optional during builds/local browsing. They resolve
server-side at runtime. `src/lib/email.ts` sends one email per message, to the owner only. It
escapes user content in HTML and normalizes subject whitespace. The visitor gets
no email; the page confirms the send. If the email fails, the submission fails.
The email gets at most two attempts of 10 seconds, with one idempotency key.
HTTP 429, 5xx, network errors, and timeouts are retried. A failed email logs only
the HTTP status, `timeout`, or `network error`, never personal data.
Configured manual testing sends real email; use a test inbox and isolated keys.

## SEO, indexing, and social cards

Only an exact `PUBLIC_BUILD_TYPE=Production` enables indexing. Non-production
builds are noindex and omit the production sitemap. `src/lib/seo.ts` centralizes
paths excluded from indexing in all environments (legal/error pages and APIs);
keep robots metadata, robots.txt, and sitemap filtering synchronized through it.
Noindex is a search preference, not access control.

The SEO component uses the locale helpers and `PUBLIC_BASE_URL` for absolute
metadata where the build type permits it. `src/lib/structured-data.ts` owns the
structured-data builders. `scripts/og/` renders localized 1200×630 JPEG sharing
cards using Chromium and the original artwork/portrait. `src/lib/og.ts` resolves
cards; built-output tests check metadata and generated assets in each environment.
Lighthouse settings and warning/error thresholds live in `.lighthouserc.json`.

## CI, deployment, and trust

Keep hosted CI as the backstop to bypassable local hooks. Production and staging
are separate Workers; PR previews are versions of the staging Worker, inheriting
its bindings. Only trusted same-repository, non-draft, non-Dependabot PRs may
upload previews. Builds execute repository code, so a same-repository preview is
not a sandbox for untrusted contributors. Never share production keys with it.
The preview workflow runs for every PR change so its required check is always
reported; excluded PRs skip the upload job rather than leave a missing check
pending. Dependabot author and triggering actor are both excluded.

Merges to main deploy staging and maintain the Release Please PR. Merging the
release PR creates a release and deploys that exact commit to production. Manual
production dispatch accepts a validated published release tag for retry/rollback,
not arbitrary main HEAD. See [releases](releases.md) for full procedures and
[security](security.md) for credentials, logging, and publication precautions.

## Outstanding work and decisions

These items were carried forward from retired plans; they are not current pass
claims or permission to change production:

- **Owner confirmation:** editorial/native-language review of Catalan and English
  translations was recorded as pending. Confirm whether review has since happened.
- **Future enhancement:** review low-resolution artwork originals with the rights
  holders; do not upscale or invent detail as a substitute for better scans.
- **Owner confirmation:** validate current sender-domain verification, recipient
  inbox/forwarding, DNS/TLS (including any legacy hosts), and actual email delivery.
  Successful build/deployment logs do not establish these external facts.
- **Owner decision:** production approval rules and staging-secret isolation need
  provider/settings evidence. Optional environment reviewers are not assumed enabled.
- **Measurement:** repeat approved live smoke/Lighthouse checks before claiming a
  current production audit. An old/new-site comparison remains optional and must
  not invent the unavailable old-site baseline.
- **Performance:** the initial rebuild used a 17 KiB uncompressed CSS target after
  reducing Tailwind fallback overhead. That historical measurement is not a current
  enforced budget; reassess payloads and optional tighter budgets on framework updates.

Initial deployment placeholders and the old manual-main production procedure are
superseded by the current workflows. Source snapshots remain for provenance, not
as instructions. Retired plans remain in Git history; new disposable agent plans
stay ignored under `docs/superpowers/`.
