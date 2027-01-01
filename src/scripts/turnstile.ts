import { CONTACT_CHECK_ACTION } from "../data/site";

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
const DOWNLOAD_TIMEOUT_MS = 30_000;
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
let failedDownloads = 0;

function downloadScript(): Promise<TurnstileApi> {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const fail = (): void => {
      script.remove();
      reject(new Error("Turnstile did not load"));
    };
    // A download that hangs fires no event, and would block every later send.
    const timer = setTimeout(fail, DOWNLOAD_TIMEOUT_MS);
    // With the same address, a browser waits for the stuck download again.
    // `_cb` is the parameter that Cloudflare's script adds when it reloads itself.
    script.src = failedDownloads ? `${SCRIPT_URL}&_cb=${failedDownloads}` : SCRIPT_URL;
    script.async = true;
    script.addEventListener("load", () => {
      clearTimeout(timer);
      const { turnstile } = window as Window & { turnstile?: TurnstileApi };
      // Some blockers answer with an empty script instead of an error.
      if (turnstile) resolve(turnstile);
      else fail();
    });
    script.addEventListener("error", fail);
    document.head.append(script);
  });
}

/** Downloads Cloudflare's script once. After a failed download, the next call tries again. */
export function loadTurnstile(): Promise<TurnstileApi> {
  download ??= downloadScript().catch((error) => {
    download = undefined;
    failedDownloads += 1;
    throw error;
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
    const turnstile = await loadTurnstile();
    const token = await new Promise<string>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error("Turnstile gave no answer")), CHECK_TIMEOUT_MS);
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
        "unsupported-callback": () => reject(new Error("Turnstile does not support this browser")),
      });
      if (!widgetId) throw new Error("Turnstile did not render");
      removeWidget = () => turnstile.remove(widgetId);
    });
    return await send(token);
  } finally {
    clearTimeout(timer);
    removeWidget?.();
  }
}
