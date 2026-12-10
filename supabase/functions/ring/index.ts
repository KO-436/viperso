// ViperSo 🐍 ring — Supabase Edge Function.
// A phone calls it with {space}; it sends a push notification to the other phones of that home.
// Web Push (RFC 8291 encryption + RFC 8292 VAPID) done with the built-in Web Crypto: no library.
// Secrets to set in Supabase → Edge Functions → Secrets: VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY.
// (Written in plain JavaScript syntax, so the same code can be tested in a browser.)

const enc = new TextEncoder();
const b64u = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (s.length % 4)) % 4)), (c) => c.charCodeAt(0));
const concat = (...parts) => { const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0)); let o = 0; for (const p of parts) { out.set(p, o); o += p.length; } return out; };

async function hkdf(salt, ikm, info, bytes) {
  const key = await crypto.subtle.importKey('raw', ikm, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, bytes * 8));
}

// RFC 8291: encrypt `payload` for one subscription. `opts` (fixed salt / keys) is only for tests.
async function encryptPayload(payload, p256dh, authSecret, opts = {}) {
  const uaPublic = unb64u(p256dh), auth = unb64u(authSecret);
  const asKeys = opts.asKeys || await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', asKeys.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: 'ECDH', public: uaKey }, asKeys.privateKey, 256));
  const ikm = await hkdf(auth, shared, concat(enc.encode('WebPush: info\0'), uaPublic, asPublic), 32);
  const salt = opts.salt || crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdf(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12);
  const key = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const plain = concat(typeof payload === 'string' ? enc.encode(payload) : payload, new Uint8Array([2]));
  const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, key, plain));
  const rs = opts.rs || 4096;
  const header = concat(salt, new Uint8Array([rs >>> 24, (rs >>> 16) & 255, (rs >>> 8) & 255, rs & 255, asPublic.length]), asPublic);
  return concat(header, cipher);
}

// RFC 8292: "Authorization: vapid t=<signed token>, k=<public key>"
async function vapidHeader(endpoint, publicKey, privateKey, subject) {
  const pub = unb64u(publicKey);
  const jwk = { kty: 'EC', crv: 'P-256', x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), d: privateKey, ext: true };
  const key = await crypto.subtle.importKey('jwk', jwk, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const head = b64u(enc.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const body = b64u(enc.encode(JSON.stringify({ aud: new URL(endpoint).origin, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })));
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, enc.encode(head + '.' + body));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${publicKey}`;
}

async function sendPush(sub, payload, vapid) {
  const body = await encryptPayload(payload, sub.p256dh, sub.auth_key);
  const res = await fetch(sub.endpoint, {
    method: 'POST',
    headers: { Authorization: await vapidHeader(sub.endpoint, vapid.publicKey, vapid.privateKey, vapid.subject),
      'Content-Encoding': 'aes128gcm', 'Content-Type': 'application/octet-stream', TTL: '120', Urgency: 'high' },
    body,
  });
  return res.status;
}

const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
const reply = (status, obj) => new Response(JSON.stringify(obj), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

async function handle(req) {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply(405, { error: 'POST only' });
  const env = (k) => Deno.env.get(k);
  const vapid = { publicKey: env('VAPID_PUBLIC_KEY'), privateKey: env('VAPID_PRIVATE_KEY'), subject: env('VAPID_SUBJECT') || 'https://ko-436.github.io/viperso/' };
  if (!vapid.publicKey || !vapid.privateKey) return reply(500, { error: 'VAPID keys are not set in the Edge Function secrets' });
  const { space } = await req.json().catch(() => ({}));
  if (!space) return reply(400, { error: 'missing space' });

  // Ask the database as the person who rang: it checks they belong to this home.
  const db = (fn, args) => fetch(env('SUPABASE_URL') + '/rest/v1/rpc/' + fn, {
    method: 'POST',
    headers: { apikey: req.headers.get('apikey') || env('SUPABASE_ANON_KEY'), Authorization: req.headers.get('authorization') || '', 'Content-Type': 'application/json' },
    body: JSON.stringify(args),
  });
  const r = await db('ring_targets', { p_space: space });
  const rows = await r.json();
  if (!r.ok) return reply(r.status === 401 ? 401 : 400, { error: rows?.message || 'refused' });

  const from = rows[0]?.from_name || 'Someone';
  const payload = JSON.stringify({ type: 'ring', from, at: Date.now() });
  const reached = new Set(), gone = [];
  await Promise.all(rows.filter((t) => t.endpoint).map(async (t) => {
    try {
      const status = await sendPush(t, payload, vapid);
      if (status === 404 || status === 410) gone.push(t.endpoint);
      else if (status < 300) reached.add(t.member);
      else console.log('push refused', status, new URL(t.endpoint).host);
    } catch (e) { console.log('push failed', String(e)); }
  }));
  if (gone.length) await db('drop_push_subs', { p_endpoints: gone });
  const everyone = [...new Set(rows.map((t) => t.member))];
  return reply(200, { reached: [...reached], notReached: everyone.filter((m) => !reached.has(m)) });
}

if (typeof Deno !== 'undefined') Deno.serve(handle);
