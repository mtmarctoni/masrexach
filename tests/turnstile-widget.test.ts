import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SCRIPT_URL = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";

interface Options {
  callback(token: string): void;
  "error-callback"(): unknown;
  "timeout-callback"(): void;
  "unsupported-callback"(): void;
}

const render = vi.fn((_container: unknown, _options: Options) => "widget-1");
const remove = vi.fn();
let scripts: { src: string; remove(): void; emit(name: string): void }[];
let page: { turnstile?: object };
let withTurnstileToken: typeof import("../src/scripts/turnstile").withTurnstileToken;
let loadTurnstile: typeof import("../src/scripts/turnstile").loadTurnstile;

beforeEach(async () => {
  vi.useFakeTimers();
  scripts = [];
  page = {};
  vi.stubGlobal("window", page);
  vi.stubGlobal("document", {
    createElement: () => {
      const listeners: Record<string, () => void> = {};
      return {
        src: "",
        remove: vi.fn(),
        addEventListener: (name: string, handler: () => void) => {
          listeners[name] = handler;
        },
        emit: (name: string) => listeners[name](),
      };
    },
    head: { append: (script: (typeof scripts)[number]) => scripts.push(script) },
  });
  // The module keeps the download between calls, so each test needs its own copy.
  vi.resetModules();
  ({ loadTurnstile, withTurnstileToken } = await import("../src/scripts/turnstile"));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

function container(clientWidth = 600, sitekey: string | undefined = "site-key") {
  return { clientWidth, dataset: { sitekey, language: "es" } } as unknown as HTMLElement;
}

function finishDownload(script = scripts[0]) {
  page.turnstile = { render, remove };
  script.emit("load");
}

/** Starts a check and waits until the widget is in the page. */
async function start(
  send: (token: string) => Promise<unknown> = async () => {},
  element = container(),
) {
  const result = withTurnstileToken(element, send);
  // Tests look at the result later; until then a rejection is not unhandled.
  result.catch(() => {});
  finishDownload();
  await vi.advanceTimersByTimeAsync(0);
  return { result, options: render.mock.calls[0][1] };
}

describe("withTurnstileToken", () => {
  it.each([
    [600, "flexible"],
    [300, "flexible"],
    [299, "compact"],
  ])("renders in a container of %i px with size %s", async (width, size) => {
    const element = container(width);
    await start(undefined, element);
    expect(render).toHaveBeenCalledExactlyOnceWith(element, {
      sitekey: "site-key",
      language: "es",
      action: "contact",
      appearance: "interaction-only",
      theme: "light",
      size,
      retry: "never",
      "response-field": false,
      callback: expect.any(Function),
      "error-callback": expect.any(Function),
      "timeout-callback": expect.any(Function),
      "unsupported-callback": expect.any(Function),
    });
  });

  it("gives the token to send, returns its result, and then removes the widget", async () => {
    const send = vi.fn(async (_token: string) => {
      expect(remove).not.toHaveBeenCalled();
      return "sent";
    });
    const { result, options } = await start(send);
    expect(send).not.toHaveBeenCalled();

    options.callback("token-1");
    await expect(result).resolves.toBe("sent");
    expect(send).toHaveBeenCalledExactlyOnceWith("token-1");
    expect(remove).toHaveBeenCalledExactlyOnceWith("widget-1");
  });

  it("removes the widget when send fails", async () => {
    const { result, options } = await start(async () => {
      throw new Error("send failed");
    });
    options.callback("token-1");
    await expect(result).rejects.toThrow("send failed");
    expect(remove).toHaveBeenCalledExactlyOnceWith("widget-1");
  });

  it.each([
    ["error-callback", true],
    ["timeout-callback", undefined],
    ["unsupported-callback", undefined],
  ] as const)("rejects and removes the widget on %s", async (name, answer) => {
    const send = vi.fn(async () => {});
    const { result, options } = await start(send);
    expect(options[name]()).toBe(answer);
    await expect(result).rejects.toThrow("Turnstile");
    expect(send).not.toHaveBeenCalled();
    expect(remove).toHaveBeenCalledExactlyOnceWith("widget-1");
  });

  it("rejects after 120 seconds without an answer", async () => {
    const { result } = await start();
    await vi.advanceTimersByTimeAsync(119_999);
    expect(remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await expect(result).rejects.toThrow("no answer");
    expect(remove).toHaveBeenCalledExactlyOnceWith("widget-1");
  });

  it("rejects when the download hangs, and renders nothing if it ends later", async () => {
    const result = withTurnstileToken(container(), async () => {});
    const rejected = expect(result).rejects.toThrow("did not load");
    await vi.advanceTimersByTimeAsync(30_000);
    await rejected;

    finishDownload();
    await vi.advanceTimersByTimeAsync(0);
    expect(render).not.toHaveBeenCalled();
  });

  it("rejects when the download fails", async () => {
    const result = withTurnstileToken(container(), async () => {});
    scripts[0].emit("error");
    await expect(result).rejects.toThrow("did not load");
  });

  it("rejects and downloads nothing without a sitekey", async () => {
    await expect(withTurnstileToken(container(600, ""), async () => {})).rejects.toThrow("sitekey");
    expect(scripts).toEqual([]);
  });
});

describe("loadTurnstile", () => {
  it("downloads the script once for two calls", async () => {
    const calls = [loadTurnstile(), loadTurnstile()];
    finishDownload();
    const [first, second] = await Promise.all(calls);
    expect(first).toBe(second);
    await vi.advanceTimersByTimeAsync(30_000);
    await loadTurnstile();
    expect(scripts.map((script) => script.src)).toEqual([SCRIPT_URL]);
    expect(scripts[0].remove).not.toHaveBeenCalled();
  });

  // A blocker can also answer with an empty script: it loads and defines nothing.
  it.each(["error", "load"])("tries again after a download that ends in %s", async (event) => {
    const failed = loadTurnstile();
    scripts[0].emit(event);
    await expect(failed).rejects.toThrow("did not load");
    expect(scripts[0].remove).toHaveBeenCalledOnce();

    const retry = loadTurnstile();
    expect(scripts).toHaveLength(2);
    finishDownload(scripts[1]);
    await expect(retry).resolves.toBe(page.turnstile);
  });

  it("tries again after a download that hangs for 30 seconds", async () => {
    const stuck = loadTurnstile();
    stuck.catch(() => {});
    await vi.advanceTimersByTimeAsync(29_999);
    loadTurnstile().catch(() => {});
    expect(scripts).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(1);
    const retry = loadTurnstile();
    expect(scripts).toHaveLength(2);
    await expect(stuck).rejects.toThrow("did not load");
    expect(scripts[0].remove).toHaveBeenCalledOnce();

    // The old request can still end later. It must not drop the new download.
    scripts[0].emit("error");
    finishDownload(scripts[1]);
    await expect(retry).resolves.toBe(page.turnstile);
    await loadTurnstile();
    expect(scripts).toHaveLength(2);
  });

  // With the same address, the browser would wait for the stuck request again.
  it("uses a new address after each failed download", async () => {
    for (let i = 0; i < 3; i++) {
      loadTurnstile().catch(() => {});
      await vi.advanceTimersByTimeAsync(30_000);
    }
    expect(scripts.map((script) => script.src)).toEqual([
      SCRIPT_URL,
      `${SCRIPT_URL}&_cb=1`,
      `${SCRIPT_URL}&_cb=2`,
    ]);
  });
});
