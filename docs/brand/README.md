# Brand: the desk glyph

One glyph, a desk seen from the front: a top, one panel leg, and a monitor on it. `desk.svg` is the master. `comms.svg`, `po.svg` and `qa.svg` are the same glyph with a role mark in the lower right quarter: a speech bubble, a ticket, a check. `scripts/icon-png.mjs` holds the geometry, writes these four files plus `vscode/icon.svg`, and draws `vscode/icon.png`; run it, do not edit the files by hand.

- Grid: 24 by 24, shapes on whole and half units. The glyph spans x 3-21, y 5-20; a role mark sits inside x 12-22, y 13-21.
- Stroke: 1.5 on the grid, round caps and joins, no fill. At 16 px that is one pixel.
- Shapes: the master is three (top, leg, monitor) so it reads at 16 px. A role variant adds its mark as a fourth and belongs at 24 px or more.
- Colour in the files: `currentColor` only, so the host sets it. The accent below is for the PNG and for places that colour the glyph themselves.

| Product | Accent | on `#ffffff` | on `#1e1e1e` |
| --- | --- | --- | --- |
| desk | `#0f766e` | 5.47 | 3.05 |
| comms | `#1d6fd1` | 4.95 | 3.37 |
| po | `#b45309` | 5.02 | 3.32 |
| qa | `#9333ea` | 5.38 | 3.10 |

One hex cannot reach 4.5:1 on both a white and a `#1e1e1e` ground: the two ratios multiply to at most 16.7, so the best a single value gives is about 4.1 on each. Each accent has 4.5:1 or more as text on white and 3:1 or more as a glyph or large text on `#1e1e1e`. Small text on a dark ground takes the editor's own foreground, not the accent.

- Do draw the glyph with the accent on `#1e1e1e` (the marketplace tile) or in `currentColor` on a theme ground.
- Do keep one stroke weight; a mark scales with the glyph.
- Don't fill a shape, add a gradient or a shadow, or put text in the glyph.
- Don't mix two accents in one view, and don't redraw the marks: change the geometry and run the script.
