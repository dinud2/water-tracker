/**
 * All DOM concerns live here. The UI knows nothing about Supabase — it raises
 * intents ('log', 'undo', 'connect', …) that main.js turns into API calls.
 */

const THEME_KEY = 'hydro.theme';
const TILT_KEY = 'hydro.tilt';

export class UI {
  constructor() {
    this.el = {
      setup:       document.getElementById('setup'),
      setupError:  document.getElementById('setup-error'),
      setupSave:   document.getElementById('setup-save'),
      cfgUrl:      document.getElementById('cfg-url'),
      cfgKey:      document.getElementById('cfg-key'),
      cfgToken:    document.getElementById('cfg-token'),

      app:         document.getElementById('app'),
      amount:      document.getElementById('amount'),
      goal:        document.getElementById('goal'),
      bottleSize:  document.getElementById('bottle-size'),
      todayDate:   document.getElementById('today-date'),
      readout:     document.querySelector('.readout'),
      status:      document.getElementById('stage-status'),

      addBottle:   document.getElementById('add-bottle'),
      undo:        document.getElementById('undo'),
      quickHalf:   document.getElementById('quick-half'),

      statStreak:  document.getElementById('stat-streak'),
      statBest:    document.getElementById('stat-best'),
      statAvg:     document.getElementById('stat-avg'),
      statDays:    document.getElementById('stat-days'),
      chartEmpty:  document.getElementById('chart-empty'),

      setGoal:     document.getElementById('set-goal'),
      setBottle:   document.getElementById('set-bottle'),
      saveSettings: document.getElementById('save-settings'),
      tiltToggle:  document.getElementById('tilt-toggle'),
      themeSelect: document.getElementById('theme-select'),
      themeToggle: document.getElementById('theme-toggle'),
      connUrl:     document.getElementById('conn-url'),
      disconnect:  document.getElementById('disconnect'),

      toast:       document.getElementById('toast'),
      banner:      document.getElementById('banner'),
    };

    this.handlers = {};
    this.displayed = 0;        // litres currently shown, for the count-up
    this.countRaf = 0;
    this.toastTimer = 0;
    this.savedSettings = { goalMl: 3600, bottleMl: 1200 };

    this.applyTheme(localStorage.getItem(THEME_KEY) || 'auto');
    this.bind();
  }

  on(event, fn) { (this.handlers[event] ||= []).push(fn); return this; }
  emit(event, payload) { (this.handlers[event] || []).forEach((fn) => fn(payload)); }

  // -- wiring --------------------------------------------------------------

