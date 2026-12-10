// Admin only: who may use the app. Adding a person creates their account (or
// lets in someone who already has one in this project); there is no sign-up.
import { account } from '../account.js';
import { backButton, confirmDialog, formatDate, h, toast } from '../ui.js';

/** An easy-to-read temporary password, e.g. "wren-koel-emu-4821". */
function suggestPassword() {
  const words = ['wren', 'koel', 'emu', 'ibis', 'galah', 'swift', 'robin', 'heron', 'finch', 'tern', 'crake', 'pitta', 'noddy', 'egret'];
  const pick = new Uint32Array(4);
  crypto.getRandomValues(pick);
  return `${words[pick[0] % words.length]}-${words[pick[1] % words.length]}-${words[pick[2] % words.length]}-${1000 + (pick[3] % 9000)}`;
}

async function askPassword(title, message) {
  return new Promise((resolve) => {
    const input = h('input.search', { type: 'text', value: suggestPassword(), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'New password' });
    const dialog = h('dialog.sheet.confirm',
      h('h2', title),
      h('p.muted', message),
      input,
      h('div.row.end',
        h('button.btn', { type: 'button', onclick: () => dialog.close('cancel') }, 'Cancel'),
        h('button.btn.primary', { type: 'button', onclick: () => dialog.close('ok') }, 'Set password')));
    dialog.addEventListener('close', () => {
      resolve(dialog.returnValue === 'ok' ? input.value.trim() : null);
      dialog.remove();
    });
    document.body.append(dialog);
    dialog.showModal();
  });
}

export function peopleView(app) {
  const list = h('div');
  const root = h('section.view.people',
    h('header.top', backButton(app, 'settings'), h('h1', 'People')),
    list);
  if (!account.isAdmin) {
    list.append(h('p.empty', 'Only an admin can manage people.'));
    return root;
  }

  const load = async () => {
    list.replaceChildren(h('p.muted', 'Loading…'));
    let people;
    try {
      people = await account.rpc('bird_admin_list_users');
    } catch (err) {
      list.replaceChildren(h('p.notice', err.offline ? 'People can only be managed with a connection.' : `Couldn’t load: ${err.message}`),
        h('button.btn', { type: 'button', onclick: load }, 'Try again'));
      return;
    }
    const members = people.filter((p) => p.is_member);
    const others = people.filter((p) => !p.is_member);
    list.replaceChildren(...[
      h('p.muted', 'Only the people listed here can sign in. Each has their own collection.'),
      addForm(load),
      h('h2', `Can sign in (${members.length})`),
      h('ul.rows', members.map((p) => h('li', memberRow(p, load)))),
      ...(others.length ? [
        h('h2', 'Other accounts in this Supabase project'),
        h('p.muted.small', 'They have an account (for another app, or one you made in the Supabase dashboard) but can’t use the bird collector until you allow them.'),
        h('ul.rows', others.map((p) => h('li', otherRow(p, load)))),
      ] : []),
    ]);
  };
  load();
  return root;
}

function addForm(reload) {
  const email = h('input.search', { type: 'email', placeholder: 'Their email', autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Email of the person to add' });
  const password = h('input.search', { type: 'text', value: suggestPassword(), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false', 'aria-label': 'Temporary password' });
  const button = h('button.btn.primary.wide', { type: 'submit' }, 'Add person');
  const result = h('div');
  const form = h('form.card-list.add-person',
    h('strong', 'Add a person'),
    email,
    h('label.muted.small', 'Temporary password (they can change it in Settings)', password),
    button,
    result);
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const address = email.value.trim();
    if (!address) return toast('Enter their email.');
    button.disabled = true;
    try {
      const added = await account.rpc('bird_admin_add_user', { p_email: address, p_password: password.value.trim() });
      const used = password.value.trim();
      await reload();
      toast(added.created ? `Account created for ${address}.` : `${address} can now sign in.`);
      // The form was rebuilt by reload(); say what to pass on in a dialog that stays.
      const dialog = h('dialog.sheet.confirm',
        h('h2', added.created ? 'Account created' : 'Access allowed'),
        added.created
          ? [h('p', 'Give them these to sign in:'), h('p.credentials', h('span', address), h('strong', used)), h('p.muted.small', 'This password isn’t shown again. They can change it in Settings once signed in.')]
          : h('p', `${address} already had an account in this project, so they sign in with the password they already use.`),
        h('div.row.end', h('button.btn.primary', { type: 'button', onclick: () => dialog.close() }, 'Done')));
      dialog.addEventListener('close', () => dialog.remove());
      document.body.append(dialog);
      dialog.showModal();
    } catch (err) {
      button.disabled = false;
      result.replaceChildren(h('p.notice', err.offline ? 'People can only be added with a connection.' : err.message));
    }
  });
  return form;
}

function memberRow(p, reload) {
  const me = p.user_id === account.user?.id;
  const details = [
    `${p.sightings} sighting${p.sightings === 1 ? '' : 's'}`,
    p.last_sign_in_at ? `last signed in ${formatDate(p.last_sign_in_at, false)}` : 'hasn’t signed in yet',
  ].join(' · ');
  const reset = async () => {
    const password = await askPassword(`New password for ${p.email}`, 'Pass it on to them yourself; they can change it in Settings.');
    if (!password) return;
    try {
      await account.rpc('bird_admin_set_password', { p_user_id: p.user_id, p_password: password });
      toast('Password changed.');
    } catch (err) {
      toast(err.message);
    }
  };
  const remove = async () => {
    const ok = await confirmDialog({
      title: `Remove ${p.email}?`,
      message: 'They won’t be able to sign in to the bird collector. Their sightings are kept in case you add them again.',
      confirm: 'Remove',
    });
    if (!ok) return;
    try {
      await account.rpc('bird_admin_remove_user', { p_user_id: p.user_id });
      toast(`${p.email} removed.`);
      reload();
    } catch (err) {
      toast(err.message);
    }
  };
  return h('div.person',
    h('div.row-text',
      h('strong', p.email, me ? ' (you)' : ''),
      h('span.muted.small', details),
      p.is_admin ? h('span.pill.accent', 'Admin') : null),
    me ? null : h('div.person-actions',
      h('button.btn.small', { type: 'button', onclick: reset }, 'New password'),
      h('button.btn.small.danger', { type: 'button', onclick: remove }, 'Remove')));
}

function otherRow(p, reload) {
  const allow = async () => {
    try {
      await account.rpc('bird_admin_add_user', { p_email: p.email });
      toast(`${p.email} can now sign in.`);
      reload();
    } catch (err) {
      toast(err.message);
    }
  };
  return h('div.person',
    h('div.row-text', h('strong', p.email), h('span.muted.small', 'Not allowed in')),
    h('div.person-actions', h('button.btn.small', { type: 'button', onclick: allow }, 'Allow')));
}
