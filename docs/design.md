# Cipher design system: editorial glass

Draft for phase 1. After the user approves the three sample screens, this file is updated with the
final values and becomes binding for `web/`.

## Idea

Cipher hides data in plain sight, so the interface works like a well-made financial magazine seen
through frosted glass. **Editorial** gives authority: serif headlines, large numerals, hairline rules
and numbered sections. **Glass** gives depth and the sense of looking *through* a protective layer.
The **decrypt** gives the brand its moment: masked values scramble and settle whenever the policy
changes.

Avoid: neon cyberpunk, purple-gradient SaaS clichés, glass on glass on glass, and blur used as a
substitute for hierarchy.

## Colour tokens (dark, primary theme)

```css
:root {
  /* canvas */
  --abyss:        #07090F;   /* page base under the aurora */
  --aurora-1:     #4B4BE8;   /* indigo bloom, top-left */
  --aurora-2:     #0FA5A0;   /* teal bloom, right */
  --aurora-3:     #E2683C;   /* ember glint, low and small: warmth, used sparingly */

  /* glass */
  --glass:        rgb(255 255 255 / 0.045);
  --glass-strong: rgb(255 255 255 / 0.075);   /* active panels, popovers */
  --glass-edge:   rgb(255 255 255 / 0.09);    /* 1px border */
  --glass-hi:     rgb(255 255 255 / 0.16);    /* top-edge highlight */
  --hairline:     rgb(255 255 255 / 0.08);
  --solid-panel:  #10131C;                    /* fallback for reduced transparency */

  /* text */
  --ink-1: #EEF0F6;   /* primary */
  --ink-2: #A9AEC0;   /* secondary */
  --ink-3: #6E7489;   /* muted, captions (large text only on glass) */

  /* action */
  --accent:       #8B8BFF;   /* buttons, focus, selection: "cipher indigo" */
  --accent-ink:   #0B0D1A;   /* text on accent */

  /* semantic: sensitivity */
  --pii:          #D79BFF;   /* PII_HIGH: orchid */
  --fin:          #F2BE5C;   /* FINANCIAL_CONFIDENTIAL: brass */
  --review:       #9DB8FF;   /* NEEDS_REVIEW: ice, dashed border */

  /* semantic: decisions */
  --allowed:      #5FE0A6;   /* mint */
  --masked:       #8B8BFF;   /* indigo (same family as accent) */
  --denied:       #FF7A7A;   /* coral */
}
```

Columns with both labels use a 135° gradient chip from `--pii` to `--fin`. A semantic colour is
always paired with a label or icon; colour alone never carries meaning.

**Light theme (stretch): "paper".** Base `#F3F0E8`, ink `#14161F`, glass `rgb(255 255 255 / 0.55)`
with `blur(24px)`, and the aurora at 35% opacity. The semantic hues deepen to pass contrast: pii
`#8A3FC7`, fin `#9A6400`, allowed `#16794D`, denied `#B8322B`.

## Surfaces

| Layer | Recipe |
|---|---|
| Canvas | `--abyss`, plus two large blurred radial blooms (`--aurora-1`, `--aurora-2`) drifting over 40s, plus a small `--aurora-3` glint, plus **grain** (SVG `feTurbulence`, 6% opacity, `mix-blend-mode: overlay`). |
| Panel | `background: var(--glass)`, `backdrop-filter: blur(22px) saturate(140%)`, `border: 1px solid var(--glass-edge)`, inner top highlight `inset 0 1px 0 var(--glass-hi)`, shadow `0 24px 60px -24px rgb(0 0 0 / .65)`. Radius 20px. |
| Control | Radius 12px, `--glass-strong` on hover, no blur (cheaper). |
| Nesting | **At most one level of blur.** Content inside a panel uses hairlines and spacing, never another glass layer. |

`@media (prefers-reduced-transparency: reduce)`: panels become `--solid-panel` and the aurora is
dimmed to 40%.

