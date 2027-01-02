import { send, toast } from './site.js';
const K = window.PublicKeyCredential, able = !!K?.parseCreationOptionsFromJSON;
const field = document.querySelector('input[autocomplete~=webauthn]');
const ask = (url, body = {}) => send(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

async function signIn(next, how = {}) {
  const o = await ask('/sign-in/passkey/options'), got = await navigator.credentials.get({ publicKey: K.parseRequestOptionsFromJSON(o), ...how });
  await ask('/sign-in/passkey', got.toJSON()); if (held) HTMLFormElement.prototype.submit.call(held); else location.href = next || '/';
}
// A form that was sent before it was confirmed waits on this page. The address becomes that of the page it was filled in on, so that "Back" and a reload go there.
const held = document.querySelector('#held'); if (held) history.replaceState(null, '', held.dataset.from);

// ---- a saved passkey, offered by the browser in the email field
let offer, since = 0;
async function offerPasskey() {
  if (!field || !able || !await K.isConditionalMediationAvailable?.()) return;
  offer?.abort(); const mine = offer = new AbortController(); since = Date.now();
  try { await signIn(field.form.elements.next.value, { mediation: 'conditional', signal: mine.signal }); }
  catch (x) { if (offer !== mine || mine.signal.aborted) return; offer = null; if (x.status === 401) { toast(x.message); offerPasskey(); } }
}
// What the server sent for it runs out after five minutes.
const renew = () => { if (offer && !document.hidden && Date.now() - since > 240e3) offerPasskey(); };
if (able) for (const e of document.querySelectorAll('[data-with-passkeys]')) e.hidden = false;
offerPasskey(); setInterval(renew, 15e3); document.addEventListener('visibilitychange', renew);

document.addEventListener('click', async (e) => {
  const b = e.target.closest?.('[data-passkey]'); if (!b) return;
  if (!able) { toast('This browser does not support passkeys.'); return; }
  b.disabled = true;
  try {
    if (b.dataset.passkey === 'add') {
      const o = await ask('/account/security/passkey/options'), made = await navigator.credentials.create({ publicKey: K.parseCreationOptionsFromJSON(o) });
      await ask('/account/security/passkey', made.toJSON()); location.reload();
    } else { offer?.abort(); offer = null; await signIn(b.dataset.next); }  // a browser takes one request at a time
  } catch (x) {
    if (x.status === 403 && b.dataset.passkey === 'add') location.href = `/confirm?next=${encodeURIComponent(location.pathname)}`;
    else if (x.name === 'InvalidStateError') toast('This device already has a passkey here.'); else if (x.name !== 'NotAllowedError' && x.name !== 'AbortError') toast(x.message);
    if (b.dataset.passkey !== 'add') offerPasskey();
  } finally { b.disabled = false; }
});
