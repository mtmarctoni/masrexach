import { afterEach, describe, expect, it, vi } from "vitest";
import { artworks } from "../src/data/artworks";
import { initContactForm } from "../src/scripts/contact-form";

const { sendContact } = vi.hoisted(() => ({
  sendContact: vi.fn(async (_data: FormData): Promise<{ error?: Error }> => ({})),
}));
vi.mock("astro:actions", () => ({ actions: { sendContact } }));

const { loadTurnstile, withTurnstileToken } = vi.hoisted(() => {
  let checks = 0;
  return {
    loadTurnstile: vi.fn(async () => {}),
    withTurnstileToken: vi.fn(
      async (_container: unknown, send: (token: string) => Promise<unknown>) =>
        send(`token-${++checks}`),
    ),
  };
});
vi.mock("../src/scripts/turnstile", () => ({ loadTurnstile, withTurnstileToken }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const formStrings = JSON.stringify({
  required: "Required",
  invalidEmail: "Invalid address",
  success: "Sent",
  error: "Not sent",
  submit: "Send",
});

function setup(query: string, locale: "es" | "ca" | "en" = "es", contactI18n = formStrings) {
  const artworkInput = { value: "" };
  const artworkBox = { hidden: true };
  const artworkTitle = { textContent: "" };
  const artworkCaption = { textContent: "" };
  const elements: Record<string, object> = {
    "[data-contact-artwork-input]": artworkInput,
    "[data-contact-artwork-box]": artworkBox,
    "[data-contact-artwork-title]": artworkTitle,
    "[data-contact-artwork-caption]": artworkCaption,
  };
  const fields = ["name", "email", "message"].map((name) => ({
    name,
    value: name === "email" ? "visitor@example.com" : "Visitor enquiry",
    hint: "",
    getAttribute: () => name,
    setCustomValidity(text: string) {
      this.hint = text;
    },
    addEventListener: vi.fn(),
  }));
  const shownHints: string[] = [];
  const listeners: Record<string, (event: { preventDefault(): void }) => unknown> = {};
  const form = {
    dataset: {
      contactI18n,
      contactArtworks: JSON.stringify(
        Object.fromEntries(
          artworks.map((art) => [art.slug, { title: art.title, caption: art.caption[locale] }]),
        ),
      ),
      contactArtworkAliases: JSON.stringify({
        "07-albufera": "albufera",
        "02-orient-60x60": "orient-cuadrado",
        "05-orient-100x40": "orient-panoramico",
        "01-tiestos": "tiestos-oleo",
        "16-tiestos-acrilico": "tiestos-acrilico",
      }),
    },
    querySelector: (selector: string) => elements[selector],
    querySelectorAll: () => fields,
    addEventListener: (name: string, handler: (typeof listeners)[string]) => {
      listeners[name] = handler;
    },
    // Like a browser: shows the hint of the first wrong field, if there is one.
    reportValidity: () => {
      const wrong = fields.find((field) => field.hint);
      if (wrong) shownHints.push(`${wrong.name}: ${wrong.hint}`);
      return !wrong;
    },
    reset: () => {
      artworkInput.value = "";
    },
  };
  const colours = new Set<string>();
  const status = {
    textContent: "",
    classList: {
      add: (name: string) => colours.add(name),
      remove: (...names: string[]) => names.forEach((name) => void colours.delete(name)),
    },
  };
  // The page renders the button disabled, until the script starts.
  const submitButton = { textContent: "Send", disabled: true };
  const check = { dataset: { sitekey: "site-key" } };
  vi.stubGlobal("document", {
    querySelector: (selector: string) =>
      ({
        "[data-contact-form]": form,
        "[data-contact-status]": status,
        "[data-contact-submit]": submitButton,
        "[data-contact-check]": check,
      })[selector],
  });
  vi.stubGlobal("window", { location: { search: query } });
  // Node has no browser form element. Capture the real hidden field in the
  // FormData boundary; the initializer and submit handler run unchanged.
  vi.stubGlobal(
    "FormData",
    class extends FormData {
      constructor() {
        super();
        this.set("artwork", artworkInput.value);
      }
    },
  );
  initContactForm();
  return {
    artworkInput,
    artworkBox,
    artworkTitle,
    artworkCaption,
    status,
    colours,
    submitButton,
    check,
    shownHints,
    fill: (name: string, value: string) => {
      for (const field of fields) if (field.name === name) field.value = value;
    },
    focus: () => listeners.focusin({ preventDefault: vi.fn() }),
    submit: async () => {
      await listeners.submit({ preventDefault: vi.fn() });
    },
  };
}

describe("artwork enquiry compatibility", () => {
  it.each(["es", "ca", "en"] as const)("preserves an old enquiry in %s", async (locale) => {
    const form = setup("?obra=07-albufera&utm_source=shared", locale);
    expect(form.artworkBox.hidden).toBe(false);
    expect(form.artworkTitle.textContent).toBe("Albufera");
    expect(form.artworkCaption.textContent).toBe(
      artworks.find((art) => art.id === 7)?.caption[locale],
    );
    expect(form.artworkInput.value).toBe("albufera");
    await form.submit();
    expect(sendContact.mock.calls[0][0].get("artwork")).toBe("albufera");
    expect(form.status.textContent).toBe("Sent");
    expect(form.artworkInput.value).toBe("albufera");
    await form.submit();
    expect(sendContact.mock.calls[1][0].get("artwork")).toBe("albufera");
  });

  it.each([
    ["02-orient-60x60", "orient-cuadrado"],
    ["05-orient-100x40", "orient-panoramico"],
    ["01-tiestos", "tiestos-oleo"],
    ["16-tiestos-acrilico", "tiestos-acrilico"],
    ["albufera", "albufera"],
  ])("resolves %s to %s", (old, canonical) => {
    const form = setup(`?obra=${old}`);
    expect(form.artworkInput.value).toBe(canonical);
    expect(form.artworkBox.hidden).toBe(false);
  });

  it.each(["", "?obra=unknown", "?obra=__proto__", "?obra=constructor"])(
    "does not select a painting for %s",
    (query) => {
      const form = setup(query);
      expect(form.artworkInput.value).toBe("");
      expect(form.artworkBox.hidden).toBe(true);
    },
  );
});

describe("sending", () => {
  it("enables the button once the script handles the form", () => {
    expect(setup("").submitButton.disabled).toBe(false);
  });

  it.each([
    [
      "the server refuses the message",
      () => sendContact.mockResolvedValueOnce({ error: new Error() }),
    ],
    ["the request fails", () => sendContact.mockRejectedValueOnce(new Error())],
  ])("shows a clean success on a retry after %s", async (_case, failOnce) => {
    const form = setup("");
    failOnce();

    await form.submit();
    expect(form.status.textContent).toBe("Not sent");
    expect([...form.colours]).toEqual(["text-red-700"]);
    expect(form.submitButton).toEqual({ textContent: "Send", disabled: false });

    const retry = form.submit();
    expect([...form.colours]).toEqual([]);
    expect(form.submitButton.disabled).toBe(true);
    await retry;
    expect(form.status.textContent).toBe("Sent");
    expect([...form.colours]).toEqual(["text-accent-strong"]);
    expect(form.submitButton).toEqual({ textContent: "Send", disabled: false });
  });

  it.each([
    ["name", "", "name: Required"],
    ["email", "", "email: Invalid address"],
    ["email", "ana@gmail", "email: Invalid address"],
    ["message", "  ", "message: Required"],
  ])("shows a hint and sends nothing when %s is %j", async (name, value, hint) => {
    const form = setup("");
    form.fill(name, value);
    await form.submit();
    expect(form.shownHints).toEqual([hint]);
    expect(withTurnstileToken).not.toHaveBeenCalled();
    expect(sendContact).not.toHaveBeenCalled();

    form.fill(name, name === "email" ? "ana@gmail.com" : "Ana");
    await form.submit();
    expect(form.shownHints).toEqual([hint]);
    expect(sendContact).toHaveBeenCalledOnce();
  });

  it("still sends when the texts of the form are broken", async () => {
    const form = setup("", "es", "{broken");
    await form.submit();
    expect(sendContact).toHaveBeenCalledOnce();
  });
});

describe("visitor check", () => {
  it("sends a different token with each message", async () => {
    const form = setup("");
    await form.submit();
    await form.submit();
    const tokens = sendContact.mock.calls.map(([data]) => data.get("cf-turnstile-response"));
    expect(tokens).toEqual([expect.any(String), expect.any(String)]);
    expect(tokens[0]).not.toBe(tokens[1]);
    expect(withTurnstileToken.mock.calls[0][0]).toBe(form.check);
  });

  it("sends nothing after a failed check, and sends on a second try", async () => {
    const form = setup("");
    withTurnstileToken.mockRejectedValueOnce(new Error());

    await form.submit();
    expect(sendContact).not.toHaveBeenCalled();
    expect(form.status.textContent).toBe("Not sent");
    expect(form.submitButton).toEqual({ textContent: "Send", disabled: false });

    await form.submit();
    expect(sendContact).toHaveBeenCalledOnce();
    expect(form.status.textContent).toBe("Sent");
  });

  it("downloads the script when the visitor enters the form, and ignores a failure", async () => {
    const form = setup("");
    expect(loadTurnstile).not.toHaveBeenCalled();

    loadTurnstile.mockRejectedValueOnce(new Error());
    form.focus();
    expect(loadTurnstile).toHaveBeenCalledOnce();
    await form.submit();
    expect(form.status.textContent).toBe("Sent");
  });

  it("downloads nothing without a sitekey", () => {
    const form = setup("");
    form.check.dataset.sitekey = "";
    form.focus();
    expect(loadTurnstile).not.toHaveBeenCalled();
  });
});
