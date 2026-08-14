/**
 * Bootstrap and orchestration.
 *
 * Owns the single requestAnimationFrame loop, the polling schedule, and the
 * translation between UI intents and API calls. Nothing else drives the clock.
 */

import { loadConfig, saveConfig, clearConfig, normaliseConfig } from './config.js';
import { Api, ApiError } from './api.js';
import { WaterSim } from './water.js';
import { HistoryChart } from './chart.js';
import { UI } from './ui.js';

const POLL_MS = 60_000;

class App {
  constructor() {
    this.ui = new UI();
    this.water = new WaterSim(document.getElementById('bottle'));
    this.chart = new HistoryChart(document.getElementById('chart'));

    /** @type {Api|null} */
    this.api = null;
    /** @type {object|null} */
    this.today = null;
    this.wasAtGoal = false;
    this.offline = false;
    this.lastFrame = 0;
    this.rafId = 0;
    this.pollTimer = 0;

    this.bindUI();
    this.bindWindow();
    this.startLoop();
    this.connect(loadConfig());
  }

  // -- lifecycle -----------------------------------------------------------

  /**
   * @param {object|null} cfg
   * @param {{fromSetup?: boolean}} opts `fromSetup` means the user just typed
   *   these credentials, so any failure — including a network one — has to be
   *   reported rather than waved through as "offline". Credentials that have
   *   worked before are trusted enough to boot offline.
   */
  async connect(rawCfg, { fromSetup = false } = {}) {
    if (!rawCfg) {
      this.ui.showSetup();
      return;
    }

    // Normalise before the very first request, not just on save: values typed
    // into the setup form used to reach the API verbatim, so a project URL with
    // a stray path or query string could never correct itself.
    const cfg = normaliseConfig(rawCfg);
    const api = new Api(cfg);
    try {
      const today = await api.verify();
      this.api = api;
      saveConfig(cfg);
      this.revealApp(cfg);
      this.enter(today);
      this.setOffline(false);
      this.schedulePoll();
      this.refreshHistory();
      this.flushQueue();
    } catch (err) {
      const offline = err instanceof ApiError && err.offline;

      if (offline && !fromSetup) {
        // Previously-good credentials with no connection: open the app on the
        // last known numbers rather than a setup screen the user can't action.
        this.api = api;
        this.revealApp(cfg);
        const cached = readCachedToday();
        if (cached) this.enter(cached);
        this.setOffline(true);
        this.schedulePoll();
        return;
      }

      this.ui.showSetup(cfg);
      this.ui.setSetupError(
        err instanceof ApiError && err.unauthorized
          ? 'That access token was rejected. Check the value printed at the end of schema.sql.'
          : `Could not reach the project: ${err.message}`,
        err instanceof ApiError ? err.endpoint : '',
      );
    }
  }

  /**
   * Swap the setup screen for the app. Both canvases measure zero while #app is
   * hidden, so they have to be sized here — including on an offline boot with
   * no cached payload, where enter() never runs.
   */
  revealApp(cfg) {
    this.ui.hideSetup();
    this.ui.setConnectionLabel(cfg.url);
    this.water.resize();
    this.chart.resize();
  }

  /** First paint of a today payload — no animation, no goal celebration. */
  enter(today) {
    this.wasAtGoal = today.consumed_ml >= today.goal_ml;
    this.applyToday(today, { animate: false });
    this.water.setGoalReached(this.wasAtGoal);
  }

  bindUI() {
    this.ui.on('connect', (cfg) => this.connect(cfg, { fromSetup: true }));

    this.ui.on('disconnect', () => {
      clearConfig();
      clearTimeout(this.pollTimer);
      this.api = null;
      this.today = null;
      this.water.setTarget(0);
      this.ui.showSetup();
    });

    this.ui.on('log', ({ amountMl }) => this.logDrink(amountMl));
    this.ui.on('undo', () => this.undo());
    this.ui.on('saveSettings', (s) => this.saveSettings(s));

    this.ui.on('theme', () => {
      this.water.setTheme();
      this.chart.draw();
    });

    this.ui.on('tilt', (on) => this.setTilt(on));
    if (this.ui.tiltEnabled()) this.setTilt(true, { silent: true });
    this.ui.el.tiltToggle.setAttribute(
      'aria-checked', this.ui.tiltEnabled() ? 'true' : 'false',
    );
  }

