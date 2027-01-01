import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { verifyTurnstile } from "../src/lib/turnstile";

const check = {
  secret: "turnstile-test-secret",
  token: "visitor-token",
  hostname: "masrexach.com",
  remoteIp: "192.0.2.1",
};
const accepted = { success: true, action: "contact", hostname: "masrexach.com" };
const privateText = JSON.stringify(check);

let fetchSpy: ReturnType<typeof vi.fn>;
let errorLog: ReturnType<typeof vi.spyOn>;

const answer = (body: unknown) => fetchSpy.mockResolvedValue(Response.json(body));

beforeEach(() => {
  fetchSpy = vi.fn();
  vi.stubGlobal("fetch", fetchSpy);
  errorLog = vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("verifyTurnstile", () => {
  it("accepts a token of the contact form on this host", async () => {
    answer(accepted);

    await expect(verifyTurnstile(check)).resolves.toBe(true);

    expect(errorLog).not.toHaveBeenCalled();
  });

  it("posts the secret, the token and the IP address as a form", async () => {
    answer(accepted);
    const timeoutSpy = vi.spyOn(AbortSignal, "timeout");

    await verifyTurnstile(check);

    expect(fetchSpy).toHaveBeenCalledOnce();
    const [url, init] = fetchSpy.mock.calls[0];
    expect(url).toBe("https://challenges.cloudflare.com/turnstile/v0/siteverify");
    expect(init.method).toBe("POST");
    expect(init.body).toBeInstanceOf(URLSearchParams);
    expect(Object.fromEntries(init.body)).toEqual({
      secret: "turnstile-test-secret",
      response: "visitor-token",
      remoteip: "192.0.2.1",
    });
    expect(timeoutSpy).toHaveBeenCalledExactlyOnceWith(10_000);
    expect(init.signal).toBe(timeoutSpy.mock.results[0].value);
  });

  it("leaves the IP address out when there is none", async () => {
    answer(accepted);

    await verifyTurnstile({ ...check, remoteIp: undefined });

    expect(Object.fromEntries(fetchSpy.mock.calls[0][1].body)).toEqual({
      secret: "turnstile-test-secret",
      response: "visitor-token",
    });
  });

  // The failures carry the private values here to prove that they never reach the log.
  it.each([
    [
      "a refused token",
      "timeout-or-duplicate, bad-request",
      () =>
        answer({
          success: false,
          "error-codes": ["timeout-or-duplicate", "bad-request"],
          messages: [privateText],
        }),
    ],
    ["a refusal without a code", "unreadable answer", () => answer({ success: false })],
    ["an empty answer", "unreadable answer", () => answer(null)],
    [
      "another action",
      "wrong action or hostname",
      () => answer({ ...accepted, action: privateText }),
    ],
    ["no action", "wrong action or hostname", () => answer({ ...accepted, action: undefined })],
    [
      "another hostname",
      "wrong action or hostname",
      () => answer({ ...accepted, hostname: "example.com" }),
    ],
    [
      "HTTP 500",
      "HTTP 500",
      () => fetchSpy.mockResolvedValue(Response.json(accepted, { status: 500 })),
    ],
    [
      "an answer that is not JSON",
      "unreadable answer",
      () => fetchSpy.mockResolvedValue(new Response(`<html>${privateText}`)),
    ],
    [
      "a network error",
      "network error",
      () => fetchSpy.mockRejectedValue(new TypeError(privateText)),
    ],
    [
      "a timeout",
      "timeout",
      () => {
        vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort());
        fetchSpy.mockRejectedValue(new DOMException(privateText, "TimeoutError"));
      },
    ],
  ])("refuses %s and logs the reason only", async (_case, reason, fail) => {
    fail();

    await expect(verifyTurnstile(check)).resolves.toBe(false);

    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(errorLog.mock.calls).toEqual([[`Contact check refused: ${reason}`]]);
  });
});
