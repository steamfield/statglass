# Design system

StatGlass uses opendata's visual language ([`DESIGN.md`](https://github.com/tryopendata/opendata/blob/main/DESIGN.md)), adapted for a desktop app that redraws itself once a second. This doc says what carries over from opendata, what is new, and how each screen maps to a route, a window, a set of components and the version that ships it. This doc and the app as built are the visual reference (D-095).

Token values live in `src/app/styles/theme.css`. This doc refers to tokens by name and only repeats a value when the rule depends on it.

## Sources

| Source | Path | What it gives StatGlass |
|---|---|---|
| opendata design spec | [`DESIGN.md`](https://github.com/tryopendata/opendata/blob/main/DESIGN.md) | Surfaces, type rules, radius scale, motion (§10) |
| opendata tokens | [`shared/styles/theme.css`](https://github.com/tryopendata/opendata/blob/main/shared/styles/theme.css) | `@theme` structure, shadcn token names, dark custom variant |
| opendata card glow | [`shared/styles/tool-cards.css`](https://github.com/tryopendata/opendata/blob/main/shared/styles/tool-cards.css) (`.ask-accent`, `.ask-accent--quiet`, `.ask-accent-tile`) | The corner-glow card |
| opendata figures | [`shared/styles/effects.css`](https://github.com/tryopendata/opendata/blob/main/shared/styles/effects.css) (`.data-mono`) | Replaced by SF tabular figures (D-101) |
| opendata anti-slop rules | [`.claude/skills/frontend-design-slop/SKILL.md`](https://github.com/tryopendata/opendata/blob/main/.claude/skills/frontend-design-slop/SKILL.md) | The review checklist at the end of this doc |

## Ported from opendata

| Item | opendata file | StatGlass file | Change on the way in |
|---|---|---|---|
| `@custom-variant dark (&:where(.dark, .dark *))` and the `@theme static` block | `shared/styles/theme.css` | `src/app/styles/theme.css` | Provider colors, `--od-*` aliases, Satoshi and Source Serif dropped. StatGlass tokens added |
| shadcn token names (`background`, `card`, `popover`, `primary`, `border`, `input`, `ring`, `muted-foreground`, `destructive`) | `shared/styles/theme.css` | same | Dark `muted-foreground` changes to `#8a8f98`, light `surface-raised` becomes `--color-raised: #e4e4e7` |
| `.ask-accent` corner glow, `--quiet` variant, accent tile | `shared/styles/tool-cards.css` | `src/app/widgets/card.module.css` as `.card` with `data-variant="chart"` (`@property --g` stays global in `src/app/styles/cards.css`) | Origin becomes a variable (`--o`), hover raises the tint to 22%, `@property --g` registered so the tint can transition |
| `.data-mono` | `shared/styles/effects.css` | `src/app/styles/effects.css` | Replaced by `.figures` and `.figures-display` (D-101) |
| Motion tokens (150 ms, 300 ms, `cubic-bezier(0.16,1,0.3,1)`) and the reduced-motion wrapper rule | `DESIGN.md` §10, `tool-cards.css` | `src/app/styles/motion.css` as `--motion-fast`, `--motion-entry`, `--ease-out` | The 500 ms word fade is not ported; StatGlass has no streaming prose |
| Radius scale (2, 4, 6, 8, 12, 22, full) | `DESIGN.md` §5 | `theme.css` `--radius-*` | 1 px added for dense heatmap cells |
| Type rules: weights 400/510/590, never 700 | `DESIGN.md` §3 | `theme.css`, `html` rule | The face is SF Pro, not Inter (D-101). Sizes follow StatGlass's app scale, not opendata's marketing scale |
| Luminance stepping for depth, no drop shadows on dark | `DESIGN.md` §6 | applies everywhere | Unchanged |
| Stable keys, one flat keyed array, `inert` on collapsed regions | `DESIGN.md` §10 | React rendering rules | Unchanged |

## Themes

Light and dark follow the system by default. Settings offers Match system, Light and Dark (Settings, General). Rust owns the setting; on start and on `settings-changed`, each window sets or removes the `.dark` class on `<html>`. With Match system, the window follows `prefers-color-scheme`. Light versions of every screen use the dashboard light token set with no layout changes.

## Vibrant surfaces

The popover and the desktop widgets (v2.1) sit over the wallpaper and use translucent surfaces. The original design mocks drew this with CSS `backdrop-filter: blur(40px) saturate(180%)`. That cannot work as written in the app: a webview's backdrop filter only sees the webview's own content, not the desktop behind the window.

The implementation is two layers:

1. A native material behind a transparent webview. The popover panel uses an `NSVisualEffectView` with the popover or HUD material, set through Tauri's `windowEffects` config or the `window-vibrancy` crate (unverified which works with `tauri-nspanel`; check in v1.0 phase 3). Transparent windows require `macOSPrivateApi: true` (unverified for current Tauri 2.x).
2. A CSS tint on top: `--color-vibrant` on the panel root and `--color-card-vibrant` on each card, inside a `.surface-vibrant` scope that also swaps `--color-border`, `--color-border-strong` and `--color-track` for the translucent values in `theme.css`.

Desktop widgets follow the same split with `--color-widget`, and with `--color-widget-editing` for the widget being edited.

When Reduce Transparency is on, the native material is removed and the tokens switch to the opaque fallbacks (`#161619` and `#111113` in dark, `#f6f6f8` and `#ffffff` in light). Rust reads `NSWorkspace.accessibilityDisplayShouldReduceTransparency`, listens for the accessibility display options notification, and sets `data-reduce-transparency` on the root of every vibrant window. WebKit may also support the `prefers-reduced-transparency` media query (unverified), but the Rust-provided attribute is the source of truth because it also controls the native material.

## Module accents

Each module has one accent, used for its sidebar dot, card glow, legend swatches and chart marks. Cyan is both the CPU accent and the CTA color, which is a confirmed decision (see `decisions.md`).

| Module | Token | Dark and light fill | Light ink |
|---|---|---|---|
| CPU | `--color-cpu` | `#06b6d4` | `#0891b2` |
| CPU second series (E-cluster) | `--color-cpu-2` | `#67e8f9` | `#0e7490` |
| GPU | `--color-gpu` | `#f472b6` | `#db2777` |
| Memory | `--color-mem` | `#a78bfa` | `#7c3aed` |
| Power & Sensors | `--color-power` | `#fbbf24` | `#d97706` |
| Temperature (within Power & Sensors) | `--color-temp` | `#f59e0b` | `#b45309` |
| Network | `--color-net` | `#34d399` | `#059669` |
| Disk | `--color-disk` | `#60a5fa` | `#2563eb` |
| Battery | `--color-battery` | `#a3e635` | `#4d7c0f` |

### Ramp rule

Series inside one card are a ramp of that card's accent, never a second hue. The four steps are `--ramp-1` 100%, `--ramp-2` 60%, `--ramp-3` 35% and `--ramp-4` 20%, applied as `color-mix(in srgb, var(--accent) N%, transparent)`. Order follows importance: the series the card's headline number describes gets step 1. A series whose value is often zero (ANE power, compressed memory) gets a diagonal hatch in the accent so a zero-width slice still has a legend swatch that matches. The two exceptions in the mocks are kept: the CPU E-cluster uses `--color-cpu-2` because the residency and frequency rings sit side by side and need to be told apart at a glance, and temperature uses `--color-temp` inside the amber Power card.

Container comparison charts use categorical series colors, one per container, because overlapping per-entity lines cannot be told apart as ramp steps. Colors encode identity only, never health or metric. The six `--color-series-N` tokens are accompanied by names, focus emphasis, row swatches and a Show as table alternative; lines never use dashes for identity.

### Light-mode ink

Every accent fails 3:1 against a white card (1.5:1 for battery lime, 2.4:1 for cyan). In light mode, lines, text, 1 to 2 px strokes, tick marks and ring arcs under 4 px use the ink column. Area fills, bars at least 4 px tall and heatmap cells keep the fill hex, because they read as shapes and each carries a text value or a tooltip. The original light mocks used the fill hex everywhere; this is a deliberate deviation for accessibility.

### Cyan as both CPU and CTA

On the CPU page almost everything is cyan, so the CTA must be recognizable by shape, not hue. Primary CTAs are always filled buttons with dark text (`--color-primary-foreground`, 8.2:1). CPU marks are strokes, fills and cells, never filled rounded rectangles with text. Cyan text links appear only as `--color-link` and only where a sentence needs an action ("Share sensor dump" in the unknown-chip notice).

## Status colors

| State | Token | Shape that must accompany it | Text that must accompany it |
|---|---|---|---|
| Live, sampling, OK | `--color-live` `#10b981` | 6 px dot | "Live", "1s", "Sampling every 1s" |
| Paused | `--color-fg-faint` | Pause glyph | "Paused" |
| Warning (thermal state Serious, memory pressure Warn, sustained hot process) | `--color-warning` `#f59e0b` | Triangle icon | State name, for example "Thermal: serious" |
| Critical (thermal state Critical, memory pressure Critical) | `--color-destructive` | Octagon icon | State name |
| Not available, unsupported | `--color-muted-foreground` | Info circle | Explanation sentence |

### The amber conflict

The Power accent is `#fbbf24`, the temperature series is `#f59e0b`, and opendata's warning color is also `#f59e0b`. On the Power & Sensors page a warning state would be indistinguishable from ordinary data. The rules:

- Warning and critical are never conveyed by color alone. Each carries its icon and its state word.
- Temperatures are never colored by value. There is no green-to-red ramp on zones or rings; a hot zone reads as a stronger tint of `--color-temp` in the thermal zone matrix (Power & Sensors, fixed 20 to 110 °C), with its number.
- Warnings render as a chip in the page header or card header, not by recoloring the data marks.
- Critical uses red, which does not collide with any module accent.

## Typography

SF Pro, the macOS system face, on every element (`--font-sans`: `-apple-system`), so the popover and dashboard read as part of the Mac beside Control Center and Activity Monitor. Nothing is self-hosted for the UI. Root weight 510. Every figure is `.figures` (`tabular-nums`) so digits do not shift as values update each second. Headline figures are `.figures-display`: SF Pro Rounded (`--font-rounded`: `ui-rounded`) with tabular figures. Rounded is reserved for those few large numbers, which gives each card one figure with its own voice; everything else stays SF Pro. There is no monospace in the UI (D-101). Outside WKWebView `ui-rounded` falls back to SF Pro, so the browser dev server shows headline figures unrounded. Nothing outside this scale should appear.

| Role | Family | Size | Weight | Tracking | Example in mocks |
|---|---|---|---|---|---|
| Onboarding title | SF Pro | 28 px | 590 | -0.022em | "Set up StatGlass" (11) |
| Page title | SF Pro | 22 px | 590 | -0.022em | "Overview", "CPU", "Timeline" (04, 06, 07, 08, 13) |
| Machine name | SF Pro | 20 px | 590 | -0.022em | "MacBook Pro 14-inch (M4 Pro, 2024)" (04) |
| Hero figure | SF Pro Rounded, tabular | 32 px | 400 | -0.022em | CPU total "18%" (07) |
| Large figure | SF Pro Rounded, tabular | 16 to 18 px | 400 | -0.01em to -0.02em | Lane "now" values (06), cluster GHz rings (07) |
| Card figure | SF Pro Rounded, tabular | 15 px | 400 | normal | Popover card headline values (14), CPU stat strip (07) |
| Ring center value | SF Pro Rounded, tabular | 17 px (Power rings) | 400 | -0.02em | "14.8" (08). Overview cards put their headline in the card header at 15 px (D-129) |
| Composer title, popover app title | SF Pro | 16 px, 13 px | 590 | -0.01em | "Widgets" (09), "StatGlass" (14) |
| Card title | SF Pro | 13 px (dashboard), 12 px (popover) | 590 | normal | "CPU", "Per-core load, last 10 minutes" |
| Body and row text | SF Pro | 12 to 13 px | 400 or 510 | normal | Process names, settings rows |
| Secondary text | SF Pro | 11 to 12 px | 400 | normal | Card subtitles ("10P + 4E"), page subtitles, `--color-muted-foreground` |
| Value in a row, stat cell or table | SF Pro, tabular | 11 to 13 px | 400 or 510 | normal | "3.9 GB", "1.1 GHz", PIDs, IP addresses |
| Field label | SF Pro | 11 px | 400 | normal, sentence case | "P-cluster", "Freq", table headers, "Module" |
| Ring label | SF Pro | 9 to 10 px | 400 | normal, sentence case | "Load", "GB used" |
| Axis tick, chart corner label | SF Pro, tabular | 9 to 10 px | 400 | normal | "-60s", "now", "40%", heatmap hour labels |
| Initials chip | SF Pro | 9 px | 400 | normal | Process initial in a 16 px square, 4 px radius, `--color-raised` |

Each size is a `--text-*` token in `src/app/styles/theme.css`: `micro` 9, `caption` 10, `label` 11, `small` 12, `body` 13, `heading` 14, `figure` 15, `title-sm` 16, `figure-lg` 17, `title` 18, `title-lg` 20, `page-title` 22, `display` 28, `hero` 32 (px). Weights are `font-medium` (510) and `font-semibold` (590); tracking is `tracking-title` (-0.022em), `tracking-figure` (-0.02em) and `tracking-snug` (-0.01em).

Nothing in the UI is uppercase. Field labels are sentence case, muted and one size up from the old uppercase labels, and their position next to a value is what marks them as labels. Section titles are sentence case at card-title size.

The menu bar image is the one exception: Rust draws it in bundled JetBrains Mono NL (D-023), and the tray preview in Settings and onboarding uses the same face (`--font-tray`) so it matches. Moving the menu bar to SF needs fixed-width digit cells in the renderer, since `ab_glyph` does not apply the `tnum` feature.

## Layout and spacing

| Element | Value from mocks |
|---|---|
| Dashboard window | 1280 px wide by default; sidebar 220 px; main padding 20 px top, 24 px sides |
| Grid gap between cards | 16 px |
| Card padding | 14 to 16 px; popover cards 12 px |
| Gap inside a card | 12 px (dashboard), 8 px (popover) |
| Popover panel | 360 × 680 px, 22 px radius, cards inset 10 px, 8 px apart |
| Sidebar row | 30 px tall, 8 px horizontal padding, 6 px radius, 10 px icon gap, entry groups separated by `--color-border-subtle`; a labeled group (Utilities, D-153) carries an 11 px `text-fg-faint` heading inside its top hairline, sr-only when collapsed |
| Controls | Icon buttons 28 px square; pills 22 to 24 px tall; buttons 28 px tall |
| Overview grid | One grid under a full-width machine header: the module cards (Battery included when the Mac has one), then Events, Apps, Largest folders, Containers and Other hosts where the host can fill them, flowing into whatever the last module row leaves open (three columns at 1280 px, D-130, D-132). The header's "Overview cards" menu hides and shows cards |

## Card anatomy

Every card is a `<section>` with an accessible name, `--radius-card`, a 1 px `--color-border`, and the corner glow on `--color-card` (or `--color-card-vibrant` in vibrant scopes).

```css
.card {                  /* card.module.css; <Card> applies it */
  --a: var(--color-cpu);  /* module accent */
  --g: 9%;                /* tint */
  --o: 0% 0%;             /* glow origin */
  background:
    radial-gradient(ellipse 80% 100% at var(--o),
      color-mix(in srgb, var(--a) var(--g), transparent) 0%, transparent 60%),
    var(--color-card);
}
.card[data-variant="chart"] { --g: 6%; }   /* chart cards and all popover cards */
```

Hover raises `--g` to 22% and the border to `--color-border-strong` over 300 ms, inside `prefers-reduced-motion: no-preference`. Hover applies only to cards that are a link or open something (Overview module cards open their module page). Non-interactive cards do not react to hover.

### Rotating origins

Each Overview card has an `origin`: CPU `0% 0%`, GPU `100% 0%`, Memory `0% 100%`, Power `100% 100%`, Network `0% 0%`, Disk `100% 0%`. The CPU and Power & Sensors pages set `--o` per section the same way. The rule is that adjacent cards light different corners so the page does not get a uniform wash in one direction. The `CardGrid` component assigns origins by grid index, cycling top-left, top-right, bottom-left, bottom-right, and a card can override it. The machine header uses `100% 0%` at 6%. Popover cards all use `0% 0%` at 6%, because they are stacked in one column and the glow reads as a consistent light source.

### Card header

Left: an 8 px square swatch in the module accent (2 px radius), then the title at card-title size. Right: either the headline value (`.figures-display`) or a muted subtitle ("Pressure", "Used"). One of the two, not both. Popover and Overview cards put the live headline value right, with a muted unit where it needs one (" on battery", and " now" on an Overview card when the range has a fixed end); a warn or critical state sits beside it as a chip with an icon (D-129).

## Motion

Motion tells the reader what changed, and lets a surface settle into place when it appears. On a surface that rewrites itself every second, most changes are obvious without animation, so per-tick updates stay quiet; one-shot moments (a page opening, a control pressed, a state flipping) get the craft (D-086). These rules adapt opendata `DESIGN.md` §10 and its landing-page lift roles to 1 Hz streaming. Tokens and primitives are in `.claude/rules/frontend/motion.md`.

| Change | Treatment | Duration |
|---|---|---|
| A new sample on a streaming chart | Append the point and scroll the series SVG inside an HTML layer; keep the grid and overlays stationary. The path `d` is rewritten once per tick, never tweened | Scroll eases over 150 ms (`--ease-tick`), or jumps when motion is reduced |
| A headline number changes (ring centre, stat-strip figures) | Counts to the new value when it moved 10% or more or changed unit: "10 GB" counts down through the megabytes to "100 MB". Smaller moves, other numbers and a change to or from "—" are replaced in place. No per-digit roll, never a count up from zero on mount. Tabular figures keep width stable | 450 ms, ease-out cubic; instant in Performance mode (D-087, D-088) |
| A value changes state (paused to live, pressure turning critical) | The glyph and word remount and fade in | 150 ms |
| A bar, ring or core tile changes value | `transform: scaleX()` on the bar fill, `stroke-dashoffset` on the ring, background alpha on tiles | 150 ms, `--ease-tick` |
| A chart is waiting for its history (first open, a range over 1 h, a host still sending) | The frame draws at once. Soft light in the accent, strongest at the zero line, crosses the plot from now toward the past, starting after 150 ms. After one pass (1.6 s) a plot at least 60 px high says "Loading history". History a host is still sending is that same light over the part still missing, beside the data already here; only real gaps are hatched (D-167) | 1.6 s a pass (`--motion-sweep`), only while loading; no light in Performance mode and reduced motion, where the words still appear |
| A chart's history has arrived | The data stands still and is uncovered from now toward the past behind a soft edge of the same light; hatched gaps and annotations fade in once the data is there. When only part arrives, only that part is uncovered. Data that came before the light started fades in instead. A chart mounted with data does not animate, and nothing replays when Performance mode or reduced motion later turns off. While loading the chart is `aria-busy` (D-167) | 560 ms (`--motion-wipe`), once; none in Performance mode and reduced motion |
| A dashboard page opens (navigation, first open, another host on a metric page) | The header, then every card one by one in reading order, fades in and rises into place: cards from 8 px, blocks with no card (banners, tables, Settings panels) from 6 px. 20 ms apart, capped at 8 steps. Cards that mount within 800 ms of opening (the chart window, settings) enter as their own batch; anything later is a data update and appears in place (D-139) | Opacity over 210 ms, the rise over 280 ms (`--ease-enter`), once per page |
| An onboarding step opens | Title, body, footer lift in the same way | 280 ms |
| Sidebar selection | One pill slides to the new row (it used to be a fill on each row) | 150 ms |
| Pressing a control | Buttons darken one step; segmented options and the switch thumb squeeze slightly | 150 ms |
| Dialog, menu, tooltip | Fade plus a 0.97 zoom; dialogs also rise 4 px. Exits mirror at 150 ms | 300 ms dialog, 150 ms others |
| Stale stream | The page dims to 50% with a fade | 150 ms |
| Card hover | `--g` and border color | 300 ms |
| Segmented control | Thumb slides | 150 ms |
| Tray icon | No tween; see the tray section | n/a |

The sidebar and title bar never animate in; route changes and window hides have no exit animation.

Path tweening is banned because interpolating between two `d` strings of different length produces wrong intermediate shapes and costs a layout pass per frame. The 150 ms scroll uses Web Animations keyframes without a forced geometry read. A static 3D transform keeps the HTML drawing layer available between ticks; reduced motion and Performance mode disable that promotion. This trades retained drawing surfaces for less repeated layer creation. The [native performance record](tray-performance.md) documents the measured CPU and memory costs.

Animation runs only on visible surfaces. Rust stops a window's live channel when the window is hidden, minimized, occluded or the display sleeps, so nothing renders off screen. In Performance mode, which the user turns on in Settings or macOS Low Power Mode engages, all motion is off: Rust sets a `data-performance` attribute on each window root and every motion token drops to 0 ms (D-088). Being on battery alone changes nothing about motion. When Low Power Mode engaged the mode, the sidebar footer and the popover's interval pill say so, with a hovercard explaining why.

Every transition and keyframe lives inside `@media (prefers-reduced-motion: no-preference)`, as opendata requires. No `opacity: 0` in base rules. There is no JS branch on reduced motion.

## Chart rules

These apply to every live and history chart, in every surface.

| Rule | Detail |
|---|---|
| Gridlines | 1 px `--color-grid`, `vector-effect: non-scaling-stroke`. Horizontal only, at the tick values. No vertical gridlines on streaming charts |
| Baseline | 1 px `--color-axis` at y = 0 |
| Axis labels | SF Pro tabular 9 to 10 px, `--color-fg-faint` for repeat labels (ticks) and `--color-muted-foreground` when the label is the only statement of scale. Right edge labelled "now" on any chart that ends at the present |
| Y scale | Fixed domain for bounded metrics (0 to 100% for load, 20 to 110 °C for temperature). Autoscaled metrics (network, power, popover CPU at 40%) snap the ceiling to a nice step and only shrink after 60 s below the next step down, so the scale does not jitter each tick. The current ceiling is always labelled (the "40%" corner label on the popover CPU chart). Container comparisons share a fitted ceiling for CPU and working set: add 5% above the visible maximum and round upward using the peak's two-significant-digit step (5–15% headroom above the idle floor). Their history window already retains peaks, and changing a workload or paused window must immediately refit the scale; floors are 0.1% CPU and 1 MiB working set |
| Lines and areas | 1.5 px line in the accent (ink in light), area fill a vertical gradient of the accent from 40% to 0. Container comparison lines use 1 px, with the focused line at 2 px, to keep overlapping workloads distinct |
| Figures | Every number drawn in or next to a chart uses `.figures`; the card's headline number uses `.figures-display` |
| Gaps | A missing sample, a sleep period or a series that disappeared is a gap. Gaps are drawn as a hatched band (`repeating-linear-gradient(135deg, …)` in `--color-grid`, 1 px stripes at 7 px) with a label ("Asleep 11:02 to 11:31, not interpolated"); in markup it is the `bg-gap-hatch` utility. Cells too small for that pitch (heat-matrix cells, the Timeline calendar) use the dense variant, 1 px stripes at 4 px (`bg-gap-hatch-dense`, and `strokeHatch` with `DENSE_HATCH_PX` on a canvas). The line breaks at the gap: no segment, no area, no interpolation across it. A hollow dot marks each edge (7 px, 1.5 px stroke in the series ink over the card: `GapEdgeDot`, or `gapEdgePoints` in uPlot); a run of one bucket draws that dot alone. One exception: a container comparison's partial bucket draws its average as a filled 6 px dot beside its vertical range marker, so partial coverage reads apart from a covered lone bucket |
| Min/max envelopes | History charts at a zoom where one pixel covers several buckets draw the avg line plus a 20% min/max band, so a 1 s spike is not hidden by averaging |
| Color is never the only encoding | Every series has a text label next to it or in a legend with its value. Mirrored network bars label up and down with arrows and words. Stacked power uses position plus a hatch for ANE. Heatmap cells carry a tooltip and an accessible name with the value |
| Crosshair | One vertical line synced across all lanes, with a dot on each series and a single tooltip listing every lane's value plus the top processes at that moment |
| Annotations | Pills at the top of the plot area. They must not overlap: when two collide, later ones move to a second row or merge into a "+N" pill. The original Timeline mock showed the overlap this rule prevents (the "14:02 Fans ramped up" pill covers the "06:55 Wake" and "10:12 Docker" markers) |

`ChartFrame` and `ChartGrid` own the plot gutter, aligned y ticks, baseline, and
`WindowTicks` row for live area charts and container comparison/detail history.
The dominant CPU and Containers plots share a 220 px height. Container axes use a
48 px gutter for byte labels (live area charts retain 32 px); labels stay on one
line. Live comparisons use the same five relative time ticks as module pages;
paused retained views use clock times, with dates for multi-day ranges.
`WindowControl` supplies module pages with two shortcuts (`5m`, `1h`) and an
end-aligned range popover. Presets run through 90 days; Relative accepts an amount
and unit, and Date range accepts local start/end times with the timezone shown.
Presets apply immediately; custom edits require Apply. The trigger names the active
range. It uses the existing pill, popover, segmented control, input and button tokens.
Long and fixed ranges query Rust history with a bounded point count. Heatmap cells
retain averages of measured portions with gaps overlaid; line charts break at gaps.
Ranges wider than a day omit repeated gap captions to keep the axis readable, while
retaining the bands and accessible descriptions. A page note distinguishes historical
charts from live headline readings and explains partial app coverage. Module plots
retain their existing average lines and fills; min/max envelopes remain in Timeline
and container history, while module summary peaks still come from Rust.

`HistoryRangeControl` supplies Timeline and Containers with the same segmented
range picker and previous/next/Live navigation. Container comparisons retain
categorical, unfilled 1 px lines for overlapping identities, fitted scales, and
keyboard/pinned detail links. Module area charts keep their existing accent fills
and fixed-domain semantics. These are data-specific differences, not separate
chart chrome.

Container comparisons keep the average as the thin line at every history tier,
including 10 s. A 20% min–max band spans each measured bucket, and its peak is
included in the fitted axis domain. Missing buckets remain empty; partial buckets
use an isolated vertical range marker. The caption names the bucket duration and
both encodings, and the tooltip/table alternative show min/average/max with the
bucket interval. Selected-range rows show peak with a secondary average. These
follow the same aggregation semantics at every range rather than switching the
line from average to maximum when data rolls up.

`BrushOverlay` owns pointer and keyboard range selection for module and container
charts. A selection scopes attribution, never replaces the plotted window: all
marks stay mounted and share `ChartSelectionVeil` outside the selected interval.
Hover remains active during selection. Click the plot, press Escape, use the
table's `SelectionChip`, or click outside the chart/table scope to clear it.
`SelectionSummary` supplies the same selected-range hint, including retained
windows. Containers supplies only its multiline readout and detail links; pinned
tooltip rows and placement stay stable while hover updates their values.

## Accessibility

- Every chart is `role="img"` with an `aria-label` that states what it shows and the current value, for example ("CPU, last 60 seconds", "Upload above the line, download below, last 48 seconds"). The label is updated at most every 10 s so screen readers are not flooded.
- Each Timeline lane (in a dialog) and each container comparison (inline in its card) has a "Show as table" alternative, one `ChartTable`: a row per bucket of the visible range, oldest first, with min, avg and max columns for each plotted series (grouped under the series name when there are several). The time shows seconds when buckets are under a minute and the date when the range spans more than one day. A missing reading is a dash in its cells, a partly measured bucket says "partial" after its max, and a gap where nothing was recorded is its own row naming the gap. Every column sorts; gap rows sort last by value.
- Up and down, P and E, and segment names are always text, not only color or position.
- The status item carries an accessibility label with all values it shows, for example ("StatGlass: CPU 18%, GPU 36%, memory 42%, 61 degrees").
- The 30-day heatmap is a `role="grid"` with arrow-key navigation, and each cell's name is its date, hour and value or "no samples".
- Focus rings use `--color-ring` at 2 px with 2 px offset, on every interactive element including heatmap cells and table headers.
- Text contrast: `--color-muted-foreground` passes 4.5:1 in both themes; `--color-fg-faint` does not and is only used for non-essential repeat labels and disabled controls.
- Reduce Motion, Reduce Transparency and Increase Contrast are honored. Increase Contrast swaps `--color-border` for `--color-border-strong` and `--color-fg-faint` for `--color-muted-foreground`.
- Windows support full keyboard navigation of the sidebar (arrow keys, Enter) and ⌘1 to ⌘9 for the first nine sidebar entries (proposed, not in mocks).

### Process selection

Actionable process tables have a leading checkbox column. A 40 px selection
toolbar appears below the rows only while something is selected, so rows never
move under the pointer when a click or gutter drag starts a selection; a
fixed-height table gives up that space at the bottom. There is no idle hint strip.
Selection uses the neutral `selected` surface and neutral checkbox overrides (in
both themes); module accents continue to encode measured data. The action column
retains its width when hover actions give way to the selection toolbar.
Selected-only review lists exact process names/PIDs and last-observed eligibility;
it does not fabricate historical metric cells. An app row's checkbox stands for the
app's main process. A batch confirmation has a bounded scrolling list and a
persistent footer, and results use one expandable list rather than one toast per
process.
These are intentional additions to the existing dense tables, with unchanged type,
card surfaces and module metric formatting. See v1-local-monitor.md §4.14.

## Tray icon spec

The tray image is rendered in Rust (`tiny-skia` for shapes, `ab_glyph` for text) as an `NSImage` template, so macOS tints it for light, dark and selected menu bars. All glyphs are monochrome; values are encoded by height and text.

| Style | Ships | Content | Geometry |
|---|---|---|---|
| Combined | v1.0 (default) | Three bars (CPU, GPU, memory pressure) plus the hottest SoC zone temperature in text | 17 × 14 pt icon; bars 3 pt wide with a 4 pt gap; unfilled track at 30% opacity; 1 pt corner radius; temperature in mono 4 pt after the bars ("61°") |
| Values | v1.0 | Stacked three-letter vertical labels (CPU, GPU, MEM, BAT, and PWR on the Power item) beside mono values ("18%", "36%", "42%", "14.8W"); temperature is a bare "61°" | Labels at 6 to 6.5 px in a column 1 character wide; values at the menu bar text size |
| Readouts | D-102 | Any of CPU, GPU, Memory, temperature, Power, Network, Disk used, Battery after the bars, in that order. Power: bolt glyph and watts ("14.8W"). Disk: drive glyph and % of the boot volume used ("62%"). Network: the two-line rates | First readout 6 pt after the bars (4 pt for a bare "61°"), 10 pt between readouts. Glyphs 12 pt box centred on the 18 pt image, 3 pt before the value. Bolt: filled, 7 pt wide, the sidebar power path. Drive: 11 × 7 pt rounded rect, radius 1.5, 1.2 pt stroke, 1.5 pt dot 2 pt in from the bottom right |
| Graphs | v1.1 | CPU line sparkline, memory fill gauge with value, network up and down rates stacked | Sparkline 20 samples wide; rates in two lines at 8 px |
| Cores + histogram | v1.1 | Per-core strip (P cores, a 3 pt gap, then E cores; 2 pt bars, 1 pt gap, 16 pt tall) plus a GPU usage histogram of the last 9 samples | As in the content column |

Redraw runs at most every 2 s, or 4 s when backed off on battery, doubled again in Performance mode (D-077, D-088), and stops during display sleep. Values are quantized (bars to the pixel, temperature to 1 °C, percentages to 1%) and the rendered frame is hashed; an unchanged frame is not sent to the status item. The original tray mock specified a "150 ms tween". StatGlass does not tween the tray icon: a tween means 5 to 10 extra image sets per second, each of which costs WindowServer compositing, and the WindowServer budget is under 0.2% CPU. The bars jump to the new value. This deviation is recorded in the risks section of `v1-local-monitor.md`.

The status item's highlighted state (a 22 pt tall pill with 5 pt radius) is native and needs no drawing.

## Anti-slop rules

From opendata's `frontend-design-slop` skill, applied to StatGlass.

- No section kickers. Sentence-case field labels are fine (column headers, KPI labels, the "Modules" and "Menu bar style" control-group labels in onboarding). No uppercase tracked labels anywhere (D-101). A label above a heading that restates it is not.
- No subtitle that restates the title. Page subtitles carry facts: "Apple M4 Pro · 10 performance + 4 efficiency cores", "On battery · 14.8 W system draw · 6:12 remaining".
- The 25% zoom test applies to every page. Each page has one dominant region: the stacked lanes on Timeline, the total chart on CPU, the module grid on Overview.
- The Overview's six identical module cards are a real grid of comparable modules, which is the legitimate case. Events and Apps follow the modules in the same grid (D-130) because a separate row left holes at every width; they come last, so the comparable module cards stay together.
- The corner glow is house style. No other glow: no `box-shadow` halos, no glowing dots. The live dot is a flat 6 px circle, and it does not pulse.
- No accent dot before labels except the module swatch in a card header or legend, where it is the legend key.
- No icons in tinted circles above titles. Sidebar icons stay because they disambiguate entries at a glance.
- No count-up from zero, no hover scale, no springs. Headline numbers count only between two real readings (D-087).
- No marketing words in UI copy. Empty states say what is happening and how long it will take ("First 4 min recorded. History is kept for 30 days on this Mac only.").
- One accent job per view. On a module page the module accent is for data; cyan CTAs appear only in the popover footer, onboarding and Settings actions.

## Screen map

| Screen | Route or window | Components it needs | Ships in |
|---|---|---|---|
| Menu bar strip | Native status item (Rust-rendered); `TrayPreview` in onboarding and Settings | Rust `tray::render`, `TrayPreview` | v1.0 combined and values; v1.1 graphs, cores + histogram, per-module items; readouts after the bars (D-102) |
| Popover, dark | `popover` window, route `/popover` | `PopoverShell`, `PopoverHeader`, `StatusPill`, `IconButton`, `ModuleCard` (popover variant), `StreamArea`, `InlineBar`, `CoreTiles`, `StackBar`, `Legend`, `StatGrid`, `MirrorBars`, `PopoverFooter`, `SelfCpuReadout` | v1.0 |
| Popover, light | same, light | same | v1.0 |
| Overview, dark | `dashboard` window, route `/dashboard/overview` | `DashboardShell`, `Sidebar`, `PageHeader`, `StatusPill`, `MachineHeader`, `CardGrid`, `MetricCard`, `WindowControl`, `ModuleHistoryChart`, `LiveMirrorChart`/`MirrorChart`, `StatList`, `ProcessList`, `InitialChip` | v1.0. GPU and Network process lists v1.2. History charts on the chart window (D-129). "Overview cards" picker (D-132); full Customize mode v2.3 |
| Overview, light | same, light | same | v1.0 |
| Timeline | `/dashboard/timeline` | `PageHeader`, `SegmentedControl`, `RangeNav`, `TimelineLanes`, `TimelineLane`, `Crosshair`, `CrosshairTooltip`, `GapBand`, `AnnotationRow`, `CalendarHeatmap`, `ExportButton` | v1.0 1h and 24h with sleep bands; v1.1 7d, 30d, heatmap, Export CSV; v1.2 event annotations |
| CPU page | `/dashboard/cpu` | `PageHeader`, `SegmentedControl`, `StatStrip`, `StreamArea` (large), `ClusterFreqRing`, `CoreHeatmap`, `ProcessTable` | v1.0 |
| Power & Sensors page | `/dashboard/power`; battery section reused at `/dashboard/battery` | `RingStatCard`, `StatStrip`, `StreamArea` (system line with per-app lines), `HeatMatrix`, `ChartAnnotation`, `BatteryRangeHistory` | v1.0 |
| Widget composer | `/dashboard/widgets` | `ComposerTabs`, `WidgetInspector`, `WidgetLibrary`, `LibraryTile`, `ComposerPreview`, `DropIndicator`, `DragGhost`, `SegmentedControl`, `Switch` | v2.0 popover tab; v2.1 desktop widget tabs |
| Desktop widgets | `board-<displayId>` window, route `/board/:display` | `BoardCanvas`, `WidgetFrame`, `SnapGuides`, `ResizeHandles`, `SizeReadout`, `EditPill`, widget components (`CoreHeatmap`, `MirrorBars`, `RingGauge`, `StackBar`) | v2.1 |
| Onboarding | `onboarding` window, route `/onboarding` | `OnboardingShell`, `ModuleToggleList`, `TrayStyleOption`, `TrayPreview`, `ChipStatus`, `Checkbox` | v1.0 (combined and values options); v1.1 adds the graph-per-module option |
| Empty, sleep gap and unsupported states | States inside `/dashboard/timeline`, module pages and Overview | `CollectingOverlay`, `GapBand`, `UnsupportedNotice`, `MiniModuleCard` | v1.0 |
| Settings | `/dashboard/settings/<tab>` (General, which starts with Updates; Menu bar; Monitoring; History; Access; Feedback), `?focus=<row id>` scrolls to and flashes a row | `SettingsTabs`, `SettingsSearch` (on `SearchField`), `SearchResults`, `SettingsPanel`, `SettingsRow`, `SettingsLink`, `HistoryMeter`, `ModuleSettingsTable`, `Select`, `Switch`, `SegmentedControl` | v1.0; Menu bar panel (preview, bars, readouts, separate items) replaces the per-module select (D-102); tabs, search over `_lib/catalog.ts`, reason links and the storage meter replace the two-column page (`plans/settings-tabs.md`) |
| Popover panel | Component used by `/popover` | as the popover | v1.0 |
| Dashboard sidebar | Component used by every `/dashboard/*` route; the footer's version links to Updates in Settings and reads "v0.18.1 · Update" while one is waiting | `Sidebar`, `SidebarItem`, `SidebarFooter` | v1.0 (Widgets entry hidden until v2.0) |
| GPU page | `/dashboard/gpu` | `StatStrip`, `StreamArea`, `RingStatCard`, `InlineBar`, `StackBar` (frequency residency), `ProcessTable` (v1.2) | v1.0 |
| Memory page | `/dashboard/memory` | `StatStrip`, `StackBar`, `StreamArea`, `Legend`, `ProcessTable` | v1.0 |
| Network page | `/dashboard/network` | `StatStrip`, `MirrorBars`, `InterfaceTable`, `ProcessTable` (v1.2) | v1.0 |
| Disk page | `/dashboard/disk` | `StatStrip`, `MirrorBars`, `VolumeTable`, `ProcessTable` | v1.0 |
| Disk space | `/dashboard/disk-space`, sidebar Utilities group (D-153) | `SpaceView`, `SpaceLastScan`, `SpaceVolumes`, `SpaceReport`, `LargestFolderList` | Implemented (D-114, D-153, D-170) |
| Battery page | `/dashboard/battery` | `RingStatCard`, `BatteryRangeHistory`, `StatStrip` | v1.0 |
| Processes page | `/dashboard/processes` | `ProcessTable` (full), `SearchField`, `SegmentedControl`, `ProcessActions` (row action and context menu with Quit and Force Quit), `Dialog`, toast | v1.0 |
| Containers overview and detail | `/dashboard/containers`, `/dashboard/containers/:engineId/:containerId` | `PageHeader`, `SectionCard`, `SearchField`, `SegmentedControl`, `DockerLocalOnly`, `EngineChooser`, `ContainerTable` (search, grouping, sorting and bounded virtualized scrolling), `ComparisonChart`, `ChartChooser`, `MonitoringDialog`, `HistoryNotice`, `ContainerHistory`, `HistoryControls`, `RetainedHistory`, `ContainerLogs` (bounded tail and Follow); Activity workload review, Storage & cleanup breakdown/table, explicit action dialogs and results. See [Docker UX plan](docker-container-monitoring.md#2-experience-and-visual-direction) and [storage plan](docker-storage-cleanup.md) | Monitoring and storage extension implemented; light/dark browser checks passed; broader runtime and release acceptance remain open |
| WidgetKit widgets | SwiftUI extension `native/StatGlassWidgets` | SwiftUI views reading the widget feed | v2.2 dev build; v3 signed public build |
| Alerts editor | `/dashboard/alerts` | `RuleList`, `RuleEditor` | v2.3 (first built-in rule in v1.2 has no editor) |
| Hosts monitoring grid and machine selection | `/dashboard/hosts`; dashboard sidebar | `HostCard` (This Mac and saved hosts; two ten-minute `HostMetricLane` charts, `StatList` vitals, connection and version state, update progress/failures and rr jobs), `HostSettingsDialog` (connection, mirrored history, updates, Linux agent restart, removal), `UpdateAllDialog`, `AddHostDialog` (including saved-Mac reinstall), `HostSwitcher`, `HostUpdateNotice`, `SshSetupHelp`; `AlertChip`, `StatusDot` and `TruncatedText` share status and overflow treatment | Implemented (D-134); native update and saved-Mac reinstall QA remain open |
| Add host flow | `add-host` sheet | `HostPicker`, `InstallProgress` | v4.0 |

## Component inventory

Components under `src/app/widgets/` are render-only. They take plain props and callbacks, and Biome forbids them from importing transport, stores, router or Tauri APIs. Their data props are JSON-serializable: numbers, strings, booleans, `(number | null)[]` series with `null` for gaps, and millisecond epoch timestamps. No `Date`, `Map`, typed arrays or class instances. That keeps their data contract identical to the widget feed JSON that v2.2's SwiftUI widgets read. The "Widget-safe" column marks those components.

| Component | Description | Widget-safe | Props sketch |
|---|---|---|---|
| `Card` | Glow card shell | yes | `{ accent: ModuleId; origin?: Corner; variant?: 'default' \| 'chart'; labelledBy: string; children }` |
| `CardGrid` | Grid that assigns rotating glow origins | no | `{ columns: number; children }` |
| `MetricCard` | Overview module card: title and headline now value on one row (an optional warn/critical chip beside the value), the module page's lead chart over the chart window (static: no hover or brush, 3 x ticks, gap bands without captions), three or four facts in a two-column `StatList` grid, and the live top-5 list captioned "Now" (D-129) | yes | `{ accent; origin?; title; value; unit?; chart: ReactNode; stats: StatListItem[]; list?: { ariaLabel; rows; note?; caption? }; alert?: { tone: 'warn' \| 'critical'; text }; notice?; href?; onOpen? }` |
| `OverviewEventsCard` | Overview, after the module cards: detector events in the chart range, newest first, at most six, each row a button that opens Timeline on the event's range; a count with range words in the header; warning icon and colour for alert-level events; one muted line each for loading, error, history unavailable and nothing detected (D-130) | no | `{ windowMs; origin }` |
| `OverviewFoldersCard` | Overview, This Mac with Space reports: the five largest actionable folders of the last boot-volume scan (name, category or parent path, size); a row shows the folder in Finder; a footer with "Scanned 3 days ago" and Re-run; without a kept report, a sentence and Run report; while a boot scan runs, its progress and Cancel (D-132) | no | `{ origin }` |
| `OverviewContainersCard` | Overview, This Mac with Docker monitoring on: the five containers with the highest peak CPU or working-set memory over the chart window, a CPU/Memory segment, "N running" or the engine status in the header; a row opens the container (D-132) | no | `{ windowMs; origin }` |
| `OverviewHostsCard` | Overview, once a remote host is saved: the hosts not on screen with live CPU and memory share or their connection state, "N of M connected" in the header; a row switches the dashboard to that host (D-132) | no | `{ origin }` |
| `OverviewAppsCard` | Overview, after the module cards: the top five apps over the chart range from the live ring (up to an hour) or recorded history, ranked by a segmented CPU, Memory, GPU (with per-process GPU) or energy (with per-process energy; "Energy" live, "CPU power" from history); coverage note when the ranking is incomplete (D-130) | no | `{ windowMs; origin }` |
| `ModuleCard` | Popover module card: title, headline value, body slot | yes | `{ module; title; value: string; unit?: string; children }` |
| `RingGauge` | Arc gauge with one or two segments and a centered value | yes | `{ fractions: [number, number?]; value: string; label: string; accent; size: 64 \| 80 \| 104 }` |
| `ClusterFreqRing` | RingGauge variant: GHz value, max, active % below | yes | `{ cluster: 'P' \| 'E'; ghz: number; maxGhz: number; activePct: number; accent }` |
| `RingStatCard` | Ring plus title, description and one key/value | yes | `{ title; description; ring: RingGaugeProps; kv: { label; value } }` |
| `InlineBar` | Label, value, horizontal bar | yes | `{ label; value: string; fraction: number; accent; rampStep?: 1..4 }` |
| `StackBar` | Composition bar, 10 px with 1 px gaps, with legend: memory, power, and frequency residency (each busy state a step of the accent, idle the track, `legendColumns={1}`) | yes | `{ segments: { key; label; value: string; fraction; step: 1..4 \| 'hatch' \| 'track' \| 'none'; color? }[]; accent; showLegend; legendColumns?: 'inline' \| 1 \| 2; ariaLabel? }` |
| `Legend` | Swatch, label, value rows | yes | `{ items: { label; value?: string; step: 1..4 \| 'hatch'; dashed?; onFocus?; onBlur?; onClick?; pressed? }[]; accent; columns: 1 \| 2 }` |
| `StatGrid` | Two or three tabular KPI cells with field labels | yes | `{ items: { label; value: string; unit?: string }[] }` |
| `StatStrip` | Page-level KPI strip above a chart | yes | `{ hero?: { value; unit }; items: { label; value; muted?: boolean; swatch?: step }[] }` |
| `StreamArea` | Live area or line chart, scrolls with translateX | yes | `{ series: { key; values: (number \| null)[]; step: 1..4; fill?; edges?; dash?; weight?; opacity? }[]; annotations?; tEndMs: number; intervalMs: number; yMax: number \| 'auto'; accent; height; ariaLabel }` |
| `MirrorBars` | Up bars above a baseline, down below | yes | `{ up: (number \| null)[]; down: (number \| null)[]; intervalMs; accent; ariaLabel }` |
| `CoreTiles` | Per-core load tiles grouped by cluster | yes | `{ clusters: { name: string; freqGhz: number; cores: { id: string; load: number }[] }[] }` |
| `HeatMatrix` | Metric over time, one row per series, one cell per bucket; tint scales over a fixed domain | no (`formatNow` is a function) | `{ rows: { id; label; group?; title?; now: number \| null; buckets: (number \| null)[] }[]; scale: { min; max }; formatNow: (v: number) => string; labelWidth?; bucketMs; windowMs; endMs?: number \| null; gaps?: GapSpan[]; accent; ariaLabel }` |
| `CoreHeatmap` | Per-core load over time, one row per core (CPU wrapper over `HeatMatrix`) | yes | `{ cores: { id; cluster: 'P' \| 'E'; now: number; buckets: (number \| null)[] }[]; bucketMs: number; windowMs: number }` |
| `ChartAnnotation` | Labelled marker line inside a chart | yes | `{ tsMs; label }` |
| `ProcessList` | Compact top-5: initial chip, name, value | yes | `{ rows: { initial; name; value: string }[] }` |
| `ProcessTable` | Sortable, virtualized live process table; opt-in shared selection | no | `{ rows; columns; sort; onSort; selectable?; height }` |
| `ProcessSelectionSurface`, `ProcessSelectionRow` | Shared selection, held order, checkboxes, keyboard/gutter drag, context menus, counted actions, review and batch results for live and grouped usage rows | no | `{ rows: { key; parentKey?; label; targets }[]; allTargets; scopeKey?; orderKey?; children }` |
| `InterfaceTable`, `VolumeTable` | Network interfaces and disk volumes, sortable by every value column | no | `{ rows }` |
| `useDataTable`, `useColumnSort`, `useRowHold`, `useGroupedRows`, `DataTableHead`, `DataTable`, `DataTableCells`, `MeterCell`, `ChartTable`, `FullWidthRow` | The shared table layer on TanStack Table v9 (`components/data-table/`). Every client-sorted table goes through it. Every scalar column sorts by default: first click descending, or ascending for left-aligned text, and a second click flips. Gaps sort last in both directions, ties keep key order, and live tables hold row order while the reader is in them: on hover (unless `pointer: false`), while keyboard focus (`:focus-visible`) is inside, or while the owner passes `when` (an open menu, a pending action). A mouse click that focuses a row holds only until the pointer leaves, and a keyboard hold ends once focus is no longer inside, including when the focused row unmounts. `useRowHold` is the same hold for a surface outside `useDataTable` (the process selection surface). `useGroupedRows` groups a body's sorted (and held) rows under group rows in that order, with collapsed groups keeping their row and count. Remainder and synthetic rows go in `after` and never sort. Empty and footnote rows are plain `empty`/`footnote` content that `DataTable` spans across every column (`extraColumns` counts a selection gutter or actions column); `empty` is 12 px at row height, `footnote` 11 px and wrapping, neither highlights on hover. Bodies that render their own rows use `FullWidthRow` with the same two tones. Rust-ranked top-N tables use `manualSorting` with a ranked header. Column groups get a spanning header row. A bar-plus-figure cell (process % CPU and % GPU, app shares, cgroup CPU and memory, storage share) is `MeterCell`: a 48 px `MeterTrack` in the module color or card accent, then the figure right-aligned in a fixed slot (44 px for a percent, at least 120 px for used / limit, the " / limit" muted), so bars and figures line up at 1 Hz. Containers now is the exception: its right-aligned Memory column sits after CPU, where a leading track reads as CPU's, so the limit track follows the figure in a 48 px slot every live row keeps (empty without a limit), the header and avg line inset by that slot, and the narrow (≤ 480 px) layout drops the track. A chart's "Show as table" is `ChartTable` (see Accessibility): the Time column stays put (sticky, on the surface's background) while value columns scroll, and the scroll region is a labelled, focusable `section`. Static tables (selected processes) use the `ui/table` primitives directly | no | `useDataTable({ data; columns; getRowId; tiebreak?; sorting?; onSortingChange?; initialSorting?; manualSorting?; hold?: { pointer?; when? } })` → `{ table; rows; holdProps; hovered; release }` (spread `holdProps` on the element wrapping the rows; call `release` when that element unmounts under a mounted owner); `useRowHold({ pointer?; when? })` → `{ held; hovered; holdProps; release }`; `useGroupedRows({ rows; grouped; groupOf; getRowId; collapsed })` → rows with group rows (`getIsGrouped()`, `subRows.length`); `useColumnSort(sort, onSort, ids)` → `{ sorting; onSortingChange }`; `DataTable({ table; rows; renderRow?; after?; empty?; footnote?; extraColumns?; virtual?; variant?: 'default' \| 'plain'; className? })` (`plain` keeps the last row's border, for rows that draw their own); `FullWidthRow({ colSpan; tone?: 'empty' \| 'footnote'; className? })`; `MeterCell({ fraction; fill; figure?: 'percent' \| 'ratio'; className?; children })`; `ChartTable({ label; series: { id; label; format }[]; rows: ({ kind: 'bucket'; t; values: ({ min; avg; max; partial? } \| null)[] } \| { kind: 'gap'; t; label })[]; bucketMs; fromMs; toMs; surface: 'card' \| 'popover'; className? })`; column `meta: { align; className?; cellClassName?; ranked? }` |
| `InlineMessage`, `QueryNotice` | One line of state at 12 px secondary text (`components/inline-message.tsx`, `query-notice.tsx`). `status` is `--color-muted-foreground` with `role="status"` (loading, empty, results, and data unavailable for an expected reason: history off, a capability absent, not supported on this host); `error` is `--color-destructive` with `role="alert"`, for a read or command that failed. A line that covers both picks by error kind with `errorTone` (`@core/command-error`), so the same failure reads the same way everywhere; `note` is a standing explanation with an info icon and no live role (`AppsNote` wraps it). `className` is layout only. `QueryNotice` shows a query's line in a fixed order: pending, then failed (its tone by `errorTone`, and still shown beside held data after a failed refetch), then empty; with data and no failure it shows nothing. Failure text comes from `commandErrorText` | no | `InlineMessage({ tone: 'status' \| 'error' \| 'note'; className?; children })`; `QueryNotice({ query; loading; error: ReactNode \| (error) => ReactNode; empty?; className? })` |
| `ConfirmDialog`, `ReviewList` | Every yes/no confirmation before an action (`components/confirm-dialog.tsx`): an `alertdialog` in the Dialog look with no close button, so an outside click never dismisses it and Cancel takes the first focus. `lockWhileBusy` keeps it open while the action runs (Cancel disabled, Escape ignored). What the action touches goes in `items`, a bounded scrolling list at 12 px with hairline dividers, the label left and its state (exclusion, result) right, failures in destructive text. A multi-step review that needs its own body (Docker cleanup) stays a `Dialog` but takes `role="alertdialog"`, blocks outside clicks and uses `ReviewList` | no | `ConfirmDialog({ open; onOpenChange; title; description; confirmLabel; confirmVariant?; onConfirm; busy?; lockWhileBusy?; cancelLabel?: ReactNode \| null; items?: ReviewItem[]; itemsLabel?; confirmDisabled?; className?; children? })`; `ReviewItem { key; label; note?; status?; tone?: 'muted' \| 'error' }` |
| `Popover`, `DropdownMenu`, `ContextMenu` | shadcn new-york primitives (`components/ui/`) on Radix, one surface each: `bg-popover`, 1 px border, `shadow-md` (none in dark), fade plus 0.97 zoom at `--motion-fast`, 6 px from the trigger. Popovers are panels (`rounded-card`, 12 px padding, 12 px text; the range picker, timeline event groups). Menus are lists (`rounded-md`, 4 px padding, 13 px items, accent highlight); checkable items show a check indicator in a left gutter, never a text mark. Never use the raw Radix parts in routes | no | shadcn APIs: `PopoverContent({ align?; sideOffset? = 6; className? })`, `DropdownMenuContent({ align?; sideOffset? = 6 })`, `DropdownMenuItem`, `DropdownMenuCheckboxItem({ checked; onCheckedChange })`, `DropdownMenuSeparator` |
| `AlertChip` | Warning triangle or critical octagon with status text; label size uses an 11 px word and 12 px icon, small uses 12 px and 14 px; icon-only is decorative beside an existing state label | yes | `{ tone: 'warn' \| 'critical'; text; size?: 'label' \| 'small'; iconOnly?: boolean }` |
| `StatusDot` | Shared connection mark: 6 px live or idle dot, pause glyph, or hollow stale dot; the caller supplies the state word | yes | `{ state: 'live' \| 'idle' \| 'paused' \| 'stale'; className? }` |
| `TruncatedText` | Single-line ellipsis; only overflowing text gains a keyboard stop and a tooltip containing its full text | no | `{ text; className?; as?: 'span' \| 'p' }` |
| `InitialChip` | 16 px initial for a process | yes | `{ text: string }` |
| `TimelineLanes` | Lane stack with shared x axis, crosshair and gap bands | no | `{ range: { fromMs; toMs }; tier; lanes: TimelineLaneProps[]; gaps: { fromMs; toMs; kind }[]; annotations; onCursor }` |
| `TimelineLane` | One metric's line and area with label column | no | `{ metric; label; nowValue; sub; color; points: { tMs; min; avg; max }[]; domain; mirrored?: boolean }` |
| `CrosshairTooltip` | Values at cursor plus top processes then | no | `{ tMs; resolutionLabel; rows: { label; value; color }[]; processes: { initial; name; value }[] }` |
| `GapBand` | Hatched band with label | yes | `{ fromMs; toMs; label }` |
| `ChartLoading` | The loading mark: a 1 px track on a chart's baseline with the scanning accent segment. `StreamArea`, `MirrorBars` and `HeatMatrix` render it from their `loading` prop | yes | `{ className? }` |
| `AnnotationRow` | Non-overlapping annotation pills | no | `{ items: { tMs; kind: 'sleep' \| 'wake' \| 'event'; label }[] }` |
| `CalendarHeatmap` | 30 days × 24 hours grid | no | `{ days: { dateIso; hours: (number \| null)[] }[]; metric: 'cpu' \| 'temp'; vmax; selected?: { dateIso; hour }; onSelect }` |
| `SegmentedControl` | Radix ToggleGroup styled as pill track | no | `{ options: { value; label }[]; value; onChange; size: 'sm' \| 'md'; ariaLabel }` |
| `StatusPill` | Dot plus short label | yes | `{ state: 'live' \| 'paused' \| 'stale'; label }` |
| `Sidebar`, `SidebarItem` | Dashboard navigation with live values; `attention` is a bordered count (a dot when collapsed) for something that needs the user, such as hosts behind this Mac; `busy` is a still live dot in the value slot for work in progress, such as a running space scan; a group's `label` titles it | no | `{ groups: { label?; items: { route; label; icon; value?: string; attention?: { count; label }; busy?: { label } }[] }[]; active }` |
| `MachineHeader` | Illustration plus spec grid | no | `{ hostInfo: HostInfo; uptimeMs; lastWakeMs }` |
| `PopoverHeader`, `PopoverFooter` | App title, interval pill, pause, settings; CTA row and self-CPU readout | no | `{ hostName; uptimeMs; intervalMs; paused; onPause; onSettings; onPerformanceSettings }`, `{ selfCpuPct; onOpenDashboard; onProcesses }` |
| `StatGlassMark` | The brand mark (4 x 4 heat grid in the CPU accent, `brand/statglass-icon.svg`): popover header, onboarding title, top of the dashboard sidebar | no | `{ className }` |
| `TrayPreview` | Simulated menu bar drawn from a `TrayLayout` (`trayLayout(menuBar, enabled, readings, units)`) | no | `{ layout: TrayLayout; clock?: string }` |
| `TrayStyleOption` | Selectable card with TrayPreview | no | `{ style; title; description; recommended?: boolean; selected; onSelect }` |
| `ModuleToggleList` | Module rows with swatch, description, switch | no | `{ modules: { id; label; description; enabled; available }[]; onToggle }` |
| `SettingsRow` | Label, optional sub, control slot; `id` is its catalog row (`data-settings-row`), `nested` indents it under the row it depends on, `part` ties untagged context to a catalog row for search | no | `{ label; sub?: ReactNode; htmlFor?; children; id?; nested?: boolean; part? }` |
| `CollectingOverlay` | Empty-history notice over lanes | no | `{ startedMs; recordedMs; retentionDays }` |
| `UnsupportedNotice` | Unknown-chip explanation with dump action | no | `{ modelId; hiddenModules: ModuleId[]; onShareDump }` |
| `WidgetInspector`, `WidgetLibrary`, `ComposerPreview` | Composer panes | no | Defined in v2.0 against the widget manifest |
| `WidgetFrame`, `SnapGuides`, `ResizeHandles`, `SizeReadout`, `EditPill` | Desktop widget edit mode | no | Defined in v2.1 |
