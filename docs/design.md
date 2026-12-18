# Cipher design system: editorial glass

As built in phase 1 (`web/src/index.css` holds the tokens). After the user approves the look, this
file is binding for `web/`. Change a token here and in `index.css` together.

## Idea

Cipher hides data in plain sight, so the interface works like a well-made financial magazine seen
through frosted glass. **Editorial** gives authority: serif headlines, large numerals, hairline
rules. **Glass** gives depth and the sense of looking *through* a protective layer. The **decrypt**
gives the brand its moment: masked values scramble and settle whenever the role changes.

The accent is **cipher cyan**, taken from the brand logo on 2026-12-18 (it replaced signal amber),
and the same hue draws the mask bars, so "the brand colour" and "something was hidden here" are one
idea. The neutrals are the logo's navy-black and brushed steel.

Avoid: purple or indigo "AI" gradients, neon glows, glass on glass, blur used as a substitute for
hierarchy, numbered section kickers (`01 / DISCOVERY`), and em-dashes in UI copy.

## Brand mark

`web/src/components/Logo.tsx` draws the mark (steel C, cyan orbit, cyan database) and the wordmark
(CIPHER in wide caps, the E as three cyan bars). The mark uses theme tokens, so its steel turns to
dark ink on the light theme. The same geometry is in `web/public/favicon.svg` (on a dark tile, so it
reads on light and dark tab bars) and in the boot loader in `web/index.html`. PNG icons
(`favicon-32.png`, `apple-touch-icon.png`, `icon-192.png`, `icon-512.png`) are rendered from
`favicon.svg`; render them again if the mark changes.

## Colour tokens (dark base theme)

```css
@theme {
  --color-abyss:      #05080d;   /* page base under the aurora */
  --color-panel:      #0c121a;   /* solid fallback for reduced transparency */

  --color-ink-1:      #eaf0f5;   /* primary, steel highlight */
  --color-ink-2:      #a5b1bf;   /* secondary */
  --color-ink-3:      #6f7c8c;   /* muted, captions */

  --color-accent:     #22c8e5;   /* cipher cyan: actions, focus, selection, mask bars */
  --color-accent-ink: #021318;   /* text on accent */

  /* sensitivity */
  --color-pii:        #e2a3ff;   /* PII_HIGH */
  --color-fin:        #f2d35b;   /* FINANCIAL_CONFIDENTIAL */
  --color-review:     #ffab70;   /* NEEDS_REVIEW: orange, so it never reads as the cyan accent */

  /* decisions: MASKED uses --color-accent */
  --color-allowed:    #5ee6b0;
  --color-denied:     #ff7b7b;
}

:root {
  --glass:        rgb(255 255 255 / 0.045);
  --glass-strong: rgb(255 255 255 / 0.075);
  --glass-edge:   rgb(255 255 255 / 0.09);
  --glass-hi:     rgb(255 255 255 / 0.16);
  --hairline:     rgb(255 255 255 / 0.08);
}
```

Aurora blooms (CSS only, not tokens): ocean `rgb(14 116 160 / .42)` top left, deep navy
`rgb(16 52 110 / .45)` right, cyan `rgb(34 200 229 / .2)` small and low.

A semantic colour is always paired with a label or icon; colour alone never carries meaning. Never
hard-code a colour in a component: use the Tailwind token (`text-pii`, `bg-accent/10`, ...).

**Light theme: "cool paper".** `:root[data-theme="light"]` in `index.css`: page `#edf2f6`, white
frosted cards, ink `#0b1520`, accent deepened to `#0a7f99` (4.6:1 with white text), and the semantic
hues deepened to pass contrast. The saved choice is applied in `index.html` before first paint.

**Theme switch.** `ThemeToggle.tsx` runs the swap inside a View Transition: the new theme spreads
from the toggle as a circle with a 64px feathered edge (a radial mask grown through the registered
property `--vt-reveal`, 760ms). Never blur the snapshot: it smears text and drops frames. While the
swap is captured, `.theme-swapping` turns CSS transitions off, so `transition-colors` elements land
on their new colours at once. Without the API, `.theme-fading` crossfades colours for 320ms. With
reduced motion, the reveal becomes a 240ms crossfade.

**Bulk review.** Discovery's "Review all" panel (security admin only) proposes a decision for
every `NEEDS_REVIEW` column (`web/src/lib/autoReview.ts`), lists each with a one-line reason and a
checkbox, and applies them through the normal review endpoint with a progress bar. Proposals lean
strict: anything that may hold a person's details becomes PII high.

**Loading.** The boot loader in `index.html` paints before any script: the C draws itself, the
database layers light in turn, a comet runs the orbit (behind the C on its far side) and pixels
dissolve to the right. `useDismissBoot` (`web/src/lib/boot.ts`) fades it out once the session is
known, after at least 700ms. Panel placeholders use `.skeleton`, a cyan glint over the bars.

## Surfaces

| Layer | Recipe |
|---|---|
| Canvas | `--color-abyss`, the aurora (fixed, `pointer-events: none`, drifting 42s and 38s), and grain (SVG `feTurbulence`, opacity .07, fixed). Neither repaints on scroll. |
| Panel (`.glass`) | `--glass`, `backdrop-filter: blur(22px) saturate(140%)`, 1px `--glass-edge` border, inset top highlight `--glass-hi`, shadow `0 24px 60px -24px rgb(0 0 0 / .65)`. Radius 20px. |
| Control | Radius 12px (`rounded-xl`), inner ring `ring-white/8`, no blur. Pills (chips, badges) are full radius. |
| Nesting | **At most one level of blur.** Content inside a panel uses hairlines and spacing, never another glass layer. |

