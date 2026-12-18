// Hashing, tokens and rate limits.
//
// The Workers free plan gives each request about 10 ms of CPU, so hashing is
// chosen to fit:
//   passwords   PBKDF2-SHA256, 100,000 rounds (the most Workers' WebCrypto
//               allows). Sign-ins are rare, so the occasional overrun is fine.
//   PINs        HMAC-SHA256 keyed with PIN_PEPPER, a secret that never touches
//               the database. A 4-digit PIN is protected by the lockout, not by
//               slow hashing; the pepper means a copied database alone can't
//               reveal PINs.
//   tokens      SHA-256. Sign-in, headset, invite and pairing tokens are long
//               and random, so a fast hash is the right one.

const enc = new TextEncoder();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromHex = (s) => new Uint8Array(s.match(/.{2}/g).map((h) => parseInt(h, 16)));

export async function sha(value) {
  return hex(await crypto.subtle.digest('SHA-256', enc.encode(String(value))));
}

export function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export function randomToken(bytes = 32) {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

// Uniform integer in [0, n) without modulo bias.
export function randomBelow(n) {
  const limit = Math.floor(0x100000000 / n) * n;
  const buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= limit);
  return buf[0] % n;
}

export const newId = () => crypto.randomUUID().replace(/-/g, '').slice(0, 16);

// ---- passwords --------------------------------------------------------------

const PBKDF2_ROUNDS = 100_000;

async function pbkdf2(password, salt, rounds) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return hex(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: rounds }, key, 256));
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2-sha256$${PBKDF2_ROUNDS}$${hex(salt)}$${await pbkdf2(password, salt, PBKDF2_ROUNDS)}`;
}

export async function checkPassword(password, stored) {
  try {
    const [scheme, rounds, salt, digest] = String(stored).split('$');
    if (scheme !== 'pbkdf2-sha256') return false;
    return safeEqual(await pbkdf2(password, fromHex(salt), Number(rounds)), digest);
  } catch {
    return false;
  }
}

// ---- PINs -------------------------------------------------------------------

async function hmac(secret, message) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(message)));
}

export async function hashPin(pepper, pin, salt = null) {
  salt = salt || hex(crypto.getRandomValues(new Uint8Array(16)));
  return `hmac$${salt}$${await hmac(pepper, `${salt}:${pin}`)}`;
}

export async function checkPin(pepper, pin, stored) {
  try {
    const [, salt, digest] = String(stored).split('$');
    return safeEqual((await hashPin(pepper, pin, salt)).split('$')[2], digest);
  } catch {
    return false;
  }
}

export const newPin = () => String(randomBelow(10_000)).padStart(4, '0');

// ---- pairing codes ----------------------------------------------------------

// Avoids characters that are easy to misread on a headset (0/O, 1/I/L).
const PAIRING_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const PAIRING_LENGTH = 8;
export const newPairingCode = () =>
  Array.from({ length: PAIRING_LENGTH }, () => PAIRING_ALPHABET[randomBelow(PAIRING_ALPHABET.length)]).join('');
export const normalizePairingCode = (code) => String(code).toUpperCase().replace(/[^A-Z0-9]/g, '');

// ---- rate limits --------------------------------------------------------------

// At most `limit` attempts per key in a sliding `windowS` seconds, kept in D1
// because a Worker has no memory between requests.
export const LIMITS = {
  login: [8, 300],     // per email and per address
  pairing: [10, 300],  // per address
  pin: [20, 300],      // per headset, on top of the per-learner lockout
  ask: [60, 300],      // per headset: each question is a paid AI call; voice mode also speaks at step starts
};

export async function rateHit(DB, kind, key) {
  const [limit, windowS] = LIMITS[kind];
  const now = Math.floor(Date.now() / 1000);
  const k = `${kind}:${key}`;
  const [, counted] = await DB.batch([
    DB.prepare('DELETE FROM rate_hits WHERE key = ? AND at <= ?').bind(k, now - windowS),
    DB.prepare('SELECT COUNT(*) AS n FROM rate_hits WHERE key = ?').bind(k),
  ]);
  if (counted.results[0].n >= limit) return false;
  await DB.prepare('INSERT INTO rate_hits (key, at) VALUES (?, ?)').bind(k, now).run();
  return true;
}
