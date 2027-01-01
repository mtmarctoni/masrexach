#!/usr/bin/env node
// Integration test for the built Worker. No Cloudflare account or email
// credentials are used. Run after `pnpm build`, for each build environment.
import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { createTestHarness } from "wrangler";

const config = JSON.parse(await readFile("dist/server/wrangler.json", "utf8"));
const staging = config.name === "masrexach-staging";
assert.ok(staging || config.name === "masrexach", `unexpected Worker name: ${config.name}`);
assert.deepEqual(config.ratelimits, [
  {
    name: "CONTACT_RATE_LIMITER",
    namespace_id: staging ? "1002" : "1001",
    simple: { limit: 5, period: 60 },
  },
]);

// Isolate the harness from .env/.dev.vars files and all real bindings. Only
// local sessions, assets and rate-limit bindings from the build are used.
const root = await mkdtemp(join(tmpdir(), "masrexach-worker-test-"));
const server = createTestHarness({
  root,
  workers: [
    {
      config: {
        name: config.name,
        main: resolve("dist/server", config.main),
        compatibility_date: config.compatibility_date,
        compatibility_flags: config.compatibility_flags,
        rules: config.rules,
        no_bundle: true,
        assets: { ...config.assets, directory: resolve("dist/server", config.assets.directory) },
        kv_namespaces: config.kv_namespaces,
        ratelimits: config.ratelimits,
        vars: {
          RESEND_API_KEY: "",
          CONTACT_TO_EMAIL: "",
          CONTACT_FROM_EMAIL: "",
          TURNSTILE_SECRET: "",
        },
      },
    },
  ],
});

