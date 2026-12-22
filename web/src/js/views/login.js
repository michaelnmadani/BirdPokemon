// Sign in. There is no sign-up: people are added by whoever runs the collection.
import { AccountError, account } from '../account.js';
import { galah, nest } from '../motion.js';
import { h } from '../ui.js';

const NOTICE = 'account.notice';

/** A message for the next time the sign-in screen shows (e.g. after being signed out). */
export function leaveNotice(message) {
  try {
    sessionStorage.setItem(NOTICE, message);
  } catch {
    // No storage: the screen just shows without it.
  }
}

function takeNotice() {
  try {
    const message = sessionStorage.getItem(NOTICE);
    sessionStorage.removeItem(NOTICE);
    return message;
  } catch {
    return null;
  }
}

/** Renders the sign-in screen into `main`; resolves once someone has signed in. */
export function signInFirst(main, tabbar) {
  return new Promise((resolve) => {
    const email = h('input.search', {
      type: 'email', name: 'email', autocomplete: 'username', autocapitalize: 'off', spellcheck: 'false', required: true, 'aria-label': 'Email',
    });
    const password = h('input.search', { type: 'password', name: 'password', autocomplete: 'current-password', required: true, 'aria-label': 'Password' });
    const show = h('button.link.small', { type: 'button' }, 'Show password');
    show.addEventListener('click', () => {
      const hidden = password.type === 'password';
      password.type = hidden ? 'text' : 'password';
      show.textContent = hidden ? 'Hide password' : 'Show password';
    });
    const notice = takeNotice();
    const error = h('p.notice.login-error', { role: 'alert', hidden: !notice }, notice ?? '');
    const button = h('button.btn.primary.wide', { type: 'submit' }, 'Sign in');
    const form = h('form.form.login-form',
      h('label.field', h('span.label', 'Email'), email),
      h('label.field', h('span.label', 'Password'), password, show),
      error,
      button);
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      button.disabled = true;
      button.textContent = 'Signing in…';
      error.hidden = true;
      try {
        await account.signIn(email.value, password.value);
        tabbar.hidden = false;
        resolve();
      } catch (err) {
        error.textContent = err instanceof AccountError ? err.message : `Couldn’t sign in: ${err.message}`;
        error.hidden = false;
        button.disabled = false;
        button.textContent = 'Sign in';
      }
    });
    tabbar.hidden = true;
    main.replaceChildren(h('section.view.login',
      h('div.scene.login-scene',
        nest(galah()),
        h('h1', 'Down Under Bird Collector'),
        h('p', 'Sign in to open your collection.')),
      form,
      h('p.muted.small', 'No account? Ask the person who runs this collection to add you — there’s no sign-up.')));
    document.title = 'Sign in · Down Under Bird Collector';
    email.focus();
  });
}
