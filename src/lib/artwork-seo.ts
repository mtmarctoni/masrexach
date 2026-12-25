import { type Artwork, artworks } from "../data/artworks";
import { getDict, type Locale, statusLabels } from "../i18n";

function captionWithoutPeriod(art: Artwork, locale: Locale): string {
  return art.caption[locale].trim().replace(/[.!?]+$/, "");
}

/** Page title; paintings that share a name also get their caption. */
export function artworkPageTitle(art: Artwork, locale: Locale): string {
  const shared = artworks.some((other) => other.id !== art.id && other.title === art.title);
  const name = shared ? `${art.title} — ${captionWithoutPeriod(art, locale)}` : art.title;
  return `${name} — Antoni Mas Rexach`;
}

export function artworkDescription(art: Artwork, locale: Locale): string {
  const by = { es: "de Antoni Mas Rexach", ca: "d'Antoni Mas Rexach", en: "by Antoni Mas Rexach" };
  const caption = captionWithoutPeriod(art, locale);
  const status = statusLabels(getDict(locale))[art.status];
  return `${art.title}, ${by[locale]}. ${caption}. ${status}.`;
}
