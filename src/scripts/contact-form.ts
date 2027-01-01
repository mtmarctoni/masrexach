import { actions } from "astro:actions";
import { loadTurnstile, withTurnstileToken } from "./turnstile";

type StatusKind = "sending" | "success" | "error";

interface ContactStrings {
  required: string;
  invalidEmail: string;
  sending: string;
  success: string;
  error: string;
  submit: string;
}

export function initContactForm(): void {
  const form = document.querySelector<HTMLFormElement>("[data-contact-form]");
  const status = document.querySelector<HTMLElement>("[data-contact-status]");
  const submit = document.querySelector<HTMLButtonElement>("[data-contact-submit]");
  const check = document.querySelector<HTMLElement>("[data-contact-check]");
  if (!form || !status || !submit || !check) return;

  let strings: Partial<ContactStrings> = {};
  try {
    strings = JSON.parse(form.dataset.contactI18n ?? "{}") as Partial<ContactStrings>;
  } catch {
    // Malformed texts: the form still sends without them.
  }

  const fields: Record<string, HTMLInputElement | HTMLTextAreaElement> = {};
  form
    .querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("[data-contact-field]")
    .forEach((el) => {
      fields[el.getAttribute("data-contact-field") ?? ""] = el;
    });

  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

  // ?obra=<slug> prefill: resolve the slug against the inline artwork index
  // and surface the work of interest above the form.
  const artworkInput = form.querySelector<HTMLInputElement>("[data-contact-artwork-input]");
  const artworkBox = form.querySelector<HTMLElement>("[data-contact-artwork-box]");
  const artworkTitle = form.querySelector<HTMLElement>("[data-contact-artwork-title]");
  const artworkCaption = form.querySelector<HTMLElement>("[data-contact-artwork-caption]");

  let prefillSlug = "";
  if (artworkInput) {
    try {
      const requestedSlug = new URLSearchParams(window.location.search).get("obra") ?? "";
      const aliases = JSON.parse(form.dataset.contactArtworkAliases ?? "{}") as Record<
        string,
        string
      >;
      const slug = Object.hasOwn(aliases, requestedSlug) ? aliases[requestedSlug] : requestedSlug;
      const index = JSON.parse(form.dataset.contactArtworks ?? "{}") as Record<
        string,
        { title?: string; caption?: string }
      >;
      const entry = slug && Object.hasOwn(index, slug) ? index[slug] : undefined;
      if (slug && entry) {
        prefillSlug = slug;
        artworkInput.value = slug;
        if (artworkBox) {
          artworkBox.hidden = false;
        }
        if (artworkTitle) {
          artworkTitle.textContent = entry.title ?? slug;
        }
        if (artworkCaption) {
          artworkCaption.textContent = entry.caption ?? "";
        }
      }
    } catch {
      // Malformed index or params: the form still works without the prefill.
    }
  }

  const validate = (): boolean => {
    let valid = true;
    const name = fields.name;
    const email = fields.email;
    const message = fields.message;

    if (!name.value.trim()) {
      name.setCustomValidity(strings.required ?? "");
      valid = false;
    } else {
      name.setCustomValidity("");
    }

    if (!email.value.trim() || !emailPattern.test(email.value)) {
      email.setCustomValidity(strings.invalidEmail ?? strings.required ?? "");
      valid = false;
    } else {
      email.setCustomValidity("");
    }

    if (!message.value.trim()) {
      message.setCustomValidity(strings.required ?? "");
      valid = false;
    } else {
      message.setCustomValidity("");
    }

    return valid;
  };

  Object.values(fields).forEach((field) => {
    field.addEventListener("input", () => field.setCustomValidity(""));
  });

  const setStatus = (kind: StatusKind): void => {
    status.classList.remove("text-accent-strong", "text-red-700");
    if (kind === "sending") {
      status.textContent = strings.sending ?? "";
      submit.disabled = true;
      submit.textContent = strings.sending ?? "";
      return;
    }
    if (kind === "success") {
      status.textContent = strings.success ?? "";
      status.classList.add("text-accent-strong");
    } else {
      status.textContent = strings.error ?? "";
      status.classList.add("text-red-700");
    }
    submit.disabled = false;
    submit.textContent = strings.submit ?? "";
  };

  form.addEventListener(
    "focusin",
    () => {
      // Only a head start: a send downloads the script again if this fails.
      if (check.dataset.sitekey) loadTurnstile().catch(() => {});
    },
    { once: true },
  );

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    // Always ask the browser too: only reportValidity() shows the hints.
    const valid = validate();
    if (!form.reportValidity() || !valid) return;
    setStatus("sending");
    try {
      const data = new FormData(form);
      const { error: actionError } = await withTurnstileToken(check, (token) => {
        data.set("cf-turnstile-response", token);
        return actions.sendContact(data);
      });
      if (actionError) throw new Error("send failed");
      setStatus("success");
      form.reset();
      // form.reset() clears the hidden input back to its default; keep the
      // artwork reference so a follow-up message still carries it.
      if (prefillSlug && artworkInput) {
        artworkInput.value = prefillSlug;
      }
    } catch {
      setStatus("error");
    }
  });

  // Rendered disabled: without this script a send ends on an error page.
  submit.disabled = false;
}
