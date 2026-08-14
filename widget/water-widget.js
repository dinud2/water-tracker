// Variables used by Scriptable.
// These must be at the very top of the file. Do not edit.
// icon-color: blue; icon-glyph: tint;

/**
 * Hydro — iOS Lock Screen widget for Scriptable.
 *
 * Reads today's total from the same Supabase RPC the web app uses and draws a
 * progress bar. Supports all three Lock Screen families plus the Home Screen
 * small size.
 *
 * SETUP
 *   1. Fill in CONFIG below.
 *   2. Save this as a script named "Hydro" in Scriptable.
 *   3. Long-press the Lock Screen -> Customise -> add a Scriptable widget,
 *      choose this script, and set "When Interacting" to "Run Script".
 *
 * A NOTE ON COLOUR
 *   iOS renders Lock Screen accessory widgets through a vibrancy filter that
 *   flattens them to the wallpaper's tint. Anything drawn here is therefore
 *   monochrome, and depth comes from alpha alone — a blue bar would simply not
 *   appear blue on the Lock Screen.
 */

const CONFIG = {
  url: 'https://YOUR-PROJECT.supabase.co',
  anonKey: 'YOUR-ANON-KEY',
  token: 'YOUR-ACCESS-TOKEN',

  // Optional: tapping the widget opens this. Your GitHub Pages URL.
  appUrl: '',

  // iOS treats this as a hint, not a promise — actual refresh cadence depends
  // on battery level and how much you engage with the widget.
  refreshMinutes: 15,
};

const CACHE_FILE = 'hydro-last.json';

// ---------------------------------------------------------------------------

/** Fetches today's summary, falling back to the last cached value offline. */
async function loadToday() {
  try {
    const req = new Request(`${CONFIG.url}/rest/v1/rpc/get_today`);
    req.method = 'POST';
    req.headers = {
      'apikey': CONFIG.anonKey,
      'Authorization': `Bearer ${CONFIG.anonKey}`,
      'Content-Type': 'application/json',
    };
    req.body = JSON.stringify({ tok: CONFIG.token });
    req.timeoutInterval = 15;

    const data = await req.loadJSON();
    if (!data || typeof data.consumed_ml !== 'number') {
      throw new Error(data?.message || 'Unexpected response');
    }
    writeCache(data);
    return { data, stale: false };
  } catch (err) {
    const cached = readCache();
    if (cached) return { data: cached, stale: true };
    return { data: null, stale: true, error: String(err.message || err) };
  }
}

function cachePath() {
  const fm = FileManager.local();
  return fm.joinPath(fm.cacheDirectory(), CACHE_FILE);
}

function writeCache(data) {
  try {
    FileManager.local().writeString(cachePath(), JSON.stringify(data));
  } catch (e) {
    // A failed cache write must never take the widget down.
  }
}

function readCache() {
  try {
    const fm = FileManager.local();
    const path = cachePath();
    if (!fm.fileExists(path)) return null;
    return JSON.parse(fm.readString(path));
  } catch (e) {
    return null;
  }
}

// -- drawing ---------------------------------------------------------------

const WHITE = (alpha) => new Color('#ffffff', alpha);

/** Rounded horizontal progress bar. */
function drawBar(width, height, pct, dim) {
  const dc = new DrawContext();
  dc.size = new Size(width, height);
  dc.opaque = false;
  dc.respectScreenScale = true;

  const r = height / 2;

  const track = new Path();
  track.addRoundedRect(new Rect(0, 0, width, height), r, r);
  dc.addPath(track);
  dc.setFillColor(WHITE(0.25));
  dc.fillPath();

  const filled = Math.max(Math.min(pct, 1), 0) * width;
  if (filled > 0.5) {
    const fill = new Path();
    // Never let the fill be narrower than its own corner radius, or the
    // rounded rect degenerates into a sliver at very low percentages.
    fill.addRoundedRect(new Rect(0, 0, Math.max(filled, height), height), r, r);
    dc.addPath(fill);
    dc.setFillColor(WHITE(dim ? 0.55 : 1));
    dc.fillPath();
  }

  return dc.getImage();
}

/** Circular gauge, drawn as a stroked arc approximated with line segments. */
function drawRing(size, pct, dim) {
  const dc = new DrawContext();
  dc.size = new Size(size, size);
  dc.opaque = false;
  dc.respectScreenScale = true;

  const lineWidth = size * 0.14;
  const radius = (size - lineWidth) / 2;
  const cx = size / 2;
  const cy = size / 2;

  dc.setLineWidth(lineWidth);

  // Track
  dc.setStrokeColor(WHITE(0.25));
  dc.strokeEllipse(new Rect(lineWidth / 2, lineWidth / 2, size - lineWidth, size - lineWidth));

  // Progress arc, starting at 12 o'clock and running clockwise.
  const clamped = Math.max(Math.min(pct, 1), 0);
  if (clamped > 0.001) {
    const steps = Math.max(2, Math.round(clamped * 72));
    const points = [];
    for (let i = 0; i <= steps; i++) {
      const angle = -Math.PI / 2 + (clamped * Math.PI * 2 * i) / steps;
      points.push(new Point(cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius));
    }
    const arc = new Path();
    arc.addLines(points);
    dc.addPath(arc);
    dc.setStrokeColor(WHITE(dim ? 0.55 : 1));
    dc.strokePath();
  }

  return dc.getImage();
}

