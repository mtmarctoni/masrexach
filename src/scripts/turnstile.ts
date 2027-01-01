import { CONTACT_CHECK_ACTION } from "../data/site";

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const CHECK_TIMEOUT_MS = 120_000;
/** Turnstile needs this width for its normal layout. */
const FLEXIBLE_MIN_WIDTH = 300;

interface TurnstileOptions {
  sitekey: string;
  language: string | undefined;
  action: string;
  appearance: "interaction-only";
  theme: "light";
  size: "flexible" | "compact";
  retry: "never";
  "response-field": false;
  callback(token: string): void;
  "error-callback"(code?: string): boolean;
  "timeout-callback"(): void;
  "unsupported-callback"(): void;
}

interface TurnstileApi {
  render(container: HTMLElement, options: TurnstileOptions): string | null | undefined;
  remove(widgetId: string): void;
}

let download: Promise<TurnstileApi> | undefined;

/** Downloads Cloudflare's script once. After a failed download, the next call tries again. */
export function loadTurnstile(): Promise<TurnstileApi> {
  download ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = (): void => {
      download = undefined;
      script.remove();
      reject(new Error("Turnstile did not load"));
    };
    script.src = SCRIPT_URL;
    script.async = true;
    script.addEventListener("load", () => {
      const { turnstile } = window as Window & { turnstile?: TurnstileApi };
      // Some blockers answer with an empty script instead of an error.
      if (turnstile) resolve(turnstile);
      else fail();
    });
    script.addEventListener("error", fail);
    document.head.append(script);
  });
  return download;
}

/** Checks the visitor in `container`, passes a fresh token to `send`, and removes the check when `send` ends. */
export async function withTurnstileToken<T>(
  container: HTMLElement,
  send: (token: string) => Promise<T>,
): Promise<T> {
  const { sitekey, language } = container.dataset;
  if (!sitekey) throw new Error("Turnstile has no sitekey");

  let removeWidget: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const token = await new Promise<string>((resolve, reject) => {
      let timedOut = false;
      // Starts before the download, because that can hang too.
      timer = setTimeout(() => {
        timedOut = true;
        reject(new Error("Turnstile gave no answer"));
      }, CHECK_TIMEOUT_MS);

      const check = async (): Promise<void> => {
        const turnstile = await loadTurnstile();
        if (timedOut) return;
        const widgetId = turnstile.render(container, {
          sitekey,
          language,
          action: CONTACT_CHECK_ACTION,
          appearance: "interaction-only",
          theme: "light",
          size: container.clientWidth < FLEXIBLE_MIN_WIDTH ? "compact" : "flexible",
          retry: "never",
          "response-field": false,
          callback: resolve,
          "error-callback": (code) => {
            reject(new Error(`Turnstile failed: ${code}`));
            // Tells Turnstile that the error is handled.
            return true;
          },
          "timeout-callback": () => reject(new Error("Turnstile timed out")),
          "unsupported-callback": () =>
            reject(new Error("Turnstile does not support this browser")),
        });
        if (!widgetId) throw new Error("Turnstile did not render");
        removeWidget = () => turnstile.remove(widgetId);
      };
      check().catch(reject);
    });
    return await send(token);
  } finally {
    clearTimeout(timer);
    removeWidget?.();
  }
}
