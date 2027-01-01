import { CONTACT_CHECK_ACTION } from "../data/site";

const SITEVERIFY_ENDPOINT = "https://challenges.cloudflare.com/turnstile/v0/siteverify";
const TIMEOUT_MS = 10_000;

interface SiteverifyAnswer {
  success?: boolean;
  action?: string;
  hostname?: string;
  "error-codes"?: string[];
}

function refuse(reason: string): false {
  // Never log the token, the IP address, the secret or a caught error.
  // biome-ignore lint/suspicious/noConsole: the only trace the owner has of a refused message.
  console.error(`Contact check refused: ${reason}`);
  return false;
}

/** Asks Cloudflare whether the token is valid for the contact form on this host. */
export async function verifyTurnstile(check: {
  secret: string;
  token: string;
  /** Host that served the form. */
  hostname: string;
  remoteIp?: string;
}): Promise<boolean> {
  const body = new URLSearchParams({ secret: check.secret, response: check.token });
  if (check.remoteIp) body.set("remoteip", check.remoteIp);

  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let answer: SiteverifyAnswer | null;
  try {
    const res = await fetch(SITEVERIFY_ENDPOINT, { method: "POST", body, signal });
    if (!res.ok) return refuse(`HTTP ${res.status}`);
    answer = await res.json();
  } catch (error) {
    if (signal.aborted) return refuse("timeout");
    return refuse(error instanceof SyntaxError ? "unreadable answer" : "network error");
  }

  if (answer?.success !== true) {
    const codes = answer?.["error-codes"];
    return refuse(Array.isArray(codes) && codes.length ? codes.join(", ") : "unreadable answer");
  }
  if (answer.action !== CONTACT_CHECK_ACTION || answer.hostname !== check.hostname) {
    return refuse("wrong action or hostname");
  }
  return true;
}
