/**
 * Canvas water simulation.
 *
 * The surface is a superposition of four sine waves whose frequencies are
 * mutually irrational, so the crest pattern never visibly repeats. The fill
 * level is driven by an underdamped spring, which is what gives the overshoot
 * and settle when a drink is logged; the same event injects wave energy that
 * decays away over a couple of seconds.
 *
 * Physics run on a fixed timestep so the motion is identical at 60Hz and
 * 120Hz. Drawing happens once per animation frame regardless.
 */

const STEP = 1 / 120;          // fixed physics timestep (s)
const MAX_FRAME = 0.05;        // clamp after a tab has been backgrounded

const SPRING_K = 34;           // level stiffness
const SPRING_D = 7.4;          // level damping — under critical, so it overshoots
const TILT_K = 26;             // slosh stiffness
const TILT_D = 5.2;            // slosh damping
const ENERGY_DECAY = 1.65;     // wave energy half-life driver

export class WaterSim {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');

    this.reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Level state: 0 = empty, 1 = at the goal line.
    this.level = 0;
    this.levelVel = 0;
    this.target = 0;

    // Lateral slosh: a slope applied across the surface.
    this.slosh = 0;
    this.sloshVel = 0;
    this.tiltInput = 0;

    this.energy = 0.12;        // ambient ripple even at rest
    this.time = 0;
    this.accumulator = 0;
    this.goalGlow = 0;
    this.atGoal = false;

    /** @type {{amp:number,k:number,speed:number,phase:number}[]} */
    this.waves = [
      { amp: 0.055, k: 2.10, speed: 0.95, phase: 0.0 },
      { amp: 0.034, k: 3.37, speed: -1.42, phase: 1.7 },
      { amp: 0.021, k: 5.11, speed: 1.83, phase: 3.1 },
      { amp: 0.013, k: 7.93, speed: -2.31, phase: 5.4 },
    ];

    this.particles = [];
    this.bubbles = [];
    this.ticks = [];           // graduation marks, set by setGraduations()

