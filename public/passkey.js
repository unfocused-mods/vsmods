import { send, toast } from './site.js';
const K = window.PublicKeyCredential, able = !!K?.parseCreationOptionsFromJSON;
const ask = (url, body = {}) => send(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-passkey]'); if (!b) return;
  if (!able) { toast('This browser does not support passkeys.'); return; }
  b.disabled = true;
  try {
    if (b.dataset.passkey === 'add') {
      const o = await ask('/account/security/passkey/options'), made = await navigator.credentials.create({ publicKey: K.parseCreationOptionsFromJSON(o) });
      await ask('/account/security/passkey', made.toJSON()); location.reload();
    } else {
      const o = await ask('/sign-in/passkey/options'), got = await navigator.credentials.get({ publicKey: K.parseRequestOptionsFromJSON(o) });
      await ask('/sign-in/passkey', got.toJSON()); location.href = b.dataset.next || '/';
    }
  } catch (x) {
    if (x.status === 403 && b.dataset.passkey === 'add') location.href = `/confirm?next=${encodeURIComponent(location.pathname)}`;
    else if (x.name === 'InvalidStateError') toast('This device already has a passkey here.'); else if (x.name !== 'NotAllowedError' && x.name !== 'AbortError') toast(x.message);
  } finally { b.disabled = false; }
});
