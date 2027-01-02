import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { artworks } from "../src/data/artworks";
import { getDict } from "../src/i18n";

describe.runIf(process.env.THUMBNAIL_VERIFY_BUILD === "1")("built homepage hero", () => {
  it.each(["es", "ca", "en"] as const)("identifies the featured painting in %s", async (locale) => {
    const artwork = artworks.find((art) => art.id === 7);
    expect(artwork).toBeDefined();
    const prefix = locale === "es" ? "" : `${locale}/`;
    const html = await readFile(`dist/client/${prefix}index.html`, "utf8");
    const caption = html.match(/<figcaption\b[^>]*>([\s\S]*?)<\/figcaption>/)?.[1] ?? "";
    expect(caption).toContain(artwork?.title);
    expect(caption).toContain(artwork?.caption[locale]);
    const image = html.match(/<img\s[^>]*>/)?.[0] ?? "";
    expect(image).toContain(`alt="${artwork?.title} — ${artwork?.caption[locale]}"`);
  });
});

describe.runIf(process.env.THUMBNAIL_VERIFY_BUILD === "1")("built language menu", () => {
  it.each(["es", "ca", "en"] as const)("names every language in full in %s", async (locale) => {
    const prefix = locale === "es" ? "" : `${locale}/`;
    const html = await readFile(`dist/client/${prefix}index.html`, "utf8");
    const label = getDict(locale).a11y.langSwitcher;
    const menu = html.match(new RegExp(`<nav aria-label="${label}"[\\s\\S]*?</nav>`))?.[0] ?? "";
    for (const name of ["Español", "Català", "English"]) {
      expect(menu).toContain(`<span class="sr-only">${name}</span>`);
    }
  });
});
