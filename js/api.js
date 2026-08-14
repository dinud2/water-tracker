/**
 * Supabase RPC client.
 *
 * Every call is a POST to /rest/v1/rpc/<fn>. There is no backend code — these
 * map straight onto the SECURITY DEFINER functions in sql/schema.sql, each of
 * which validates the access token before doing anything.
 *
 * Drinks logged while offline are queued in localStorage and replayed once the
 * connection returns, so a tap in a dead zone is never silently lost.
 */

const QUEUE_KEY = 'hydro.queue';
const TIMEOUT_MS = 12000;

export class ApiError extends Error {
  constructor(message, { status = 0, offline = false, unauthorized = false, endpoint = '' } = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.offline = offline;
    this.unauthorized = unauthorized;
    /** The URL that was actually requested — shown on setup failures. */
    this.endpoint = endpoint;
  }
}

export class Api {
  /** @param {{url: string, key: string, token: string}} cfg */
  constructor(cfg) {
    this.cfg = cfg;
  }

  async rpc(fn, args = {}) {
    const endpoint = `${this.cfg.url}/rest/v1/rpc/${fn}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);

    let res;
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'apikey': this.cfg.key,
          'Authorization': `Bearer ${this.cfg.key}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ tok: this.cfg.token, ...args }),
        signal: controller.signal,
      });
    } catch (err) {
      throw new ApiError(
        err.name === 'AbortError' ? 'Request timed out' : 'Network unavailable',
        { offline: true, endpoint },
      );
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      const detail = await readError(res);
      // Postgres raises SQLSTATE 28000 for a bad token, which PostgREST
      // surfaces as a 4xx with the message in the body. A generic 401 from the
      // gateway means the anon key is wrong instead, so keep them distinct.
      const badToken = /invalid access token/i.test(detail);
      const badKey = /api key/i.test(detail);
      throw new ApiError(
        badToken ? 'Access token rejected'
                 : detail || `Request failed (${res.status})`,
        {
          status: res.status,
          unauthorized: badToken || (!badKey && (res.status === 401 || res.status === 403)),
          endpoint,
        },
      );
    }

    return res.json();
  }

  getToday()                 { return this.rpc('get_today'); }
  getHistory(days = 30)      { return this.rpc('get_history', { days }); }
  getStats()                 { return this.rpc('get_stats'); }
  undoLast()                 { return this.rpc('undo_last'); }

  /** `amountMl = null` tells the server to use the configured bottle size. */
  logDrink(amountMl = null, source = 'web') {
    return this.rpc('log_drink', { amount_ml: amountMl, source });
  }

  updateSettings({ goalMl = null, bottleMl = null } = {}) {
    return this.rpc('update_settings', { goal_ml: goalMl, bottle_ml: bottleMl });
  }

  /** Cheap credential check used by the setup screen. */
  async verify() {
    return this.getToday();
  }

  // ---- offline queue ------------------------------------------------------

  enqueue(amountMl, source) {
    const queue = readQueue();
    queue.push({ amount_ml: amountMl, source, at: Date.now() });
    localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
  }

  queueSize() {
    return readQueue().length;
  }

  /**
   * Replays queued drinks oldest-first. Stops at the first network failure and
   * leaves the remainder queued; drops entries the server rejects outright, so
   * one malformed row can't wedge the queue forever.
   *
   * @returns {Promise<number>} how many were flushed
   */
  async flushQueue() {
    let queue = readQueue();
    if (!queue.length) return 0;

    let flushed = 0;
    while (queue.length) {
      const item = queue[0];
      try {
        await this.rpc('log_drink', {
          amount_ml: item.amount_ml,
          source: item.source,
        });
        flushed++;
      } catch (err) {
        if (err instanceof ApiError && err.offline) break;
        // Server said no — discard rather than retry forever.
      }
      queue = queue.slice(1);
      localStorage.setItem(QUEUE_KEY, JSON.stringify(queue));
    }

    return flushed;
  }
}

function readQueue() {
  try {
    const parsed = JSON.parse(localStorage.getItem(QUEUE_KEY) || '[]');
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function readError(res) {
  try {
    const body = await res.json();
    return body.message || body.hint || body.details || '';
  } catch {
    return '';
  }
}
