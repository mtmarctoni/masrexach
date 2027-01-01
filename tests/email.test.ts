import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ContactLead, sendContactNotification } from "../src/lib/email";

const config = {
  apiKey: "re_test_key",
  from: "Site <noreply@example.com>",
  to: "owner@example.com",
};

const lead: ContactLead = {
  name: "Jane Doe",
  email: "jane@example.com",
  message: "I am interested in a painting.",
};

let fetchSpy: ReturnType<typeof vi.fn>;
let errorLog: ReturnType<typeof vi.spyOn>;

const bodyOf = (call: number) => JSON.parse(fetchSpy.mock.calls[call][1].body);
const keyOf = (call: number) => fetchSpy.mock.calls[call][1].headers["Idempotency-Key"];

beforeEach(() => {
  fetchSpy = vi.fn().mockResolvedValue({ ok: true, status: 200 });
  vi.stubGlobal("fetch", fetchSpy);
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("sendContactNotification", () => {
  it("sends the owner notification with correct payload", async () => {
    await sendContactNotification(config, lead);

    expect(fetchSpy).toHaveBeenCalledOnce();
    const body = bodyOf(0);

    expect(body.from).toBe("Site <noreply@example.com>");
    expect(body.to).toEqual(["owner@example.com"]);
    expect(body.reply_to).toEqual(["jane@example.com"]);
    expect(body.subject).toBe("Mensaje de Jane Doe — masrexach.com");
    expect(body.text).toContain("jane@example.com");
    expect(body.text).toContain("I am interested in a painting.");
    expect(body.html).toContain("Jane Doe");
  });

  it("includes artwork reference in subject and body", async () => {
    await sendContactNotification(config, { ...lead, artwork: "07-albufera" });

    const body = bodyOf(0);

    expect(body.subject).toContain("07-albufera");
    expect(body.text).toContain("Obra: 07-albufera");
    expect(body.html).toContain("07-albufera");
  });

  it("collapses newlines in user input before it reaches the subject", async () => {
    await sendContactNotification(config, {
      ...lead,
      name: "Jane\r\nBcc: victim@example.com",
    });

    const body = bodyOf(0);

    expect(body.subject).not.toMatch(/[\r\n]/);
    expect(body.subject).toBe("Mensaje de Jane Bcc: victim@example.com — masrexach.com");
  });

  it("escapes HTML-significant characters in the lead, including quotes", async () => {
    await sendContactNotification(config, {
      ...lead,
      name: "<script>alert(1)</script>",
      message: 'He said "hello" & left',
    });

    const body = bodyOf(0);

    expect(body.html).not.toContain("<script>");
    expect(body.html).toContain("&lt;script&gt;");
    expect(body.html).toContain("&quot;hello&quot;");
    expect(body.html).toContain("&amp;");
  });

  it("retries once on 5xx then succeeds", async () => {
    fetchSpy
      .mockResolvedValueOnce({ ok: false, status: 502 })
      .mockResolvedValueOnce({ ok: true, status: 200 });

    await sendContactNotification(config, lead);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("retries once on 429 then succeeds", async () => {
    fetchSpy
      .mockResolvedValueOnce({ ok: false, status: 429 })
      .mockResolvedValueOnce({ ok: true, status: 200 });

    await sendContactNotification(config, lead);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("does not retry on 4xx (non-429)", async () => {
    fetchSpy.mockResolvedValueOnce({ ok: false, status: 422 });

    await expect(sendContactNotification(config, lead)).rejects.toThrow("422");
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it("stops after the second attempt without sleeping again", async () => {
    fetchSpy.mockResolvedValue({ ok: false, status: 502 });
    const sleepSpy = vi.spyOn(globalThis, "setTimeout");

    await expect(sendContactNotification(config, lead)).rejects.toThrow("502");

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    // One backoff between the two attempts, none after the last failure.
    expect(sleepSpy).toHaveBeenCalledTimes(1);
  });

  it("retries once on a network error then succeeds", async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError("connection reset"));

    await sendContactNotification(config, lead);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("gives up after a second network error", async () => {
    fetchSpy.mockRejectedValue(new TypeError("connection reset"));

    await expect(sendContactNotification(config, lead)).rejects.toThrow(
      "Resend request failed: network error",
    );
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it("gives each attempt its own time limit and retries a stalled one", async () => {
    const limits: AbortController[] = [];
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout").mockImplementation(() => {
      const limit = new AbortController();
      limits.push(limit);
      return limit.signal;
    });
    // The first request never answers: only its own signal can end it.
    fetchSpy.mockImplementationOnce(
      (_url: string, { signal }: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
          limits[0].abort(new DOMException("timed out", "TimeoutError"));
        }),
    );

    await sendContactNotification(config, lead);

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(timeoutSpy.mock.calls).toEqual([[10_000], [10_000]]);
    expect(fetchSpy.mock.calls[1][1].signal).toBe(limits[1].signal);
    expect(limits[1].signal.aborted).toBe(false);
  });

  it("reuses one idempotency key for every attempt of the same email", async () => {
    fetchSpy.mockResolvedValueOnce({ ok: false, status: 502 });

    await sendContactNotification(config, lead);

    expect(keyOf(0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(1)).toBe(keyOf(0));
  });
});

describe("failure log", () => {
  const timedOut = () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
    fetchSpy.mockRejectedValue(new DOMException("timed out", "TimeoutError"));
  };

  // Error texts carry the lead here to prove that they never reach the log.
  it.each([
    ["HTTP 422", () => fetchSpy.mockResolvedValue({ ok: false, status: 422 })],
    ["network error", () => fetchSpy.mockRejectedValue(new TypeError(JSON.stringify(lead)))],
    ["timeout", timedOut],
  ])("records a failed email as %s only", async (reason, fail) => {
    fail();

    await expect(sendContactNotification(config, lead)).rejects.toThrow();

    expect(errorLog.mock.calls).toEqual([[`Contact email failed: ${reason}`]]);
  });

  it("stays silent when a retry succeeds", async () => {
    fetchSpy.mockResolvedValueOnce({ ok: false, status: 502 });

    await sendContactNotification(config, lead);

    expect(errorLog).not.toHaveBeenCalled();
  });
});