`prefers-reduced-transparency: reduce`: panels become `--color-panel` with no blur, aurora at 40%.
`prefers-reduced-motion: reduce`: the aurora stops, the decrypt is skipped.

## Type

| Role | Font | Size | Notes |
|---|---|---|---|
| Display | Newsreader (variable, optical size) | 54/58 desktop, 40/43 phone | Page titles. One accent word in *italic*, coloured `--color-accent`. |
| Numeral | Newsreader | 56 desktop, 44 phone, tabular | Overview stats |
| Kicker | Geist Mono | 11/16, uppercase, +0.14em, `--color-ink-3` | One per page, above the title, plain words only (`ROLE COMPARISON`) |
| UI | Geist | 15 deck, 13 to 13.5 controls and body | |
| Data | Geist Mono | 12.5 to 13.5, tabular | SQL, cell values, hashes, timestamps |

All self-hosted through `@fontsource-variable/*`, so the demo works offline.

## Signature components

### MaskedValue (`web/src/components/MaskedValue.tsx`)

The one place masking becomes visible. Input: the **server's** masked string plus the action that
was applied. It never receives an unmasked value it isn't entitled to.

- `FULL`: plain mono text. Numbers are formatted as rupees (`₹14,694.85`) only for
  `FINANCIAL_CONFIDENTIAL` columns (`currency` prop); IDs stay plain.
- `PARTIAL`: each run of mask characters renders as one rounded `.mask-bar` (`--color-accent` at
  30%) of the same width in `ch`; revealed characters render as text.
- `REDACT`: one bar `width` ch wide with the tooltip "Redacted by policy" and a screen-reader label.
- `HASH`: `tok_…` in `--color-ink-2` with a dotted underline.
- `SCRUB`: free text with each `[PHONE]`, `[PAN]`, `[CARD]`, `[EMAIL]`, `[AADHAAR]` token drawn as a
  small `--color-pii` chip.
- `null`: muted `null`.

Known gap: `PARTIAL` uses `X` as the mask character, so a revealed `X` (possible in a PAN) would be
drawn as a bar. Phase 3 should return `show_first` / `show_last` per column so the UI doesn't have
to guess.

### Decrypt transition

When the role changes, each cell scrambles through random glyphs from
`ABCDEFGHJKLMNPQRSTUVWXYZ0123456789#%&*` (same-width mono characters, so nothing shifts) and settles
left to right on the server value over 280 to 520ms, staggered 18ms per column and 6ms per row,
capped at 200ms of stagger. Glyphs are **random**, never derived from any value. Frames are written
straight to the DOM from `requestAnimationFrame` (no React state per frame), and a timer always
finishes the transition even if the tab is hidden. Reduced motion skips it.

### Label chip, decision badge, action tag (`web/src/components/ui.tsx`)

- Label chip: mono, uppercase, full pill, tinted 10% with a 25% inner ring: `PII HIGH`, `FINANCIAL`,
  `REVIEW`.
- Decision badge: `ALLOWED` (allowed), `MASKED` (accent), `DENIED` (denied), mono on a 10% tint.
- Action tag: the masking action in plain words (`Partial last 4`, `Totals only groups of 5+`).

## Layout

- Desktop: a 216px left rail (wordmark, seven sections, a one-line safety note at the bottom) and a
  top bar with the **engine toggle** (SQLite / PostgreSQL) and the **session chip**.
- Phone (under 768px): the rail becomes a sticky, horizontally scrolling tab strip under the
  wordmark; the active tab scrolls into view. Every multi-column grid collapses to one column.
  Wide tables scroll inside their panel, never the page.
- Content max width 1480px, 12-column grid, 24px gaps.
- Each page opens editorially: kicker, serif display title, a one-line deck in `--color-ink-2`, and
  a "Sample data" tag while the screen runs on mock data.

## Motion

Motion (`motion/react`). Ease `cubic-bezier(.2,.8,.2,1)`. Page changes: 8px rise plus fade, 220ms.
The active rail item and segmented controls slide with a spring (`layoutId`). Chart bars grow once
on load. Nothing loops except the aurora. Everything honours `prefers-reduced-motion`.

## Components

Built in house on Tailwind v4 so far (Glass, PageHeader, PanelTitle, Segmented, Button, SqlBlock,
EmptyState). Phase 4 adds CodeMirror 6 for SQL with a theme from these tokens, and TanStack Table for
large grids. Icons: Phosphor only, regular weight, fill for the active item.

## Accessibility

- Body text on glass reaches 4.5:1 at the brightest aurora point. Check with a screenshot.
- Focus: a 2px `--color-accent` outline with a 2px offset on every interactive element.
- Every semantic colour is paired with text. Masked values carry a screen-reader label
  ("5761, 6 characters hidden").
- Segmented controls are `radiogroup`s; the rail uses `aria-current="page"`.

## Brand

The logo arrived on 2026-12-18. See "Brand mark" above: the rail shows the mark and the CIPHER
wordmark, and the boot loader animates the mark.

## Themes (added 2026-12-18)

Light is the default for new sessions. Dark is available from the theme switch. Both live in `web/src/index.css`: `@theme` holds the
dark tokens and `:root[data-theme="light"]` overrides them. Use `fg/…` for tints and `sink/…` for wells,
never `white/…` or `black/…`, so both themes work. The top-bar switch (`ThemeToggle`) spreads the new
theme out of the button with the View Transitions API (details under "Theme switch" above); reduced
motion gets a short crossfade.