  bind() {
    const { el } = this;

    el.setupSave.addEventListener('click', () => {
      const cfg = {
        url: el.cfgUrl.value,
        key: el.cfgKey.value,
        token: el.cfgToken.value,
      };
      if (!cfg.url || !cfg.key || !cfg.token) {
        return this.setSetupError('All three fields are required.');
      }
      if (!/^https?:\/\//i.test(cfg.url.trim())) {
        return this.setSetupError('The project URL should start with https://');
      }
      this.setSetupError(null);
      el.setupSave.disabled = true;
      el.setupSave.textContent = 'Checking…';
      this.emit('connect', cfg);
    });

    // Enter submits from any setup field.
    for (const input of [el.cfgUrl, el.cfgKey, el.cfgToken]) {
      input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') el.setupSave.click();
      });
    }

    el.addBottle.addEventListener('click', () => this.emit('log', { amountMl: null }));
    el.undo.addEventListener('click', () => this.emit('undo'));

    for (const btn of document.querySelectorAll('.quick[data-ml]')) {
      btn.addEventListener('click', () => {
        this.emit('log', { amountMl: Number(btn.dataset.ml) });
      });
    }

    for (const btn of document.querySelectorAll('.step')) {
      btn.addEventListener('click', () => {
        const out = document.getElementById(btn.dataset.target);
        const step = Number(btn.dataset.step);
        const next = clamp(Number(out.dataset.ml) + step, 100, 10000);
        out.dataset.ml = String(next);
        out.textContent = formatL(next);
        this.refreshSettingsDirty();
      });
    }

    el.saveSettings.addEventListener('click', () => {
      this.emit('saveSettings', {
        goalMl: Number(el.setGoal.dataset.ml),
        bottleMl: Number(el.setBottle.dataset.ml),
      });
    });

    el.disconnect.addEventListener('click', () => {
      if (confirm('Remove the saved credentials from this device? Your data stays in Supabase.')) {
        this.emit('disconnect');
      }
    });

    el.themeToggle.addEventListener('click', () => {
      this.applyTheme(this.effectiveTheme() === 'dark' ? 'light' : 'dark');
      this.emit('theme');
    });
    el.themeSelect.addEventListener('change', () => {
      this.applyTheme(el.themeSelect.value);
      this.emit('theme');
    });

    el.tiltToggle.addEventListener('click', () => this.toggleTilt());

    for (const btn of document.querySelectorAll('[data-goto]')) {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.goto)
          ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    }
  }

  // -- setup screen --------------------------------------------------------

  showSetup(prefill) {
    this.el.setup.hidden = false;
    this.el.app.hidden = true;
    if (prefill) {
      this.el.cfgUrl.value = prefill.url || '';
      this.el.cfgKey.value = prefill.key || '';
      this.el.cfgToken.value = prefill.token || '';
    }
    this.resetSetupButton();
  }

  hideSetup() {
    this.el.setup.hidden = true;
    this.el.app.hidden = false;
  }

  /**
   * @param {string|null} message
   * @param {string} [detail] the URL that was actually requested — printed
   *   underneath so a malformed project URL is obvious without a debugger
   */
  setSetupError(message, detail = '') {
    const el = this.el.setupError;
    el.hidden = !message;
    el.textContent = '';
    if (message) {
      el.append(message);
      if (detail) {
        const line = document.createElement('span');
        line.className = 'setup-error-url';
        line.textContent = detail;
        el.append(line);
      }
      this.resetSetupButton();
    }
  }

  resetSetupButton() {
    this.el.setupSave.disabled = false;
    this.el.setupSave.textContent = 'Connect';
  }

  // -- today ---------------------------------------------------------------

  /** @param {{consumed_ml:number,goal_ml:number,bottle_ml:number,drink_count:number,date:string}} t */
  renderToday(t, { animate = true } = {}) {
    const litres = t.consumed_ml / 1000;
    this.countTo(litres, animate);

    this.el.goal.textContent = (t.goal_ml / 1000).toFixed(1);
    this.el.bottleSize.textContent = trimZero(t.bottle_ml / 1000);
    this.el.undo.disabled = !t.drink_count;

    // "Half" tracks the configured bottle rather than a fixed 600 ml.
    const half = Math.round(t.bottle_ml / 2);
    this.el.quickHalf.dataset.ml = String(half);
    this.el.quickHalf.textContent = half >= 1000 ? `${trimZero(half / 1000)} L` : `${half} ml`;

    if (t.date) {
      const d = new Date(`${t.date}T00:00:00Z`);
      if (!Number.isNaN(d.getTime())) {
        this.el.todayDate.textContent = d.toLocaleDateString(undefined, {
          weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC',
        });
      }
    }

    const pct = Math.round((t.consumed_ml / Math.max(t.goal_ml, 1)) * 100);
    this.el.status.textContent =
      `${litres.toFixed(1)} of ${(t.goal_ml / 1000).toFixed(1)} litres, ${pct}% of goal`;

    // Keep the settings panel in sync unless the user has unsaved edits.
    if (!this.settingsDirty()) {
      this.setSettingsValues(t.goal_ml, t.bottle_ml);
    }
    this.savedSettings = { goalMl: t.goal_ml, bottleMl: t.bottle_ml };
  }

  /** Eased count-up so the number rises with the water rather than snapping. */
  countTo(litres, animate) {
    cancelAnimationFrame(this.countRaf);

    if (!animate || matchMedia('(prefers-reduced-motion: reduce)').matches) {
      this.displayed = litres;
      this.el.amount.textContent = litres.toFixed(1);
      return;
    }

    const from = this.displayed;
    const delta = litres - from;
    if (Math.abs(delta) < 0.005) {
      this.el.amount.textContent = litres.toFixed(1);
      return;
    }

    const duration = 760;
    const start = performance.now();
    const tick = (now) => {
      const p = Math.min((now - start) / duration, 1);
      const eased = 1 - Math.pow(1 - p, 3);
      this.displayed = from + delta * eased;
      this.el.amount.textContent = this.displayed.toFixed(1);
      if (p < 1) this.countRaf = requestAnimationFrame(tick);
    };
    this.countRaf = requestAnimationFrame(tick);
  }

  celebrate() {
    const { readout } = this.el;
    readout.classList.remove('celebrate');
    void readout.offsetWidth;               // restart the animation
    readout.classList.add('celebrate');
  }

  // -- history -------------------------------------------------------------

  renderStats(stats) {
    this.el.statStreak.textContent = stats.current_streak ?? 0;
    this.el.statBest.textContent = stats.best_streak ?? 0;
    this.el.statDays.textContent = stats.days_tracked ?? 0;
    this.el.statAvg.innerHTML =
      `${((stats.avg_ml ?? 0) / 1000).toFixed(1)}<span class="stat-unit">L</span>`;
  }

  setChartEmpty(empty) {
    this.el.chartEmpty.hidden = !empty;
  }

  // -- settings ------------------------------------------------------------

  setSettingsValues(goalMl, bottleMl) {
    this.el.setGoal.dataset.ml = String(goalMl);
    this.el.setGoal.textContent = formatL(goalMl);
    this.el.setBottle.dataset.ml = String(bottleMl);
    this.el.setBottle.textContent = formatL(bottleMl);
    this.refreshSettingsDirty();
  }

  settingsDirty() {
    return Number(this.el.setGoal.dataset.ml) !== this.savedSettings.goalMl ||
           Number(this.el.setBottle.dataset.ml) !== this.savedSettings.bottleMl;
  }

  refreshSettingsDirty() {
    this.el.saveSettings.disabled = !this.settingsDirty();
  }

  setConnectionLabel(url) {
    this.el.connUrl.textContent = url || '—';
  }

  // -- theme ---------------------------------------------------------------

  applyTheme(pref) {
    document.documentElement.dataset.theme = pref;
    localStorage.setItem(THEME_KEY, pref);
    this.el.themeSelect.value = pref;
  }

  effectiveTheme() {
    const pref = document.documentElement.dataset.theme;
    if (pref === 'dark' || pref === 'light') return pref;
    return matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }

  // -- tilt ----------------------------------------------------------------

  tiltEnabled() {
    return localStorage.getItem(TILT_KEY) === 'on';
  }

  setTiltState(on) {
    localStorage.setItem(TILT_KEY, on ? 'on' : 'off');
    this.el.tiltToggle.setAttribute('aria-checked', on ? 'true' : 'false');
    this.emit('tilt', on);
  }

  async toggleTilt() {
    if (this.tiltEnabled()) return this.setTiltState(false);

    // iOS gates motion behind an explicit grant, and requestPermission must be
    // called from inside the gesture that triggered it — hence doing this on
    // the click rather than at startup.
    const needsPermission =
      typeof DeviceOrientationEvent !== 'undefined' &&
      typeof DeviceOrientationEvent.requestPermission === 'function';

    if (needsPermission) {
      try {
        const result = await DeviceOrientationEvent.requestPermission();
        if (result !== 'granted') {
          return this.toast('Motion access denied', 'bad');
        }
      } catch {
        return this.toast('Motion access unavailable', 'bad');
      }
    } else if (typeof DeviceOrientationEvent === 'undefined') {
      return this.toast('No motion sensor on this device', 'bad');
    }

    this.setTiltState(true);
  }

  // -- feedback ------------------------------------------------------------

  toast(message, kind = '') {
    const t = this.el.toast;
    clearTimeout(this.toastTimer);
    t.hidden = false;
    t.className = `toast ${kind}`;
    t.textContent = message;
    requestAnimationFrame(() => t.classList.add('show'));
    this.toastTimer = setTimeout(() => {
      t.classList.remove('show');
      this.toastTimer = setTimeout(() => { t.hidden = true; }, 400);
    }, 2200);
  }

  banner(message) {
    const b = this.el.banner;
    if (!message) {
      b.classList.remove('show');
      setTimeout(() => { b.hidden = true; }, 400);
      return;
    }
    b.hidden = false;
    b.textContent = message;
    requestAnimationFrame(() => b.classList.add('show'));
  }
}

// -- helpers ---------------------------------------------------------------

function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

function formatL(ml) {
  return ml >= 1000 ? `${trimZero(ml / 1000)} L` : `${ml} ml`;
}

/** 1.20 → "1.2", 2.00 → "2" */
function trimZero(n) {
  return String(Number(n.toFixed(2)));
}