  bindWindow() {
    const onResize = () => { this.water.resize(); this.chart.resize(); };
    window.addEventListener('resize', onResize);
    window.addEventListener('orientationchange', onResize);

    // The chart canvas is inside a flex card whose height settles after layout;
    // a ResizeObserver catches that without a timing guess.
    if (window.ResizeObserver) {
      new ResizeObserver(() => this.chart.resize())
        .observe(document.getElementById('chart'));
      new ResizeObserver(() => this.water.resize())
        .observe(document.getElementById('bottle'));
    }

    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        this.stopLoop();
        clearTimeout(this.pollTimer);
      } else {
        this.startLoop();
        this.refresh();
        this.schedulePoll();
      }
    });

    window.addEventListener('online', () => { this.setOffline(false); this.flushQueue(); });
    window.addEventListener('offline', () => this.setOffline(true));

    if ('serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        // Relative path: GitHub Pages serves this app from a repo subdirectory,
        // so a leading slash would register against the domain root and fail.
        navigator.serviceWorker.register('sw.js').catch(() => {});
      });
    }
  }

  // -- render loop ---------------------------------------------------------

  startLoop() {
    if (this.rafId) return;
    this.lastFrame = performance.now();
    const tick = (now) => {
      const dt = (now - this.lastFrame) / 1000;
      this.lastFrame = now;
      this.water.frame(dt);
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  stopLoop() {
    cancelAnimationFrame(this.rafId);
    this.rafId = 0;
  }

  // -- data ----------------------------------------------------------------

  schedulePoll() {
    clearTimeout(this.pollTimer);
    this.pollTimer = setTimeout(() => {
      this.refresh().finally(() => this.schedulePoll());
    }, POLL_MS);
  }

  async refresh() {
    if (!this.api) return;
    try {
      const today = await this.api.getToday();
      this.setOffline(false);
      // A tap logged on the phone shows up here; animate so it reads as a
      // change rather than a silent jump.
      this.applyToday(today);
    } catch (err) {
      if (err instanceof ApiError && err.offline) this.setOffline(true);
    }
  }

  async refreshHistory() {
    if (!this.api) return;
    try {
      const [history, stats] = await Promise.all([
        this.api.getHistory(30),
        this.api.getStats(),
      ]);
      this.chart.setData(history.days, history.goal_ml);
      this.chart.resize();
      this.ui.renderStats(stats);
      this.ui.setChartEmpty(!stats.days_tracked);
    } catch {
      /* history is non-critical — leave whatever is on screen */
    }
  }

  /** Single funnel for every today-shaped payload from the server. */
  applyToday(today, { animate = true } = {}) {
    this.today = today;
    writeCachedToday(today);
    this.ui.renderToday(today, { animate });
    this.water.setGraduations(today.goal_ml, today.bottle_ml);
    this.water.setTarget(today.consumed_ml / Math.max(today.goal_ml, 1), { animate });

    const atGoal = today.consumed_ml >= today.goal_ml;
    if (atGoal && !this.wasAtGoal) {
      this.water.celebrate();
      this.ui.celebrate();
      this.ui.toast('Goal reached — nice work', 'good');
    } else {
      this.water.setGoalReached(atGoal);
    }
    this.wasAtGoal = atGoal;
  }

  // -- actions -------------------------------------------------------------

  async logDrink(amountMl) {
    if (!this.api) return;

    // Splash first so the tap feels instant; the level follows when the server
    // replies a moment later.
    this.water.splash(amountMl && amountMl < 500 ? 0.55 : 1);

    try {
      const today = await this.api.logDrink(amountMl, 'web');
      this.setOffline(false);
      this.applyToday(today);
      this.refreshHistory();
    } catch (err) {
      if (err instanceof ApiError && err.offline) {
        // Queue it and reflect the change locally so the number doesn't lie
        // about what the user just did.
        const ml = amountMl ?? this.today?.bottle_ml ?? 0;
        this.api.enqueue(amountMl, 'web');
        if (this.today) {
          this.applyToday({ ...this.today, consumed_ml: this.today.consumed_ml + ml,
                            drink_count: this.today.drink_count + 1 });
        }
        this.setOffline(true);
      } else {
        this.ui.toast(err.message, 'bad');
      }
    }
  }

  async undo() {
    if (!this.api) return;
    try {
      const today = await this.api.undoLast();
      this.applyToday(today);
      this.water.setGoalReached(today.consumed_ml >= today.goal_ml);
      this.wasAtGoal = today.consumed_ml >= today.goal_ml;
      this.ui.toast('Removed last drink');
      this.refreshHistory();
    } catch (err) {
      this.ui.toast(err.message, 'bad');
    }
  }

  async saveSettings({ goalMl, bottleMl }) {
    if (!this.api) return;
    try {
      const today = await this.api.updateSettings({ goalMl, bottleMl });
      this.applyToday(today);
      this.ui.setSettingsValues(today.goal_ml, today.bottle_ml);
      this.ui.toast('Settings saved', 'good');
      this.refreshHistory();
    } catch (err) {
      this.ui.toast(err.message, 'bad');
    }
  }

  async flushQueue() {
    if (!this.api || !this.api.queueSize()) return;
    const n = await this.api.flushQueue();
    if (n > 0) {
      this.ui.toast(`Synced ${n} offline ${n === 1 ? 'drink' : 'drinks'}`, 'good');
      this.refresh();
      this.refreshHistory();
    }
  }

  setOffline(offline) {
    if (offline === this.offline) return;
    this.offline = offline;
    const queued = this.api?.queueSize() ?? 0;
    this.ui.banner(
      offline
        ? (queued ? `Offline — ${queued} drink${queued === 1 ? '' : 's'} queued`
                  : 'Offline — changes will sync later')
        : null,
    );
  }

  // -- tilt ----------------------------------------------------------------

  setTilt(on, { silent = false } = {}) {
    if (on && !this.tiltListener) {
      this.tiltListener = (e) => this.water.setTilt(e.gamma);
      window.addEventListener('deviceorientation', this.tiltListener);
      if (!silent) this.ui.toast('Tilt enabled — try swirling the phone', 'good');
    } else if (!on && this.tiltListener) {
      window.removeEventListener('deviceorientation', this.tiltListener);
      this.tiltListener = null;
      this.water.setTilt(null);
    }
  }
}

// -- offline snapshot ------------------------------------------------------

const TODAY_CACHE = 'hydro.today';

function writeCachedToday(today) {
  try {
    localStorage.setItem(TODAY_CACHE, JSON.stringify(today));
  } catch {
    /* private mode / quota — the app works fine without the snapshot */
  }
}

/**
 * Last known today payload, used only to paint something sensible on an
 * offline launch. Discarded if it is from an earlier day, since showing
 * yesterday's total as today's would be worse than showing nothing.
 */
function readCachedToday() {
  try {
    const cached = JSON.parse(localStorage.getItem(TODAY_CACHE) || 'null');
    if (!cached || typeof cached.consumed_ml !== 'number') return null;

    const localDate = new Date().toLocaleDateString('en-CA', {
      timeZone: cached.timezone || undefined,
    });
    return cached.date === localDate ? cached : { ...cached, consumed_ml: 0, drink_count: 0 };
  } catch {
    return null;
  }
}

new App();
