import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { server } from "../src/actions";

const { ActionError, limit, sendContactNotification, settings, verifyTurnstile } = vi.hoisted(
  () => ({
    ActionError: class extends Error {
      code: string;
      constructor({ code }: { code: string }) {
        super(code);
        this.code = code;
      }
    },
    limit: vi.fn(async () => ({ success: true })),
    sendContactNotification: vi.fn(async () => {}),
    settings: {} as Record<string, string | undefined>,
    verifyTurnstile: vi.fn(async () => true),
  }),
);
vi.mock("astro:actions", () => ({ ActionError, defineAction: (action: unknown) => action }));
vi.mock("astro:env/server", () => ({
  get RESEND_API_KEY() {
    return settings.RESEND_API_KEY;
  },
  get CONTACT_FROM_EMAIL() {
    return settings.CONTACT_FROM_EMAIL;
  },
  get CONTACT_TO_EMAIL() {
    return settings.CONTACT_TO_EMAIL;
  },
  get TURNSTILE_SECRET() {
    return settings.TURNSTILE_SECRET;
  },
}));
vi.mock("cloudflare:workers", () => ({ env: { CONTACT_RATE_LIMITER: { limit } } }));
vi.mock("../src/lib/email", () => ({ sendContactNotification }));
vi.mock("../src/lib/turnstile", () => ({ verifyTurnstile }));

// The mocked defineAction returns its definition, so both parts can run here.
const { input, handler } = server.sendContact as unknown as {
  input: { safeParse(data: unknown): { success: boolean; data?: { message: string } } };
  handler(data: unknown, context: unknown): Promise<unknown>;
};

const form = { name: "Jane Doe", email: "jane@example.com", message: "Is it for sale?" };
const token = { "cf-turnstile-response": "visitor-token" };

function send(fields: object) {
  const parsed = input.safeParse({ ...form, ...token, company: "", ...fields });
  expect(parsed.success).toBe(true);
  return handler(parsed.data, {
    request: new Request("https://example.com/_actions/sendContact/", {
      headers: { "CF-Connecting-IP": "192.0.2.1" },
    }),
  });
}

beforeEach(() => {
  Object.assign(settings, {
    RESEND_API_KEY: "re_test_key",
    CONTACT_FROM_EMAIL: "Site <noreply@example.com>",
    CONTACT_TO_EMAIL: "owner@example.com",
    TURNSTILE_SECRET: "turnstile-test-secret",
  });
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("sendContact", () => {
  it("sends one email, with the owner's settings and the lead", async () => {
    await expect(send({ artwork: "albufera" })).resolves.toEqual({ ok: true });

    expect(sendContactNotification.mock.calls).toEqual([
      [
        {
          apiKey: "re_test_key",
          from: "Site <noreply@example.com>",
          to: "owner@example.com",
        },
        { ...form, artwork: "albufera" },
      ],
    ]);
  });

  it("sends no artwork for a general enquiry", async () => {
    await send({ artwork: "" });

    expect(sendContactNotification).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      ...form,
      artwork: undefined,
    });
  });

  it("accepts and drops the language that older pages send", async () => {
    await send({ lang: "en" });

    expect(sendContactNotification).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
      ...form,
      artwork: undefined,
    });
  });

  it("fails when the email fails", async () => {
    sendContactNotification.mockRejectedValueOnce(new Error("HTTP 422"));
    await expect(send({})).rejects.toThrow("HTTP 422");
  });

  it("asks Cloudflare about the visitor, then sends the email", async () => {
    await send({});

    expect(verifyTurnstile).toHaveBeenCalledExactlyOnceWith({
      secret: "turnstile-test-secret",
      token: "visitor-token",
      hostname: "example.com",
      remoteIp: "192.0.2.1",
    });
    expect(sendContactNotification).toHaveBeenCalledOnce();
    expect(verifyTurnstile).toHaveBeenCalledBefore(sendContactNotification);
  });

  it("sends no email when the check is refused", async () => {
    verifyTurnstile.mockResolvedValueOnce(false);

    await expect(send({})).rejects.toMatchObject({ code: "FORBIDDEN" });

    expect(sendContactNotification).not.toHaveBeenCalled();
  });

  it("does not ask Cloudflare about a sender over the limit", async () => {
    limit.mockResolvedValueOnce({ success: false });

    await expect(send({})).rejects.toMatchObject({ code: "TOO_MANY_REQUESTS" });

    expect(verifyTurnstile).not.toHaveBeenCalled();
    expect(sendContactNotification).not.toHaveBeenCalled();
  });

  it.each(["RESEND_API_KEY", "CONTACT_TO_EMAIL", "CONTACT_FROM_EMAIL", "TURNSTILE_SECRET"])(
    "does not ask Cloudflare when %s is missing",
    async (name) => {
      settings[name] = undefined;

      await expect(send({})).rejects.toMatchObject({ code: "UNPROCESSABLE_CONTENT" });

      expect(verifyTurnstile).not.toHaveBeenCalled();
      expect(sendContactNotification).not.toHaveBeenCalled();
    },
  );

  it("requires a token of 1 to 2048 characters", () => {
    const accepts = (value?: string) =>
      input.safeParse({ ...form, "cf-turnstile-response": value }).success;

    expect(input.safeParse(form).success).toBe(false);
    expect(accepts("")).toBe(false);
    expect(accepts("x".repeat(2049))).toBe(false);
    expect(accepts("x".repeat(2048))).toBe(true);
  });

  it("rejects a filled spam trap", () => {
    expect(input.safeParse({ ...form, ...token, company: "Spam Ltd" }).success).toBe(false);
  });

  it("counts a line break as one character, as the form does", () => {
    // Browsers send each line break of a textarea as CRLF.
    const typed = `${"a\n".repeat(1999)}ab`;
    expect(typed).toHaveLength(4000);
    const sent = (text: string) => ({ ...form, ...token, message: text.replaceAll("\n", "\r\n") });

    expect(input.safeParse(sent(typed)).data?.message).toBe(typed);
    expect(input.safeParse(sent(`${typed}c`)).success).toBe(false);
  });
});