    this.colors = readColors();
    this.resize();
  }

  // -- setup ---------------------------------------------------------------

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    // Cap DPR at 2 — a 3x buffer on a Pro Max costs a lot of fill rate for
    // essentially no visible gain on soft-edged water.
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    this.w = Math.max(rect.width, 1);
    this.h = Math.max(rect.height, 1);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    this.layout();
    this.seedBubbles();
  }

  /** Bottle geometry, recomputed on every resize. */
  layout() {
    // A 2:1 body reads as a water bottle; squarer than that and it looks like
    // a jar, narrower and the surface has too little width for the waves.
    const bh = Math.min(this.h * 0.96, this.w * 2.0);
    const bw = Math.min(bh / 2.0, this.w * 0.72);

    this.bx = (this.w - bw) / 2;
    this.by = (this.h - bh) / 2;
    this.bw = bw;
    this.bh = bh;
    this.cx = this.bx + bw / 2;

    this.capH = bh * 0.045;
    this.neckH = bh * 0.095;
    this.neckW = bw * 0.36;
    this.shoulderH = bh * 0.135;

    // The goal line sits near the base of the shoulder rather than inside it.
    // Higher than this and the wave crests (plus the spring's overshoot) push
    // up into the narrowing neck, which reads as a notch rather than a wave.
    this.bottomY = this.by + bh - bw * 0.04;
    this.goalY = this.by + this.capH + this.neckH + this.shoulderH * 0.92;

    this.bottlePath = this.buildBottlePath();
  }

  buildBottlePath() {
    const { bx, by, bw, bh, cx, capH, neckH, neckW, shoulderH } = this;
    const p = new Path2D();
    const r = bw * 0.22;                       // bottom corner radius
    const shoulderTop = by + capH + neckH;
    const shoulderBot = shoulderTop + shoulderH;
    const nl = cx - neckW / 2;
    const nr = cx + neckW / 2;

    p.moveTo(nl, by + capH);
    p.lineTo(nl, shoulderTop);
    p.bezierCurveTo(
      nl, shoulderTop + shoulderH * 0.62,
      bx, shoulderBot - shoulderH * 0.62,
      bx, shoulderBot,
    );
    p.lineTo(bx, by + bh - r);
    p.quadraticCurveTo(bx, by + bh, bx + r, by + bh);
    p.lineTo(bx + bw - r, by + bh);
    p.quadraticCurveTo(bx + bw, by + bh, bx + bw, by + bh - r);
    p.lineTo(bx + bw, shoulderBot);
    p.bezierCurveTo(
      bx + bw, shoulderBot - shoulderH * 0.62,
      nr, shoulderTop + shoulderH * 0.62,
      nr, shoulderTop,
    );
    p.lineTo(nr, by + capH);
    p.closePath();
    return p;
  }

  seedBubbles() {
    const count = this.reduced ? 0 : 16;
    this.bubbles = Array.from({ length: count }, () => this.newBubble(Math.random()));
  }

  newBubble(startAt = 0) {
    return {
      x: this.bx + this.bw * (0.14 + Math.random() * 0.72),
      // `startAt` staggers the initial population so they don't rise in a rank.
      y: this.bottomY - (this.bottomY - this.goalY) * startAt,
      r: this.bw * (0.008 + Math.random() * 0.020),
      vy: this.bh * (0.035 + Math.random() * 0.070),
      drift: 0.4 + Math.random() * 1.5,
      phase: Math.random() * Math.PI * 2,
    };
  }

  /** Re-read the palette after a theme change. */
  setTheme() {
    this.colors = readColors();
  }

  /**
   * Marks drawn on the glass, one per bottle's worth, so the goal is readable
   * at a glance without a separate progress bar.
   * @param {number} goalMl @param {number} bottleMl
   */
  setGraduations(goalMl, bottleMl) {
    this.ticks = [];
    if (!goalMl || !bottleMl || bottleMl >= goalMl) return;
    const count = Math.floor(goalMl / bottleMl);
    if (count > 8) return;                      // too many to read; skip
    for (let i = 1; i <= count; i++) {
      const frac = (bottleMl * i) / goalMl;
      // Anything this close to the goal line is visual noise rather than
      // information — the surface itself already says "nearly there".
      if (frac < 0.92) this.ticks.push(frac);
    }
  }

  // -- state ---------------------------------------------------------------

  /** @param {number} fraction 0..1 of the daily goal (values >1 are clamped) */
  setTarget(fraction, { animate = true } = {}) {
    this.target = clamp(fraction, 0, 1);
    if (!animate || this.reduced) {
      this.level = this.target;
      this.levelVel = 0;
    }
  }

  /** Kick the surface and throw up droplets. */
  splash(strength = 1) {
    if (this.reduced) return;
    this.energy = Math.min(this.energy + 1.5 * strength, 3.2);
    this.sloshVel += (Math.random() - 0.5) * 3.4 * strength;
    this.spawnDroplets(Math.round(46 * strength));
  }

  spawnDroplets(n) {
    const surface = this.surfaceY(this.cx);
    for (let i = 0; i < n; i++) {
      const x = this.bx + this.bw * (0.12 + Math.random() * 0.76);
      this.particles.push({
        x,
        y: Math.min(surface, this.surfaceY(x)) + Math.random() * this.bh * 0.02,
        vx: (Math.random() - 0.5) * this.bw * 1.5,
        vy: -this.bh * (0.30 + Math.random() * 0.70),
        r: this.bw * (0.006 + Math.random() * 0.020),
        life: 0.6 + Math.random() * 0.7,
        age: 0,
      });
    }
    // Hard cap so repeated taps can't grow the array without bound.
    if (this.particles.length > 320) {
      this.particles.splice(0, this.particles.length - 320);
    }
  }

  celebrate() {
    this.atGoal = true;
    if (this.reduced) { this.goalGlow = 1; return; }
    this.goalGlow = 1;
    this.energy = Math.min(this.energy + 2.2, 3.6);
    this.spawnDroplets(90);
  }

  setGoalReached(reached) {
    this.atGoal = reached;
    if (!reached) this.goalGlow = 0;
  }

  /** @param {number} gammaDegrees left/right device tilt */
  setTilt(gammaDegrees) {
    if (gammaDegrees == null) { this.tiltInput = 0; return; }
    const rad = (gammaDegrees * Math.PI) / 180;
    this.tiltInput = clamp(Math.sin(rad) * 0.95, -0.55, 0.55);
  }

  // -- simulation ----------------------------------------------------------

  /** @param {number} dt seconds since the previous frame */
  frame(dt) {
    this.accumulator += Math.min(dt, MAX_FRAME);
    while (this.accumulator >= STEP) {
      this.step(STEP);
      this.accumulator -= STEP;
    }
    this.draw();
  }

  step(dt) {
    this.time += dt;

    // Level spring — underdamped, so a new drink overshoots then settles.
    const accel = (this.target - this.level) * SPRING_K - this.levelVel * SPRING_D;
    this.levelVel += accel * dt;
    this.level += this.levelVel * dt;

    // Slosh spring chases the tilt input with lag, so the water lands late.
    const sloshAccel = (this.tiltInput - this.slosh) * TILT_K - this.sloshVel * TILT_D;
    this.sloshVel += sloshAccel * dt;
    this.slosh += this.sloshVel * dt;

    // Vertical motion also throws the surface sideways.
    this.sloshVel -= this.levelVel * dt * 0.55;

    // Wave energy decays back to a low ambient shimmer.
    this.energy += (0.12 - this.energy) * ENERGY_DECAY * dt;
    this.goalGlow += (this.atGoal ? 0.55 : 0) - this.goalGlow * 2.2 * dt;
    this.goalGlow = clamp(this.goalGlow, 0, 1);

    for (const w of this.waves) w.phase += w.speed * dt;

    this.stepParticles(dt);
    this.stepBubbles(dt);
  }

  stepParticles(dt) {
    const gravity = this.bh * 1.85;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.age += dt;
      p.vy += gravity * dt;
      p.vx *= 1 - 1.1 * dt;                     // air drag
      p.x += p.vx * dt;
      p.y += p.vy * dt;

      // Retire on re-entry or once the droplet has outlived its life.
      if (p.age > p.life || (p.vy > 0 && p.y > this.surfaceY(p.x))) {
        this.particles.splice(i, 1);
      }
    }
  }

  stepBubbles(dt) {
    for (const b of this.bubbles) {
      b.y -= b.vy * dt;
      b.phase += b.drift * dt;
      const surface = this.surfaceY(b.x);
      if (b.y - b.r < surface) Object.assign(b, this.newBubble(0));
    }
  }

  /** Surface height at a given x, including tilt and every wave component. */
  surfaceY(x) {
    const base = this.bottomY + (this.goalY - this.bottomY) * clamp(this.level, 0, 1.06);
    const tilt = (x - this.cx) * this.slosh;
    const u = (x - this.bx) / this.bw;

    let wave = 0;
    for (const w of this.waves) {
      wave += w.amp * Math.sin(u * w.k * Math.PI * 2 + w.phase);
    }

    return base + tilt + wave * this.bw * this.energy;
  }

  // -- drawing -------------------------------------------------------------

  draw() {
    const { ctx, w, h, colors } = this;
    ctx.clearRect(0, 0, w, h);

    if (this.goalGlow > 0.01) this.drawGoalGlow();

    // Glass body behind the water.
    ctx.save();
    ctx.fillStyle = colors.glassFill;
    ctx.fill(this.bottlePath);
    ctx.restore();

    // Everything liquid is clipped to the bottle interior.
    ctx.save();
    ctx.clip(this.bottlePath);
    this.drawWater();
    this.drawBubbles();
    this.drawShimmer();
    this.drawDroplets();
    ctx.restore();

    this.drawGraduations();
    this.drawGlass();
  }

  drawGoalGlow() {
    const { ctx, cx } = this;
    const cy = this.by + this.bh * 0.55;
    // Keep the gradient inside the canvas: beyond its outer stop the fill is
    // still partially opaque, so a radius that overruns the edge leaves a hard
    // rectangle where the canvas clips it.
    const radius = Math.min(
      this.bw * 1.4, cx, this.w - cx, cy, this.h - cy,
    );
    if (radius <= 0) return;
    const g = ctx.createRadialGradient(cx, cy, this.bw * 0.2, cx, cy, radius);
    g.addColorStop(0, withAlpha(this.colors.waterTop, 0.42 * this.goalGlow));
    g.addColorStop(1, withAlpha(this.colors.waterTop, 0));
    ctx.save();
    ctx.fillStyle = g;
    ctx.fillRect(cx - radius, cy - radius, radius * 2, radius * 2);
    ctx.restore();
  }

  drawWater() {
    const { ctx, colors } = this;
    const stepPx = Math.max(2, this.bw / 48);

    // Back layer: same surface, phase-shifted and dimmed, to give the body of
    // the water some depth rather than reading as one flat sheet.
    ctx.save();
    ctx.globalAlpha = 0.42;
    ctx.fillStyle = colors.waterMid;
    this.traceSurface(stepPx, this.bh * 0.022, 0.55);
    ctx.fill();
    ctx.restore();

    // Front layer with the vertical gradient.
    const top = this.surfaceY(this.cx);
    const grad = ctx.createLinearGradient(0, top, 0, this.bottomY);
    grad.addColorStop(0, colors.waterTop);
    grad.addColorStop(0.45, colors.waterMid);
    grad.addColorStop(1, colors.waterDeep);

    ctx.save();
    ctx.fillStyle = grad;
    this.traceSurface(stepPx, 0, 1);
    ctx.fill();
    ctx.restore();

    this.drawFoam(stepPx);
  }

  /**
   * Builds a closed path following the wave surface and dropping to the bottom.
   * `offsetY` and `scale` let the back layer sit lower with flatter waves.
   */
  traceSurface(stepPx, offsetY, scale) {
    const { ctx } = this;
    const left = this.bx - 2;
    const right = this.bx + this.bw + 2;
    const base = this.bottomY + (this.goalY - this.bottomY) * clamp(this.level, 0, 1.06);

    ctx.beginPath();
    ctx.moveTo(left, this.bottomY + this.bh);
    for (let x = left; x <= right; x += stepPx) {
      const y = base + (this.surfaceY(x) - base) * scale + offsetY;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(right, base + (this.surfaceY(right) - base) * scale + offsetY);
    ctx.lineTo(right, this.bottomY + this.bh);
    ctx.closePath();
  }

  /** A bright line riding the crest, which sells it as a liquid surface. */
  drawFoam(stepPx) {
    const { ctx } = this;
    const left = this.bx - 2;
    const right = this.bx + this.bw + 2;

    ctx.save();
    ctx.beginPath();
    for (let x = left; x <= right; x += stepPx) {
      const y = this.surfaceY(x);
      if (x === left) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.strokeStyle = withAlpha(this.colors.foam, 0.55 + 0.25 * this.goalGlow);
    ctx.lineWidth = Math.max(1.2, this.bw * 0.011);
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
  }

  drawBubbles() {
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = withAlpha(this.colors.foam, 0.34);
    ctx.fillStyle = withAlpha(this.colors.foam, 0.10);
    ctx.lineWidth = Math.max(0.8, this.bw * 0.005);
    for (const b of this.bubbles) {
      const x = b.x + Math.sin(b.phase) * this.bw * 0.026;
      const r = b.r * (1 + Math.sin(b.phase * 2.2) * 0.16);
      ctx.beginPath();
      ctx.ellipse(x, b.y, r, r * 0.92, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Two slow translucent bands drifting across the water. */
  drawShimmer() {
    if (this.reduced) return;
    const { ctx } = this;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 2; i++) {
      const t = this.time * (0.09 + i * 0.05) + i * 0.5;
      const y = this.surfaceY(this.cx) + this.bh * (0.10 + i * 0.20);
      const cx = this.bx + this.bw * (0.5 + Math.sin(t * Math.PI * 2) * 0.34);
      const rx = this.bw * 0.42;
      const ry = this.bh * 0.035;
      const g = ctx.createRadialGradient(cx, y, 0, cx, y, rx);
      g.addColorStop(0, withAlpha(this.colors.foam, 0.16));
      g.addColorStop(1, withAlpha(this.colors.foam, 0));
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.ellipse(cx, y, rx, ry, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawDroplets() {
    if (!this.particles.length) return;
    const { ctx } = this;
    ctx.save();
    ctx.fillStyle = this.colors.waterTop;
    for (const p of this.particles) {
      const fade = 1 - p.age / p.life;
      ctx.globalAlpha = clamp(fade, 0, 1) * 0.9;
      ctx.beginPath();
      ctx.ellipse(p.x, p.y, p.r, p.r * 1.25, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** Measuring marks on the glass, one per bottle. */
  drawGraduations() {
    if (!this.ticks.length) return;
    const { ctx } = this;
    ctx.save();
    ctx.strokeStyle = withAlpha(this.colors.glassLine, 0.9);
    ctx.lineWidth = Math.max(1, this.bw * 0.006);
    ctx.lineCap = 'round';
    // Hugging the right wall keeps them clear of the centred litre readout.
    for (const frac of this.ticks) {
      const y = this.bottomY + (this.goalY - this.bottomY) * frac;
      const right = this.bx + this.bw - this.bw * 0.09;
      ctx.beginPath();
      ctx.moveTo(right - this.bw * 0.15, y);
      ctx.lineTo(right, y);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** Outline, cap band, and a specular highlight down the left of the glass. */
  drawGlass() {
    const { ctx, bx, by, bw, cx, capH, neckW } = this;

    ctx.save();
    ctx.strokeStyle = this.colors.glassLine;
    ctx.lineWidth = Math.max(1.4, bw * 0.012);
    ctx.lineJoin = 'round';
    ctx.stroke(this.bottlePath);

    // Cap
    const capW = neckW * 1.24;
    const capR = capH * 0.5;
    ctx.beginPath();
    ctx.roundRect(cx - capW / 2, by - capH * 0.35, capW, capH * 1.35, capR);
    ctx.fillStyle = withAlpha(this.colors.glassLine, 0.55);
    ctx.fill();

    // Specular highlight down the left of the glass. Kept faint and tapered —
    // at full opacity it stops reading as a reflection and starts looking like
    // a rod suspended inside the bottle.
    const hx = bx + bw * 0.17;
    const hTop = by + this.capH + this.neckH + this.shoulderH * 1.3;
    const hBot = by + this.bh * 0.74;
    const hGrad = ctx.createLinearGradient(0, hTop, 0, hBot);
    hGrad.addColorStop(0, withAlpha(this.colors.foam, 0));
    hGrad.addColorStop(0.28, withAlpha(this.colors.foam, 0.16));
    hGrad.addColorStop(1, withAlpha(this.colors.foam, 0));

    ctx.beginPath();
    ctx.moveTo(hx, hTop);
    ctx.lineTo(hx, hBot);
    ctx.strokeStyle = hGrad;
    ctx.lineWidth = Math.max(2, bw * 0.026);
    ctx.lineCap = 'round';
    ctx.stroke();
    ctx.restore();
  }
}

// -- helpers ---------------------------------------------------------------

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** Pulls the palette out of CSS so the canvas follows the theme. */
function readColors() {
  const s = getComputedStyle(document.documentElement);
  const v = (name, fallback) => (s.getPropertyValue(name).trim() || fallback);
  return {
    waterTop:  v('--water-top', '#4cc4f5'),
    waterMid:  v('--water-mid', '#1b95d8'),
    waterDeep: v('--water-deep', '#0a5f9e'),
    foam:      v('--water-foam', '#d7f2ff'),
    glassLine: v('--glass-line', 'rgba(11,32,54,0.22)'),
    glassFill: v('--glass-fill', 'rgba(255,255,255,0.42)'),
  };
}

/**
 * Applies an alpha to a colour that may be `#rgb`, `#rrggbb`, or an existing
 * `rgb()/rgba()` string — the theme tokens use a mix of all three.
 */
function withAlpha(color, alpha) {
  const a = clamp(alpha, 0, 1);

  if (color.startsWith('#')) {
    let hex = color.slice(1);
    if (hex.length === 3) hex = hex.split('').map((c) => c + c).join('');
    const n = parseInt(hex, 16);
    if (Number.isNaN(n)) return color;
    return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${a})`;
  }

  const m = color.match(/rgba?\(([^)]+)\)/);
  if (m) {
    const [r, g, b] = m[1].split(/[,\s/]+/).filter(Boolean);
    return `rgba(${r}, ${g}, ${b}, ${a})`;
  }

  return color;
}