// -- widgets ---------------------------------------------------------------

function fmtL(ml) {
  return (ml / 1000).toFixed(1);
}

function buildRectangular({ consumed_ml, goal_ml }, stale) {
  const w = new ListWidget();
  w.addAccessoryWidgetBackground = true;
  w.setPadding(2, 4, 2, 4);

  const pct = goal_ml > 0 ? consumed_ml / goal_ml : 0;

  const title = w.addText('WATER');
  title.font = Font.semiboldSystemFont(10);
  title.textColor = WHITE(stale ? 0.5 : 0.75);

  w.addSpacer(2);

  const row = w.addStack();
  row.centerAlignContent();
  const value = row.addText(`${fmtL(consumed_ml)} / ${fmtL(goal_ml)} L`);
  value.font = Font.boldSystemFont(15);
  value.textColor = WHITE(stale ? 0.6 : 1);
  row.addSpacer();
  const pctText = row.addText(`${Math.round(pct * 100)}%`);
  pctText.font = Font.semiboldSystemFont(13);
  pctText.textColor = WHITE(stale ? 0.45 : 0.7);

  w.addSpacer(4);

  const bar = w.addImage(drawBar(300, 20, pct, stale));
  bar.imageSize = new Size(150, 10);

  return w;
}

function buildCircular({ consumed_ml, goal_ml }, stale) {
  const w = new ListWidget();
  w.addAccessoryWidgetBackground = true;
  w.setPadding(0, 0, 0, 0);

  const pct = goal_ml > 0 ? consumed_ml / goal_ml : 0;

  const stack = w.addStack();
  stack.size = new Size(58, 58);
  stack.backgroundImage = drawRing(160, pct, stale);
  stack.centerAlignContent();
  stack.layoutVertically();
  stack.addSpacer();

  const row = stack.addStack();
  row.addSpacer();
  const label = row.addText(fmtL(consumed_ml));
  label.font = Font.boldSystemFont(15);
  label.textColor = WHITE(stale ? 0.6 : 1);
  label.minimumScaleFactor = 0.6;
  row.addSpacer();

  stack.addSpacer();
  return w;
}

function buildInline({ consumed_ml, goal_ml }) {
  const w = new ListWidget();
  // Inline widgets render as a single line above the clock and ignore most
  // styling, so this is deliberately just text.
  w.addText(`💧 ${fmtL(consumed_ml)} / ${fmtL(goal_ml)} L`);
  return w;
}

function buildSmall({ consumed_ml, goal_ml }, stale) {
  const w = new ListWidget();
  w.backgroundGradient = (() => {
    const g = new LinearGradient();
    g.colors = [new Color('#0a5fa0'), new Color('#04223c')];
    g.locations = [0, 1];
    return g;
  })();
  w.setPadding(14, 14, 14, 14);

  const pct = goal_ml > 0 ? consumed_ml / goal_ml : 0;

  const title = w.addText('Water');
  title.font = Font.semiboldSystemFont(12);
  title.textColor = WHITE(0.7);

  w.addSpacer();

  const value = w.addText(`${fmtL(consumed_ml)} L`);
  value.font = Font.boldSystemFont(30);
  value.textColor = WHITE(stale ? 0.65 : 1);

  const sub = w.addText(`of ${fmtL(goal_ml)} L · ${Math.round(pct * 100)}%`);
  sub.font = Font.systemFont(11);
  sub.textColor = WHITE(0.65);

  w.addSpacer(8);

  const bar = w.addImage(drawBar(300, 20, pct, stale));
  bar.imageSize = new Size(120, 8);

  return w;
}

function buildError(message) {
  const w = new ListWidget();
  w.addAccessoryWidgetBackground = true;
  const t = w.addText('Water');
  t.font = Font.semiboldSystemFont(11);
  t.textColor = WHITE(0.7);
  const e = w.addText(message || 'No data');
  e.font = Font.systemFont(10);
  e.textColor = WHITE(0.55);
  e.minimumScaleFactor = 0.6;
  return w;
}

// -- entry point -----------------------------------------------------------

const { data, stale, error } = await loadToday();

// The widget parameter can force a family, which is handy for previewing a
// specific layout from inside the app.
const family = args.widgetParameter || config.widgetFamily;

let widget;
if (!data) {
  widget = buildError(error);
} else if (family === 'accessoryCircular') {
  widget = buildCircular(data, stale);
} else if (family === 'accessoryInline') {
  widget = buildInline(data);
} else if (family === 'small' || family === 'medium' || family === 'large') {
  widget = buildSmall(data, stale);
} else {
  widget = buildRectangular(data, stale);
}

widget.refreshAfterDate = new Date(Date.now() + CONFIG.refreshMinutes * 60 * 1000);
if (CONFIG.appUrl) widget.url = CONFIG.appUrl;

if (config.runsInWidget) {
  Script.setWidget(widget);
} else {
  // Running from inside Scriptable — show a preview of the chosen family.
  if (family === 'accessoryCircular') await widget.presentAccessoryCircular();
  else if (family === 'accessoryInline') await widget.presentAccessoryInline();
  else if (family === 'small') await widget.presentSmall();
  else await widget.presentAccessoryRectangular();
}

Script.complete();
