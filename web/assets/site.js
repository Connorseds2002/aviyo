// Small behaviours shared by every page. They live in this file, not in the pages, because the Content Security Policy
// (server.js) lets the browser run no inline scripts and no onclick="..." / onsubmit="..." attributes.

// "Are you sure?" before a form marked data-confirm="..." is sent (postButton in web/views.js).
document.addEventListener('submit', (e) => {
  const message = e.target.dataset?.confirm;
  if (message && !confirm(message)) e.preventDefault();
});

// Charged twice: while a form is being sent, a second click or Enter does nothing. The mark lasts 10 seconds: long enough for
// the page to change, short enough that a send which never left can be tried again. A page brought back with Back is unmarked.
// This listener runs after the confirm one above and after the field checks further down, so a form they stop isn't marked.
document.addEventListener('submit', (e) => {
  const form = e.target;
  if (e.defaultPrevented || !(form instanceof HTMLFormElement)) return;
  if (form.dataset.sending) { e.preventDefault(); return; }
  form.dataset.sending = '1';
  const buttons = [...form.querySelectorAll('button:not([type="button"])')];
  for (const button of buttons) button.setAttribute('aria-disabled', 'true');
  setTimeout(() => {
    delete form.dataset.sending;
    for (const button of buttons) button.removeAttribute('aria-disabled');
  }, 10000);
});
window.addEventListener('pageshow', () => {
  for (const form of document.querySelectorAll('form[data-sending]')) delete form.dataset.sending;
  for (const button of document.querySelectorAll('button[aria-disabled="true"]')) button.removeAttribute('aria-disabled');
});

// The current page is marked in the menus (aria-current="page"), so the menus show where you are (style.css).
for (const link of document.querySelectorAll('header nav a[href], nav.sub a[href]')) {
  if (link.origin === location.origin && link.pathname === location.pathname) link.setAttribute('aria-current', 'page'); // same site only: an external link with the same path is not this page
}

// "Go back" links (data-back) on error pages: the previous page, or the home page in their href if there isn't one.
for (const link of document.querySelectorAll('a[data-back]')) {
  link.addEventListener('click', (e) => {
    if (history.length > 1) { e.preventDefault(); history.back(); }
  });
}

// A "Copy" button beside a partner's discount code (/partners). Added here, only where the browser can copy, so no button is
// ever shown that does nothing; without it the code is still plain text that one click selects.
if (navigator.clipboard) {
  for (const code of document.querySelectorAll('code[data-copy]')) {
    const button = Object.assign(document.createElement('button'), { type: 'button', className: 'small alt', textContent: 'Copy' });
    button.addEventListener('click', async () => {
      try {
        await navigator.clipboard.writeText(code.dataset.copy);
        button.textContent = 'Copied';
      } catch {
        getSelection().selectAllChildren(code); // refused (e.g. no permission): the code is selected, Ctrl+C / long-press does the rest
        button.textContent = 'Now copy it';
      }
      setTimeout(() => { button.textContent = 'Copy'; }, 2500);
    });
    code.after(button);
  }
}

// The QR code on the 2FA setup page (web/pages/public/verify.js), drawn by /qrcode.js, which that page loads before this file runs.
const qr = document.getElementById('qr');
if (qr?.dataset.link && typeof qrcode === 'function') {
  const code = qrcode(0, 'M');
  code.addData(qr.dataset.link);
  code.make();
  qr.innerHTML = code.createSvgTag({ cellSize: 4, margin: 16, alt: `QR code to add ${document.documentElement.dataset.va} to your authenticator app` });
}

// Email and password fields on the log in, join, forgot-password and reset forms: checked when the visitor leaves the field,
// with a plain message under it, and again on submit. This only helps people fix typos. The server (core/lib.js isEmail and
// passwordError, web/pages/public/auth.js) runs the same checks and is what actually keeps bad input out.
// Same allowlist as EMAIL_PATTERN in core/lib.js: keep the two in step.
const EMAIL_OK = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;
const fieldProblem = (input) => {
  const v = input.name === 'email' ? input.value.trim() : input.value;
  if (!v) return input.name === 'email' ? 'Enter your email address.' : 'Enter your password.';
  if (input.name === 'email') return v.length <= 254 && EMAIL_OK.test(v) ? '' : 'Enter a valid email address, like name@example.com.';
  if (v.length > 256) return 'Password must be at most 256 characters.';
  if (input.autocomplete === 'new-password' && v.length < 8) return 'Password must be at least 8 characters.';
  return '';
};
const showProblem = (input, message) => {
  let note = document.getElementById(`${input.name}-problem`);
  if (!note && message) {
    note = Object.assign(document.createElement('span'), { id: `${input.name}-problem`, className: 'error field-error' });
    note.setAttribute('role', 'alert');
    input.after(note);
    input.setAttribute('aria-describedby', note.id);
  }
  if (note) note.textContent = message; // textContent, never innerHTML: nothing typed is ever shown as HTML
  if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  input.setCustomValidity(message);
  return !message;
};
for (const form of document.querySelectorAll('form[action="/login"], form[action="/register"], form[action="/forgot"], form[action="/reset"]')) {
  const fields = [...form.querySelectorAll('input[name="email"], input[name="password"]')];
  for (const input of fields) {
    input.addEventListener('blur', () => showProblem(input, fieldProblem(input)));
    // Once flagged, clear the message as soon as the text is fixed, without waiting for the next blur.
    input.addEventListener('input', () => { if (input.hasAttribute('aria-invalid')) showProblem(input, fieldProblem(input)); });
  }
  form.addEventListener('submit', (e) => {
    const ok = fields.map((input) => showProblem(input, fieldProblem(input))).every(Boolean);
    if (!ok) { e.preventDefault(); fields.find((i) => i.hasAttribute('aria-invalid'))?.focus(); }
  }, true);
}