## Type

| Role | Font | Size / line height | Notes |
|---|---|---|---|
| Display | Instrument Serif | 56/60, 40/44 | Page titles; italics used for one accent word ("*who* sees what") |
| Numeral | Instrument Serif | 72/72, tabular | Overview stats, integrity counts |
| Kicker | JetBrains Mono | 11/16, uppercase, +0.14em tracking, `--ink-3` | `01 — DISCOVERY` |
| UI | Instrument Sans | 14/20, 13/18 | Body, controls, table headers (500 weight) |
| Data | JetBrains Mono | 13/20, tabular | SQL, cell values, hashes |

All three fonts are free on Google Fonts. Self-host them (`@fontsource`) so the demo works offline.

## Signature components

### MaskedValue

The one place masking becomes visible. Input: the **server's** masked string plus the action that
was applied.

- `FULL`: plain mono text.
- `PARTIAL`: hidden characters render as small rounded bars (`--masked`, 35% opacity, 0.6em wide);
  revealed characters render as text: `▮▮▮▮▮▮2345`.
- `REDACT`: one continuous rounded bar the width of the original column, plus a lock glyph on hover
  with the tooltip "Redacted by policy *support v4*".
- `HASH`: `tok_a8f2…` in `--ink-2` with a dotted underline; copyable.
- `AGGREGATE_ONLY` (suppressed group): `≤k` chip in `--fin`.
- `DENIED` column: the header shows a coral strike-through and the cells are empty.

### Decrypt transition

When the role or policy changes, each cell whose value changed scrambles through the glyphs
`A–Z 0–9 ░ ▒ ▓ ◆ ◇` for 280–520ms (staggered 18ms per column and 6ms per row, capped at 600ms total),
then settles on the new server value, left to right. Scramble glyphs are **random**. They are never
derived from any value, and the client only ever has masked strings.
`prefers-reduced-motion`: a 120ms crossfade instead.

### Sensitivity chip

A pill with a 6px dot and the label in Kicker style: `● PII_HIGH`, `● FINANCIAL`, `◌ REVIEW`
(dashed). Confidence is shown as a 2px bar under the chip.

### Decision badge

`ALLOWED` (mint), `MASKED` (indigo), `DENIED` (coral). Mono and uppercase, with a soft-tinted
background at 12% opacity.

## Layout

- A left rail (72px icons, expanding to 232px) on glass, with a top bar showing the **engine pill**
  (SQLite / PostgreSQL), the **role pill** (from the session, read-only) and the user menu.
- Content max width 1440px. 12-column grid, 24px gutters. Sections are separated by a hairline and a
  kicker, not by more boxes.
- Each page opens editorially: a kicker, a serif display title, then a one-line deck in `--ink-2`.

## Motion

Use Motion (framer-motion). Ease `cubic-bezier(.2,.8,.2,1)`, durations 160 / 240 / 400ms. Panels
enter with an 8px rise plus fade. Aurora drift is CSS only. Nothing loops except the aurora.
Everything honours `prefers-reduced-motion`.

## Components

shadcn/ui primitives (Button, Select, Tabs, Dialog, Tooltip, DropdownMenu, Switch, Toast), restyled
to these tokens. TanStack Table for grids, CodeMirror 6 for SQL (custom theme from these tokens),
Recharts for charts (lines 1.5px, no gridlines except hairline baselines).

## Accessibility

- Body text on glass must reach 4.5:1 contrast **at the brightest aurora point**. Check it with a
  screenshot, not just the token value.
- Focus: a 2px `--accent` ring with a 2px offset on every interactive element.
- Every semantic colour is paired with text.
- Every screen works by keyboard. The role-comparison grid is navigable with the arrow keys.

## Brand

The wordmark is a placeholder until the logo arrives: **Cipher** in Instrument Serif italic, with a
mono bracket glyph `⟦ ⟧` around a single masked bar. Logo animation is planned for phase 5.
