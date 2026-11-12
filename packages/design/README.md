# @glint/design

Glint's design system in code: the tokens, the tinted Liquid Glass recipe and the status glows. The desktop app and the website both use it.

Browse it: https://claude.ai/artifact/8UUsJCXZCso33QxPHAT9cw (brand book, tokens, live component previews).

```css
@import "@glint/design/tokens.css";  /* --glint-* custom properties */
@import "@glint/design/glass.css";   /* .glint-glass, .glint-glass-surface, .glint-glow(--pending|--ok|--bad) */
```

```ts
import { color, motion, radius, glass } from "@glint/design";
```

- **Brand:** `--glint-cyan` (action) and `--glint-yellow` (work in progress), the two colours of the icon.
- **Status colours** (`--glint-ok`, `--glint-warn`, `--glint-bad`) are for state only.
- **Each app maps its own surface tokens onto these.** See `apps/web/src/app/globals.css` and `apps/desktop/src/styles.css`.
- **Glass on the web:** `.glint-glass` is complete.
- **Glass in the desktop notch:** macOS draws the blur (`NSGlassEffectView`), and the web layer adds `.glint-glass-surface`. The native glass is untinted (Regular style); legibility comes from `--glint-glass-dim` behind the text.
- **Keep `tokens.css`, `src/tokens.ts` and the design-system page's `tokens.json` in step.**
