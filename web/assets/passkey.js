// Passkey buttons: "Add a passkey" (dashboard) and "Log in with a passkey" (login page). Server side: api/passkeys.js.
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const bytes = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const errorBox = document.getElementById('passkey-error');

async function post(url, body = {}) {
  const res = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Something went wrong. Try again.');
  return data;
}

// Runs a passkey step; shows the problem in plain words instead of failing silently.
function button(id, run) {
  const el = document.getElementById(id);
  if (!el) return;
  if (!window.PublicKeyCredential) { el.hidden = true; return; } // browser without passkeys: hide the button
  el.addEventListener('click', async () => {
    errorBox.textContent = '';
    el.disabled = true;
    try {
      await run();
    } catch (e) {
      // NotAllowedError = the pilot cancelled or the prompt timed out
      errorBox.textContent = e.name === 'NotAllowedError' ? 'Cancelled. Press the button to try again.' : e.message;
    } finally { el.disabled = false; }
  });
}

button('add-passkey', async () => {
  const o = await post('/api/passkey/add-options');
  const cred = await navigator.credentials.create({ publicKey: {
    challenge: bytes(o.challenge), rp: { id: o.rpId, name: o.rpName },
    user: { id: bytes(o.userId), name: o.name, displayName: o.displayName },
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -8 }, { type: 'public-key', alg: -257 }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    excludeCredentials: o.exclude.map((id) => ({ type: 'public-key', id: bytes(id) })),
  } });
  const r = cred.response;
  if (!r.getPublicKey()) throw new Error('This browser is too old for passkeys here. Update it, or use another browser.');
  await post('/api/passkey/add', {
    id: cred.id, clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.getAuthenticatorData()),
    publicKey: b64(r.getPublicKey()), alg: r.getPublicKeyAlgorithm(), name: document.getElementById('passkey-name').value,
  });
  location.reload();
});

button('passkey-login', async () => {
  const o = await post('/api/passkey/login-options');
  const cred = await navigator.credentials.get({ publicKey: { challenge: bytes(o.challenge), rpId: o.rpId, userVerification: 'required' } });
  const r = cred.response;
  await post('/api/passkey/login', {
    id: cred.id, clientDataJSON: b64(r.clientDataJSON), authenticatorData: b64(r.authenticatorData), signature: b64(r.signature),
  });
  location.href = '/dashboard';
});
