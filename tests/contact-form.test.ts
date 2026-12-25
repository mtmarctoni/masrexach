import { afterEach, describe, expect, it, vi } from "vitest";
import { artworks } from "../src/data/artworks";
import { initContactForm } from "../src/scripts/contact-form";

const { sendContact } = vi.hoisted(() => ({
  sendContact: vi.fn(async (_data: FormData): Promise<{ error?: Error }> => ({})),
}));
vi.mock("astro:actions", () => ({ actions: { sendContact } }));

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
  let submitHandler: (event: { preventDefault(): void }) => Promise<void>;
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
    addEventListener: (_name: string, handler: typeof submitHandler) => {
      submitHandler = handler;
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
  vi.stubGlobal("document", {
    querySelector: (selector: string) =>
      ({
        "[data-contact-form]": form,
        "[data-contact-status]": status,
        "[data-contact-submit]": submitButton,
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
    shownHints,
    fill: (name: string, value: string) => {
      for (const field of fields) if (field.name === name) field.value = value;
    },
    submit: () => submitHandler({ preventDefault: vi.fn() }),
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
