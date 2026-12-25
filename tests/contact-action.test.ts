import { afterEach, describe, expect, it, vi } from "vitest";
import { server } from "../src/actions";
import en from "../src/i18n/en";
import es from "../src/i18n/es";

const { sendContactEmails } = vi.hoisted(() => ({ sendContactEmails: vi.fn(async () => {}) }));
vi.mock("astro:actions", () => ({ ActionError: Error, defineAction: (action: unknown) => action }));
vi.mock("astro:env/server", () => ({
  RESEND_API_KEY: "re_test_key",
  CONTACT_FROM_EMAIL: "Site <noreply@example.com>",
  CONTACT_TO_EMAIL: "owner@example.com",
}));
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("../src/lib/email", () => ({ sendContactEmails }));

// The mocked defineAction returns its definition, so both parts can run here.
const { input, handler } = server.sendContact as unknown as {
  input: { safeParse(data: unknown): { success: boolean; data?: { message: string } } };
  handler(data: unknown, context: unknown): Promise<unknown>;
};

const form = { name: "Jane Doe", email: "jane@example.com", message: "Is it for sale?" };

function send(fields: object, locals: object = {}) {
  const parsed = input.safeParse({ ...form, company: "", ...fields });
  expect(parsed.success).toBe(true);
  return handler(parsed.data, { request: new Request("https://example.com"), locals });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("sendContact", () => {
  it("passes the lead and the texts of the visitor's language to the emails", async () => {
    await expect(send({ artwork: "albufera", lang: "en" })).resolves.toEqual({ ok: true });

    const f = en.contact.form;
    expect(sendContactEmails.mock.calls).toEqual([
      [
        {
          apiKey: "re_test_key",
          from: "Site <noreply@example.com>",
          to: "owner@example.com",
        },
        { ...form, artwork: "albufera" },
        {
          subject: f.confirmationSubject,
          heading: f.confirmationHeading,
          greeting: f.confirmationGreeting,
          body: f.confirmationBody,
          artworkLabel: f.confirmationArtworkLabel,
          messageLabel: f.confirmationMessageLabel,
          signature: f.confirmationSignature,
        },
        undefined,
      ],
    ]);
  });

  it("uses Spanish and no artwork for a general enquiry without a language", async () => {
    await send({ artwork: "" });

    expect(sendContactEmails).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      { ...form, artwork: undefined },
      expect.objectContaining({ subject: es.contact.form.confirmationSubject }),
      undefined,
    );
  });

  it("lets the platform finish the confirmation after the response", async () => {
    const cfContext = {
      pending: [] as unknown[],
      waitUntil(promise: unknown) {
        this.pending.push(promise);
      },
    };
    await send({}, { cfContext });

    const [, , , waitUntil] = sendContactEmails.mock.calls[0] as unknown as [
      unknown,
      unknown,
      unknown,
      (promise: unknown) => void,
    ];
    waitUntil("confirmation");
    expect(cfContext.pending).toEqual(["confirmation"]);
  });

  it("fails when the emails fail", async () => {
    sendContactEmails.mockRejectedValueOnce(new Error("HTTP 422"));
    await expect(send({})).rejects.toThrow("HTTP 422");
  });

  it("rejects a filled spam trap", () => {
    expect(input.safeParse({ ...form, company: "Spam Ltd" }).success).toBe(false);
  });

  it("counts a line break as one character, as the form does", () => {
    // Browsers send each line break of a textarea as CRLF.
    const typed = `${"a\n".repeat(1999)}ab`;
    expect(typed).toHaveLength(4000);
    const sent = (text: string) => ({ ...form, message: text.replaceAll("\n", "\r\n") });

    expect(input.safeParse(sent(typed)).data?.message).toBe(typed);
    expect(input.safeParse(sent(`${typed}c`)).success).toBe(false);
  });
});
