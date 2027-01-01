import { afterEach, describe, expect, it, vi } from "vitest";
import { server } from "../src/actions";

const { sendContactNotification } = vi.hoisted(() => ({
  sendContactNotification: vi.fn(async () => {}),
}));
vi.mock("astro:actions", () => ({ ActionError: Error, defineAction: (action: unknown) => action }));
vi.mock("astro:env/server", () => ({
  RESEND_API_KEY: "re_test_key",
  CONTACT_FROM_EMAIL: "Site <noreply@example.com>",
  CONTACT_TO_EMAIL: "owner@example.com",
}));
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("../src/lib/email", () => ({ sendContactNotification }));

// The mocked defineAction returns its definition, so both parts can run here.
const { input, handler } = server.sendContact as unknown as {
  input: { safeParse(data: unknown): { success: boolean; data?: { message: string } } };
  handler(data: unknown, context: unknown): Promise<unknown>;
};

const form = { name: "Jane Doe", email: "jane@example.com", message: "Is it for sale?" };

function send(fields: object) {
  const parsed = input.safeParse({ ...form, company: "", ...fields });
  expect(parsed.success).toBe(true);
  return handler(parsed.data, { request: new Request("https://example.com") });
}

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
