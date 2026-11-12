# Glint

Glint lives in the MacBook notch and does work on your Mac. The design system is built around that one object: a black notch that glows, opens into a pane of tinted Liquid Glass, and tells you what your tasks are doing without making you ask.

The same values ship as code in the monorepo's `packages/design` (`@glint/design`). The desktop app and the website both import them, so a change made there reaches both.

## Voice

- Say what happened, with the number: "Downloads uses 2.1 GB", not "Task complete".
- Name things the way people do: *tasks*, *folders*, *commands*, never *jobs* or *tool calls*.
- Ask plainly when Glint needs you: "1 task needs you", with the exact command shown.
- Headlines are at most 8 words. Results lead with the answer; details come second.

## Colour

The brand is the two colours of the Glint icon: **cyan** (`glint-cyan`) and **yellow** (`glint-yellow`). Everything else is ink (dark) or paper (light).

- **Cyan** is the action colour: primary buttons, links, focus and progress. On light surfaces use `glint-cyan-ink` for text and fills; on a cyan fill, text is `glint-on-cyan`.
- **Cyan also means working**: the working glow and the spinner.
- **Yellow / amber means "needs you"**: the attention glow, the **!** badge and needs-you rows. `glint-yellow-light` is the soft half of the idle glow.
- **Status colours are only for state**: `glint-ok`, `glint-warn` and `glint-bad`. Never use them as decoration. Green and red also differ in lightness, and a label always goes with them ("1 failed").
- **The notch is `glint-ink-0`**, pure black, so it matches the hardware notch exactly.
- **Theme-aware aliases**: `surface`, `surface-raised`, `line`, `text`, `text-muted` and `accent` switch between ink and paper. Product UI uses these; the `glint-*` tokens are the raw palette.

## Liquid Glass

Glint's surfaces use **untinted Liquid Glass**: what's behind is blurred (`glint-glass-blur`) and saturated (`glint-glass-saturate`), with a bright bottom rim (`glint-glass-rim`), faint side rims and a soft diagonal sheen.

**Legibility comes from a dimming layer, not a tint.** This follows Apple's guidance for text on glass. A thin `glint-glass-dim` layer sits behind the text, so white text stays readable when something light is behind the glass. Over a white window, headlines measure about 6:1. Secondary text on glass is brighter than on solid black, and all glass text carries a 1px shadow for busy wallpapers.

- **Web**: add the `.glint-glass` class (blur, dim, rim and sheen). It works anywhere there's content behind it.
- **Desktop notch**: macOS draws the glass (`NSGlassEffectView`, Regular style, no tint). The web layer adds the dim layer and `.glint-glass-surface` (rim and sheen).
- Don't put glass on glass. Without backdrop-filter support, glass falls back to `glint-ink-1`.

## Glow

The island's rim glows by state. Glows are the only shadows that carry colour.

| State | Token | When |
|---|---|---|
| Idle | `glint-glow-brand` | nothing pending, nothing new: cyan left, light yellow right |
| Working | `glint-glow-working` | tasks queued or running: cyan, with a light sweep circling the rim |
| Needs you | `glint-glow-attention` | a task is waiting for your OK or a permission: amber, a quick nudge when it starts, a faster pulse, a **!** badge. Wins over Working |
| Done | `glint-glow-ok` | new results, at least one passed |
| Failed | `glint-glow-bad` | new results, all failed |

## Shape

- The closed island has the notch's own radius (`glint-radius-notch`) on its bottom corners only. Its top is flush with the screen edge.
- Open, the island is a wide rectangle, 720 pt by 220–360 pt, with `glint-radius-island` corners.
- Rows use `glint-radius-md`, island buttons `glint-radius-sm`, and website cards `glint-radius-lg`.
- Spacing is on a 4-pt grid (`glint-space-*`).

## Motion

One spring for every size change, `glint-spring`. Opening takes `glint-dur-open`, closing the slightly quicker `glint-dur-close`, and content fades in over `glint-dur-fade`.

- Only width, height and radius animate. Content is laid out at its final size and revealed, never reflowed.
- Glows breathe by opacity only.
- With "Reduce motion" on, sizes jump and nothing breathes.
- The island opens after 120 ms of hover, so moving to the menu bar doesn't flash it open.

## Type

- **Geist** (`sans`) for the website and headings, and **Geist Mono** (`mono`) for commands and paths. Both are hosted on Google Fonts.
- Inside the app, the island uses the system face (`system`) so it feels like part of macOS.
- Section labels are uppercase at `ui-label` with letter-spacing.

## Using it in code

```css
@import "@glint/design/tokens.css";
@import "@glint/design/glass.css";
```

```ts
import { color, motion, radius } from "@glint/design";
```

Each app maps its own surface tokens onto these, for example the website's `--accent: var(--glint-cyan-ink)` in light mode.
