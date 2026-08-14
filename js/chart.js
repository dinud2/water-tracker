/**
 * 30-day intake bar chart.
 *
 * Redrawn on demand rather than animated, so it costs nothing while the
 * history panel is off-screen.
 */

export class HistoryChart {
  /** @param {HTMLCanvasElement} canvas */
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.days = [];
    this.goalMl = 3600;
  }

  /** @param {{day:string,total_ml:number,hit:boolean}[]} days */
  setData(days, goalMl) {
    this.days = days || [];
    this.goalMl = goalMl || this.goalMl;
    this.draw();
  }

  resize() {
    const rect = this.canvas.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    this.w = Math.max(rect.width, 1);
    this.h = Math.max(rect.height, 1);
    this.canvas.width = Math.round(this.w * dpr);
    this.canvas.height = Math.round(this.h * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.draw();
  }

  draw() {
    const { ctx } = this;
    if (!this.w || !this.h) return;
    ctx.clearRect(0, 0, this.w, this.h);
    if (!this.days.length) return;

    const s = getComputedStyle(document.documentElement);
    const accent = s.getPropertyValue('--accent').trim() || '#0b84c9';
    const track = s.getPropertyValue('--ring-track').trim() || 'rgba(0,0,0,0.1)';
    const faint = s.getPropertyValue('--text-faint').trim() || '#8ba2b8';
    // Missed days at --ring-track alone are nearly invisible; blending toward
    // the label colour keeps them legible without competing with the hits.
    const miss = s.getPropertyValue('--ghost-hover').trim() || track;

    const padTop = 14;
    const padBottom = 22;
    const plotH = this.h - padTop - padBottom;
    const n = this.days.length;
    const slot = this.w / n;
    const barW = Math.max(3, Math.min(slot * 0.72, 16));
    const radius = barW / 2;

    // Scale headroom to the tallest bar so an exceptional day doesn't clip,
    // but never below the goal or the goal line would sit off the top.
    const peak = Math.max(this.goalMl, ...this.days.map((d) => d.total_ml || 0));
    const scale = plotH / (peak * 1.08);

    // Goal line
    const goalY = padTop + plotH - this.goalMl * scale;
    ctx.save();
    ctx.strokeStyle = track;
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(0, goalY);
    ctx.lineTo(this.w, goalY);
    ctx.stroke();
    ctx.restore();

    ctx.save();
    ctx.font = '600 10px -apple-system, system-ui, sans-serif';
    ctx.fillStyle = faint;
    ctx.textBaseline = 'bottom';
    ctx.fillText(`${(this.goalMl / 1000).toFixed(1)}L goal`, 2, goalY - 3);
    ctx.restore();

    // Bars
    this.days.forEach((d, i) => {
      const x = slot * i + (slot - barW) / 2;
      const value = Math.max(d.total_ml || 0, 0);
      const barH = Math.max(value > 0 ? 2.5 : 0, value * scale);
      const y = padTop + plotH - barH;

      ctx.fillStyle = d.hit ? accent : miss;
      ctx.beginPath();
      ctx.roundRect(x, y, barW, Math.max(barH, 2.5), radius);
      ctx.fill();
    });

    // Date labels at both ends plus the midpoint — enough to orient without
    // crowding 30 labels into a phone-width canvas.
    ctx.save();
    ctx.font = '500 10px -apple-system, system-ui, sans-serif';
    ctx.fillStyle = faint;
    ctx.textBaseline = 'top';

    const label = (i, align) => {
      const d = this.days[i];
      if (!d) return;
      const text = formatDay(d.day);
      ctx.textAlign = align;
      const x = align === 'left' ? 2
              : align === 'right' ? this.w - 2
              : slot * i + slot / 2;
      ctx.fillText(text, x, padTop + plotH + 7);
    };

    label(0, 'left');
    if (n > 8) label(Math.floor(n / 2), 'center');
    label(n - 1, 'right');
    ctx.restore();
  }
}

function formatDay(iso) {
  // The server returns a plain YYYY-MM-DD; parsing it as UTC and formatting in
  // UTC avoids the classic off-by-one where a date-only string is read as
  // midnight UTC and rendered as the previous evening locally.
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleDateString(undefined, {
    month: 'short', day: 'numeric', timeZone: 'UTC',
  });
}
