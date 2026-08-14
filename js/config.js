/**
 * Credential storage.
 *
 * Nothing is committed to the repo — GitHub Pages needs a public repository,
 * so the Supabase URL, anon key and access token are entered once through the
 * setup screen and kept in localStorage on that device only.
 *
 * Two other ways to seed them, both optional:
 *   - a `#setup?url=…&key=…&token=…` link (handy for a second device)
 *   - an untracked js/config.local.js that sets window.WATER_CONFIG, loaded by
 *     a <script> tag you add yourself for local development
 */

const KEY = 'hydro.config';

/** @typedef {{url: string, key: string, token: string}} Config */

/** @returns {Config|null} */
export function loadConfig() {
  const fromHash = readSetupHash();
  if (fromHash) {
    saveConfig(fromHash);
    // Strip the credentials out of the address bar so they don't linger in
    // history or get shared with a screenshot.
    history.replaceState(null, '', location.pathname + location.search);
    return fromHash;
  }

  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const cfg = normalise(JSON.parse(raw));
      if (isComplete(cfg)) return cfg;
    }
  } catch {
    /* corrupted entry — fall through to the setup screen */
  }

  if (typeof window !== 'undefined' && window.WATER_CONFIG) {
    const cfg = normalise(window.WATER_CONFIG);
    if (isComplete(cfg)) return cfg;
  }

  return null;
}

/** @param {Config} cfg */
export function saveConfig(cfg) {
  localStorage.setItem(KEY, JSON.stringify(normalise(cfg)));
}

export function clearConfig() {
  localStorage.removeItem(KEY);
}

/** @param {Config} cfg */
export function isComplete(cfg) {
  return Boolean(cfg && cfg.url && cfg.key && cfg.token);
}

/** Trims whitespace — pasting from the dashboard drags in newlines. */
export function normaliseConfig(cfg) {
  return normalise(cfg);
}

function normalise(cfg) {
  return {
    url:   normaliseUrl(cfg?.url),
    key:   String(cfg?.key   ?? '').trim(),
    token: String(cfg?.token ?? '').trim(),
  };
}

/**
 * Reduces the project URL to a bare origin.
 *
 * A Supabase project URL is only ever scheme + host, and every RPC path is
 * appended to it. Anything else that comes along with a paste — a trailing
 * slash, the `/rest/v1` suffix shown elsewhere in the dashboard, a copied
 * query string or fragment — would otherwise be concatenated into a malformed
 * request path and rejected by the API gateway.
 */
export function normaliseUrl(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return '';
  try {
    return new URL(value).origin;
  } catch {
    // No scheme, so URL() throws — leave it for the caller to reject.
    return value.replace(/\/+$/, '');
  }
}

/** Reads `#setup?url=…&key=…&token=…` if present. */
function readSetupHash() {
  const hash = location.hash;
  if (!hash.startsWith('#setup?')) return null;
  const params = new URLSearchParams(hash.slice('#setup?'.length));
  const cfg = normalise({
    url:   params.get('url'),
    key:   params.get('key'),
    token: params.get('token'),
  });
  return isComplete(cfg) ? cfg : null;
}

/** Builds the deep link used to provision another device. */
export function setupLink(cfg) {
  const params = new URLSearchParams(cfg);
  return `${location.origin}${location.pathname}#setup?${params}`;
}
