import { describe, expect, it } from "vitest";
import { artworks } from "../src/data/artworks";
import { getDict } from "../src/i18n";
import { artworkDescription, artworkPageTitle } from "../src/lib/artwork-seo";

describe("artwork search descriptions", () => {
  it.each([
    ["es", "Tiestos, de Antoni Mas Rexach. Óleo sobre tablilla 18x13 cm. Disponible."],
    ["ca", "Tiestos, d'Antoni Mas Rexach. Oli sobre tabil·la 18x13 cm. Disponible."],
    ["en", "Tiestos, by Antoni Mas Rexach. Oil on board 18x13 cm. Available."],
  ] as const)(
    "introduces the artist naturally in %s without doubled punctuation",
    (locale, text) => {
      expect(artworkDescription({ ...artworks[0], status: "available" }, locale)).toBe(text);
    },
  );

  it.each([
    ["es", { available: "Disponible", sold: "Vendida", nfs: "No disponible" }],
    ["ca", { available: "Disponible", sold: "Venuda", nfs: "No disponible" }],
    ["en", { available: "Available", sold: "Sold", nfs: "Not available" }],
  ] as const)(
    "preserves titles, captions and accurate status throughout %s",
    (locale, statuses) => {
      for (const art of artworks) {
        for (const status of ["available", "sold", "nfs"] as const) {
          const text = artworkDescription({ ...art, status }, locale);
          expect(text).toContain(art.title);
          expect(text).toContain("Antoni Mas Rexach");
          expect(text.split(art.caption[locale])).toHaveLength(2);
          expect(text).toContain(`${statuses[status]}.`);
          expect(text).not.toContain("..");
        }
      }
    },
  );

  it("adds punctuation when a caption has none", () => {
    const art = {
      ...artworks[0],
      status: "sold" as const,
      caption: { ...artworks[0].caption, en: "Oil on board" },
    };
    expect(artworkDescription(art, "en")).toBe(
      "Tiestos, by Antoni Mas Rexach. Oil on board. Sold.",
    );
  });
});

describe("artwork page titles", () => {
  const title = (slug: string, locale: "es" | "ca" | "en") => {
    const art = artworks.find((item) => item.slug === slug);
    if (!art) throw new Error(`Missing artwork: ${slug}`);
    return artworkPageTitle(art, locale);
  };

  it("adds the caption only when two paintings share a name", () => {
    expect(title("orient-cuadrado", "es")).toBe(
      "Orient — Óleo sobre tela 60 x 60 cm — Antoni Mas Rexach",
    );
    expect(title("orient-panoramico", "en")).toBe(
      "Orient — Oil on canvas 100 x 40 cm — Antoni Mas Rexach",
    );
    expect(title("tiestos-acrilico", "ca")).toBe(
      "Tiestos — Acrílic sobre tabil·la 18 x 13 cm — Antoni Mas Rexach",
    );
    expect(title("albufera", "es")).toBe("Albufera — Antoni Mas Rexach");
  });
});

describe("artwork titles", () => {
  it("writes no title in capitals", () => {
    for (const art of artworks) expect(art.title).not.toBe(art.title.toUpperCase());
  });
});

describe("artwork captions", () => {
  it("spells Óleo with the Spanish accent", () => {
    for (const art of artworks) expect(art.caption.es).not.toContain("Òleo");
  });
});

describe("exhibition descriptions", () => {
  it.each(["es", "ca", "en"] as const)("names a documented venue in %s", (locale) => {
    const { description, collective } = getDict(locale).exhibitions;
    expect(description).toContain("Antoni Mas Rexach");
    expect(description).toContain("Casal Solleric");
    expect(collective.some((entry) => entry.includes("Casal Solleric"))).toBe(true);
  });
});
