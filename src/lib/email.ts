const RESEND_ENDPOINT = "https://api.resend.com/emails";

const MAX_ATTEMPTS = 2;
const RETRY_BASE_MS = 300;
const ATTEMPT_TIMEOUT_MS = 10_000;

export interface ContactLead {
  name: string;
  email: string;
  message: string;
  artwork?: string;
}

export interface EmailConfig {
  apiKey: string;
  from: string;
  to: string;
}

interface EmailPayload {
  from: string;
  to: string[];
  reply_to?: string[];
  subject: string;
  text: string;
  html: string;
}

const esc = (s: string) =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

// Subjects are a single header line. Zod trims the ends but leaves interior
// newlines, so collapse them before interpolating user input into a subject.
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();

const paragraphs = (text: string) =>
  text
    .split("\n")
    .map((line) => `<p style="margin:12px 0 0">${esc(line) || "&nbsp;"}</p>`)
    .join("\n");

async function sendEmail(config: EmailConfig, payload: EmailPayload): Promise<void> {
  const body = JSON.stringify(payload);
  // Resend may accept an email and still answer 5xx, or lose the connection.
  // With the same key on each attempt it does not send that email twice.
  const idempotencyKey = crypto.randomUUID();
  let reason = "";

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    const signal = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
    try {
      const res = await fetch(RESEND_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
          "Idempotency-Key": idempotencyKey,
        },
        body,
        signal,
      });

      if (res.ok) return;

      // A 409 on the retry means that Resend still works on the first attempt.
      // The outcome is unknown, so it counts as a failure: a second message
      // from the visitor is better than a lost one.
      reason = `HTTP ${res.status}`;
      if (res.status !== 429 && res.status < 500) break;
    } catch {
      reason = signal.aborted ? "timeout" : "network error";
    }

    if (attempt < MAX_ATTEMPTS) {
      await new Promise((r) => setTimeout(r, RETRY_BASE_MS * attempt));
    }
  }

  // Never log the payload, a key or the caught error: they can hold private data.
  // biome-ignore lint/suspicious/noConsole: the only trace the owner has of a failed email.
  console.error(`Contact email failed: ${reason}`);
  throw new Error(`Resend request failed: ${reason}`);
}

/** Sends the message to the site owner. Replying goes straight to the sender. */
export function sendContactNotification(config: EmailConfig, lead: ContactLead): Promise<void> {
  const artworkLine = lead.artwork ? `\nObra: ${lead.artwork}\n\n` : "";
  const artworkHtml = lead.artwork
    ? `<p style="margin:12px 0 0"><strong>Obra:</strong> ${esc(lead.artwork)}</p>`
    : "";
  const subject = lead.artwork
    ? `Consulta obra ${oneLine(lead.artwork)} — ${oneLine(lead.name)} — masrexach.com`
    : `Mensaje de ${oneLine(lead.name)} — masrexach.com`;
  const text = `${lead.name} (${lead.email})\n\n${artworkLine}${lead.message}`;
  const html = [
    `<h2 style="font-size:14px;color:#333;margin:0 0 8px">Nuevo mensaje de contacto</h2>`,
    `<p style="margin:4px 0"><strong>Nombre:</strong> ${esc(lead.name)}</p>`,
    `<p style="margin:4px 0"><strong>Email:</strong> <a href="mailto:${esc(lead.email)}">${esc(lead.email)}</a></p>`,
    artworkHtml,
    paragraphs(lead.message),
  ]
    .filter(Boolean)
    .join("\n");

  return sendEmail(config, {
    from: config.from,
    to: [config.to],
    reply_to: [lead.email],
    subject,
    text,
    html,
  });
}