try {
  const { url } = await server.listen();
  const health = await server.fetch("/api/health");
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), {
    status: "ok",
    commit: (process.env.GITHUB_SHA ?? "unknown").slice(0, 7),
  });
  assert.equal(health.headers.get("Cache-Control"), "no-store");
  assert.equal(health.headers.get("X-Robots-Tag"), "noindex");

  // Exercise actual routing, not just the redirect handler. In particular the
  // section root and slashless paths must not require an intermediate hop.
  for (const [path, destination] of [
    ["/portfolio-item/nenufares/", "/catalogo/nenufares/"],
    ["/portfolio-item/311", "/catalogo/fuente-y-canal/"],
    ["/portfolio-item", "/catalogo/"],
    ["/portfolio-item/", "/catalogo/"],
    ["/portfolio-item/unknown", "/catalogo/"],
    ["/portfolio-item/unknown/nested/", "/catalogo/"],
    ["/portfolio-item/unknown/?utm_source=google", "/catalogo/?utm_source=google"],
  ]) {
    const response = await server.fetch(path, { redirect: "manual" });
    assert.equal(response.status, 301, path);
    assert.equal(response.headers.get("Location"), destination, path);
    const target = await server.fetch(destination, { redirect: "manual" });
    assert.equal(target.status, 200, destination);
  }
  for (const path of ["/portfolio-item-spam/", "/missing-page/"]) {
    const response = await server.fetch(path, { redirect: "manual" });
    assert.equal(response.status, 404, path);
  }

  // A missing page answers in the language of its URL; unknown prefixes get Spanish.
  for (const [path, lang, heading, catalogue] of [
    ["/missing-page/", "es", "Página no encontrada", "/catalogo/"],
    ["/ca/missing-page/", "ca", "Pàgina no trobada", "/ca/catalogo/"],
    ["/en/missing-page/", "en", "Page not found", "/en/catalogo/"],
    ["/fr/missing-page/", "es", "Página no encontrada", "/catalogo/"],
    ["/catalogo/unknown/", "es", "Página no encontrada", "/catalogo/"],
    ["/ca/catalogo/unknown/", "ca", "Pàgina no trobada", "/ca/catalogo/"],
    ["/en/catalogo/unknown/", "en", "Page not found", "/en/catalogo/"],
    ["/fr/catalogo/unknown/", "es", "Página no encontrada", "/catalogo/"],
  ]) {
    const response = await server.fetch(path, { redirect: "manual" });
    assert.equal(response.status, 404, path);
    const html = await response.text();
    assert.ok(html.includes(`<html lang="${lang}"`), `wrong language: ${path}`);
    const h1 = html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/)?.[1].trim();
    assert.equal(h1, heading, path);
    const main = html.match(/<main[\s\S]*<\/main>/)?.[0] ?? "";
    assert.ok(main.includes(`href="${catalogue}"`), `wrong catalogue link: ${path}`);
    assert.match(html, /<meta name="robots" content="noindex, nofollow"/, path);
  }

  const { artworks } = await import("../src/data/artworks.ts");
  // All 75 previously published catalogue URLs must reach a real page in one
  // hop. Also exercise slashless requests, HEAD, and query preservation.
  for (const art of artworks) {
    const oldSlug = art.image.replace(/\.jpg$/, "");
    for (const prefix of ["", "/ca", "/en"]) {
      const destination = `${prefix}/catalogo/${art.slug}/`;
      for (const slash of ["", "/"]) {
        for (const method of ["GET", "HEAD"]) {
          const path = `${prefix}/catalogo/${oldSlug}${slash}?utm_source=google`;
          const response = await server.fetch(path, { method, redirect: "manual" });
          assert.equal(response.status, 301, path);
          assert.equal(response.headers.get("Location"), `${destination}?utm_source=google`, path);
        }
      }
      const target = await server.fetch(destination, { redirect: "manual" });
      assert.equal(target.status, 200, destination);
      const html = await target.text();
      assert.ok(html.includes(`/catalogo/${art.slug}/`), `clean URL missing: ${destination}`);
      assert.ok(!html.includes(`/catalogo/${oldSlug}/`), `old URL in page: ${destination}`);
      const canonical = html.match(/<link rel="canonical" href="([^"]+)"/)?.[1];
      if (canonical) assert.equal(new URL(canonical).pathname, destination);
    }
  }
  for (const path of ["/catalogo/99-unknown/", "/fr/catalogo/17-nenufares/"]) {
    const response = await server.fetch(path, { redirect: "manual" });
    assert.equal(response.status, 404, `${path}: ${await response.text()}`);
  }
  if (!staging) {
    const sitemap = await server.fetch("/sitemap-0.xml");
    assert.equal(sitemap.status, 200);
    const xml = await sitemap.text();
    assert.doesNotMatch(xml, /\/catalogo\/\d{2}-/);
    assert.doesNotMatch(xml, /\/portfolio-item\//);
    for (const art of artworks) {
      for (const prefix of ["", "/ca", "/en"]) {
        assert.ok(
          xml.includes(`${prefix}/catalogo/${art.slug}/`),
          `missing sitemap URL: ${art.slug}`,
        );
      }
    }
  }

  for (const path of ["/", "/ca/"]) {
    const page = await server.fetch(path);
    assert.equal(page.headers.get("X-Content-Type-Options"), "nosniff", path);
    assert.equal(page.headers.get("X-Frame-Options"), "DENY", path);
    assert.equal(page.headers.get("Cache-Control"), "public, max-age=3600", path);
    assert.equal(page.headers.get("X-Robots-Tag"), staging ? "noindex, nofollow" : null, path);
  }

  // Assets also match the /* rule. Without a detach line in _headers, Cloudflare
  // joins both values and browsers use the first, one-hour max-age.
  for (const directory of ["_astro", "assets/og"]) {
    const entries = await readdir(join("dist/client", directory), { withFileTypes: true });
    const file = entries.find((entry) => entry.isFile())?.name;
    const path = `/${directory}/${file}`;
    const asset = await server.fetch(path);
    assert.equal(asset.status, 200, path);
    assert.equal(asset.headers.get("Cache-Control"), "public, max-age=31536000, immutable", path);
  }

  async function submit(ip) {
    const response = await server.fetch("/_actions/sendContact", {
      method: "POST",
      headers: { "CF-Connecting-IP": ip, Origin: url.origin },
      body: new URLSearchParams({
        name: "Local integration test",
        email: "nobody@example.com",
        message: "No email should be sent: credentials are deliberately absent.",
        company: "",
        "cf-turnstile-response": "test-token",
      }),
    });
    const body = await response.text();
    return { status: response.status, body };
  }

  // Missing credentials are checked *after* throttling. An allowed request
  // therefore returns 422, not a successful email; the sixth must return 429.
  // All addresses of one IPv6 /64 network count as one client.
  for (const [client, other] of [
    [() => "192.0.2.1", "192.0.2.2"],
    [(attempt) => `2001:db8:1:2::${attempt}`, "2001:db8:1:3::1"],
  ]) {
    for (let attempt = 1; attempt <= 5; attempt++) {
      const result = await submit(client(attempt));
      assert.equal(result.status, 422, `${client(attempt)}, attempt ${attempt}: ${result.body}`);
      assert.match(result.body, /UNPROCESSABLE_CONTENT/);
    }
    const blocked = await submit(client(6));
    assert.equal(blocked.status, 429, `${client(6)}, attempt 6: ${blocked.body}`);
    assert.match(blocked.body, /TOO_MANY_REQUESTS/);

    const otherClient = await submit(other);
    assert.equal(otherClient.status, 422, `${other}: ${otherClient.body}`);
    assert.match(otherClient.body, /UNPROCESSABLE_CONTENT/);
  }

  const hosts = (html, directive) => {
    const policy = html.match(/<meta http-equiv="content-security-policy" content="([^"]*)"/i)?.[1];
    assert.ok(policy, "no content security policy in the page");
    const rule = policy.split(";").find((part) => part.trim().startsWith(`${directive} `));
    return rule?.trim().split(/\s+/) ?? [];
  };
  const turnstile = "https://challenges.cloudflare.com";

  // Limits must match the sendContact schema. Without its script the form cannot
  // send, so the button starts disabled and the email address takes its place.
  for (const path of ["/contacto/", "/ca/contacto/", "/en/contacto/"]) {
    const html = await (await server.fetch(path)).text();
    assert.match(html, /<input[^>]* name="name"[^>]* maxlength="200"/, path);
    assert.match(html, /<input[^>]* name="email"[^>]* maxlength="320"/, path);
    assert.match(html, /<textarea[^>]* name="message"[^>]* maxlength="4000"/, path);
    assert.match(html, /<button[^>]* disabled[^>]* data-contact-submit/, path);
    assert.match(html, /<div[^>]* data-contact-check/, path);
    assert.ok(hosts(html, "script-src").includes("'self'"), path);
    assert.ok(hosts(html, "script-src").includes(turnstile), path);
    assert.deepEqual(hosts(html, "frame-src"), ["frame-src", turnstile], path);
    assert.match(html, /<noscript>.*?href="mailto:masrexach@masrexach\.com".*?<\/noscript>/s, path);
  }

  const home = await (await server.fetch("/")).text();
  assert.ok(hosts(home, "script-src").includes("'self'"));
  assert.ok(!home.includes(turnstile), "only the contact page may load Turnstile");

  // The longest message that the form allows, with line breaks sent as CRLF.
  const longest = `${"a\r\n".repeat(1999)}ab`;
  for (const [message, token, status] of [
    [longest, "test-token", 422],
    [`${longest}c`, "test-token", 400],
    ["A message without a token.", undefined, 400],
  ]) {
    const response = await server.fetch("/_actions/sendContact", {
      method: "POST",
      headers: { "CF-Connecting-IP": "192.0.2.3", Origin: url.origin },
      body: new URLSearchParams({
        name: "Local integration test",
        email: "nobody@example.com",
        message,
        ...(token && { "cf-turnstile-response": token }),
      }),
    });
    assert.equal(response.status, status, await response.text());
  }

  const robots = await (await server.fetch("/robots.txt")).text();
  if (staging) {
    assert.match(robots, /Disallow: \//);
    assert.doesNotMatch(robots, /Sitemap:/);
  } else {
    assert.match(robots, /Sitemap: https:\/\/masrexach\.com\/sitemap-index\.xml/);
    // Run the real smoke CLI against the local Worker, retaining the public
    // origin in argv so sitemap validation checks the actual production SEO.
    await runInNewContext(await readFile("scripts/smoke.mjs", "utf8"), {
      URL,
      console,
      setTimeout,
      process: {
        argv: [
          "node",
          "scripts/smoke.mjs",
          "https://masrexach.com",
          process.env.GITHUB_SHA ?? "unknown",
        ],
        env: {},
        exit: (code) => assert.fail(`smoke exited with ${code}`),
      },
      fetch: (input) => server.fetch(new URL(input).pathname),
    });
  }
  console.log(`Built Worker checks passed (${staging ? "staging" : "production"}).`);
} finally {
  await server.close();
  await rm(root, { recursive: true, force: true });
}
