# Hydro — NFC water tracker

Tap the NFC tag on your bottle, the litre count goes up, and the bar on your
iPhone Lock Screen moves. No app to open, no buttons to press.

```
NFC tag ──► Shortcuts automation ──POST──┐
                                          ├──► Supabase Postgres
Scriptable Lock Screen widget ──POST──────┤    (RPC functions behind RLS)
                                          │
Web app on GitHub Pages ──────POST────────┘
```

There is **no backend code**. Supabase generates the REST API directly over the
Postgres functions in `sql/schema.sql`, and the front end is plain
HTML/CSS/JavaScript — no build step, no `npm install`, nothing to compile.

## Why the widget uses Scriptable

A web app cannot create an iOS Lock Screen widget. Lock Screen widgets require
WidgetKit inside a signed native app bundle, which needs a Mac with Xcode.
[Scriptable](https://scriptable.app) is a free App Store app that runs
JavaScript widgets — including Lock Screen ones since iOS 16 — so the widget is
a script that reads the same API the web app writes to.

---

## 1. Supabase

1. Create a free project at [supabase.com](https://supabase.com).
2. Open **SQL Editor**, paste the whole of [`sql/schema.sql`](sql/schema.sql),
   and run it.
3. The last statement prints your **access token**. Copy it — you need it three
   times below and it is not shown again anywhere else.
4. From **Project Settings → API**, copy the **Project URL** and the **anon /
   publishable key**.

The default timezone is `America/Toronto`, which is what decides when "today"
rolls over. To change it:

```sql
update public.settings set timezone = 'Europe/London' where id = 1;
```

### How the security works

Row Level Security is enabled on all three tables with **zero policies**, so the
anon key cannot read or write any table directly. Everything goes through
`SECURITY DEFINER` functions that check the access token first. The anon key is
public by design — it ends up in your browser and in the widget — so the token
is what actually protects your data. Keep it out of screenshots and public
repos.

> Free Supabase projects pause after 7 days with no API requests. With a widget
> polling and a daily tap, that will not happen — but if you stop using it for a
> week, resume the project from the dashboard.

## 2. Deploy the web app

The front end is static, so GitHub Pages serves it as-is.

```bash
cd water_tracker
git init -b main
git add .
git commit -m "Hydro water tracker"
gh repo create water-tracker --public --source=. --push
```

Then **Settings → Pages → Source: Deploy from a branch → `main` / `(root)`**.

It goes live at `https://<your-username>.github.io/water-tracker/` after a
minute or so.

Nothing secret is committed — credentials are entered in the app and kept in
that device's local storage, which is why the repo can safely be public.

## 3. Connect the app

Open the Pages URL on your iPhone, paste the three values, and tap **Connect**.

Then **Share → Add to Home Screen**. That is what makes it run full-screen
without Safari's chrome and work offline.

To set up a second device without retyping, open Settings on a connected device
and build a link of the form
`https://…/water-tracker/#setup?url=…&key=…&token=…` — the app saves the
credentials and strips them from the address bar immediately.

## 4. NFC tag + Shortcut

The automation triggers on the tag's **UID**, so nothing needs to be written to
the tag. A blank NTAG213 sticker works fine.

1. **Shortcuts → Automation → New → NFC → Scan**, hold the tag to the top of
   your phone, name it `Water Bottle`.
2. Add action **Get Contents of URL**:
   - URL: `https://<project>.supabase.co/rest/v1/rpc/log_drink`
   - Method: **POST**
   - Headers:
     - `apikey` → your anon key
     - `Authorization` → `Bearer <your anon key>`
     - `Content-Type` → `application/json`
   - Request Body: **JSON**
     - `tok` (Text) → your access token
     - `source` (Text) → `nfc`
3. Optionally add **Haptic** so you feel the tap land, and **Show
   Notification** with the result.
4. Turn **Ask Before Running** off, and confirm with **Don't Ask**.

Two things worth knowing up front rather than discovering later:

- **The iPhone must be unlocked** for an NFC personal automation to fire.
- **The first run asks for confirmation once**, even with "Ask Before Running"
  off. After that it is silent.

Leaving `amount_ml` out of the body is deliberate: the server falls back to
whatever bottle size is configured, so changing the bottle size in Settings
changes what a tap logs. The tag never needs reprogramming.

## 5. Lock Screen widget

1. Install [Scriptable](https://apps.apple.com/app/scriptable/id1405459188).
2. New script, paste [`widget/water-widget.js`](widget/water-widget.js), fill in
   the `CONFIG` block at the top, name it **Hydro**.
3. Run it once inside Scriptable to confirm it renders.
4. Long-press the Lock Screen → **Customise** → tap the widget area → add
   **Scriptable** → choose the **Hydro** script.

Three families are supported: `accessoryRectangular` (a bar with
`2.4 / 3.6 L` and a percentage — the default), `accessoryCircular` (a ring
gauge), and `accessoryInline` (one line above the clock). Set the widget
parameter to force one.

The widget is drawn in white at varying opacity on purpose. iOS renders Lock
Screen accessory widgets through a vibrancy filter that flattens them to the
wallpaper's tint, so a coloured bar would not show as coloured — depth has to
come from alpha. Check it against a photo wallpaper, not just a plain one.

`refreshAfterDate` asks for a refresh every 15 minutes, but iOS decides the
real cadence based on battery and engagement. If the network is down, the
widget shows the last cached value dimmed rather than an error.

---

## Local development

```bash
python3 -m http.server 8000
```

Then open `http://localhost:8000`. Credentials go in through the same setup
screen. If you prefer not to retype them, create an untracked
`js/config.local.js`:

```js
window.WATER_CONFIG = { url: '…', key: '…', token: '…' };
```

and add `<script src="js/config.local.js"></script>` before the module script in
`index.html`. It is already in `.gitignore`.

Regenerate the icons after changing `tools/make-icons.py`:

```bash
python3 tools/make-icons.py
```

## Layout

| Path | What it does |
|---|---|
| `sql/schema.sql` | Tables, RLS, RPC functions, grants — the entire backend |
| `js/water.js` | Canvas water simulation: waves, spring, slosh, droplets |
| `js/api.js` | RPC wrapper and the offline queue |
| `js/ui.js` | All DOM handling; raises intents, knows nothing of Supabase |
| `js/main.js` | Bootstrap, the single rAF loop, polling |
| `js/chart.js` | 30-day history chart |
| `widget/water-widget.js` | Scriptable Lock Screen widget |
| `sw.js` | Cache-first app shell; Supabase is never cached |

The water surface is a sum of four sine waves with mutually irrational
frequencies, so the crests never visibly repeat. Logging a drink moves the
target level and an underdamped spring carries the surface there, overshooting
before it settles. Turning on **Tilt to slosh** in Settings feeds the device's
motion sensor into a second spring that piles the water against one wall.

## Troubleshooting

**`404` from every RPC call.** The grants at the bottom of `schema.sql` did not
run. Supabase projects created after 30 May 2026 no longer expose the Data API
automatically. Re-run that section.

**"Invalid path specified in request URL".** The Project URL had something
after the hostname. The app now reduces whatever you paste to its bare origin,
and prints the URL it actually requested underneath the error — check that it
reads `https://<ref>.supabase.co/rest/v1/rpc/get_today` with no repeated
segments. Paste only the **Project URL** from Settings → API, not the RESTful
endpoint shown further down the same page.

**"Invalid API key".** The anon key is wrong or truncated — it is a long JWT
starting `eyJ`. This is reported separately from a bad access token.

**"Access token rejected".** The token in the app does not match
`public.access_tokens`. Retrieve it with:

```sql
select token from public.access_tokens order by created_at limit 1;
```

**The NFC tap does nothing.** Check the phone was unlocked, then run the
Shortcut manually from the Shortcuts app — if that works, the automation
trigger is the problem, not the request.

**Yesterday's drinks count toward today.** The `timezone` in `public.settings`
does not match where you are. See step 1.

**The widget never updates.** iOS throttles widget refreshes hard. Tap the
widget to force a run; if that shows current data, the script is fine and it is
the refresh budget, not a bug.

**The bar looks empty on the Lock Screen.** Some wallpaper tints wash out low
alpha values. Try a different wallpaper tint, or raise the track alpha in
`drawBar()`.
