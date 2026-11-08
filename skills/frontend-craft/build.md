# Build

The repo's tokens, components and `DESIGN.md` win. Where the repo has none, pick one small set (a spacing
step, a neutral ramp, one accent, a type scale), write it down as tokens in the repo's style, and use only
those. Accessibility and state coverage are in the `ui` lens: do not repeat them here.

## Direction (five lines, before any code)

- Product: what the person does here, and how often.
- Character: three adjectives that fit that product, none of them "clean" or "modern".
- World: where and under what light it is used. Pick light or dark from that, not from the category.
- Moments: the one or two places where it earns attention. Everything else is quiet.
- Signature: one detail a user would remember. It comes from the product, not from decoration.

An app or dashboard is a tool: calm neutral surfaces, one accent, content first. A landing page may be louder.

## Passes, in this order

Finish each before the next. Stop early when a pass finds nothing.

1. **Spacing.** One scale of multiples of one base step. Tight inside a group, generous between groups; more
   space above a heading than below it. Equal padding everywhere reads as unfinished.
2. **Colour.** Neutral surfaces, one accent used for the action and the current state, and meaning colours
   (error, success) used only for meaning. Text comes in three tiers: main, supporting, disabled. Tint supporting text
   from the surface hue, never plain grey on a coloured surface. Never a gradient where a flat fill works.
3. **Icons.** One library or one drawn set, one stroke weight, one size per context. No emoji or glyphs as icons.
   A label beats an unlabeled icon except for the few everyone knows.
4. **Copy.** The product's own words. A control names its action ("Save changes", not "Submit"); an error says
   what went wrong and what to do; an empty state says what goes here and how to add it. Sentence case. No
   filler lines about the page itself (see `review.md` copy tells).
5. **Type.** One family, or two with a reason. Few sizes with obvious steps; weights limited to regular and
   medium, with bold kept for rare emphasis. Tabular numerals wherever digits line up or update. Body measure
   65-75 characters, headings balanced, line height looser for body than for headings.
6. **Layout.** Alignment to a grid or a clear edge, one primary region per view, and a visual order that
   matches the task order. Cards only when items are independent and actionable; never a card inside a card.
   Nested rounded corners: shrink the inner radius by the gap that separates it from the outer edge.
7. **Details.** Hover, active, focus, disabled and loading each look different. Borders hairline and low
   contrast; shadows with an offset and a soft blur, not a zero-offset halo. Charts: one hero series, the rest
   muted, direct labels over legends, no decorative gridlines.
8. **Motion.** One authored moment, not an entrance on every block. Name the property in a transition
   (never `transition: all`), ease out from a visible start state, keep it short, and give `prefers-reduced-motion`
   an alternative that still shows the state change.

## Verify (on the built result, in one batched look)

Modified from Impeccable (Apache-2.0); see `THIRD-PARTY.md`.

- **Contrast:** body text at least 4.5:1, large text at least 3:1.
- **Spacing:** read the computed values; groups are tight, separations generous.
- **Type:** run the real copy at every breakpoint and fix what overflows. Display size capped (about 6rem),
  tracking not tighter than -0.04em.
- **Browser surfaces:** the parts you did not draw carry the design too. Theme text selection, the caret,
  scrollbars, focus rings, link underline offset and table numerals from the palette; the defaults belong to
  no design system.
- **Real content:** long names, many rows, no rows, and a slow response.
- **Responsive:** the narrowest and widest supported widths, with touch targets at least 44px where touched.

## Refuse

These are defaults a model reaches for when it is not deciding. The brief's own words can earn one; the
reflex cannot. Rewrite the element, don't soften it.

- Identical cards of icon, heading and text as the page structure. Nested cards.
- The hero-metric template: a big number, a small label, supporting stats, an accent.
- A small label above a heading (eyebrow or kicker). Delete it; the heading carries itself.
- Section numbers (01 / 02 / 03) unless the sequence carries information.
- Gradient text; glass and blur as decoration; a coloured side border above 1px on cards and alerts.
- Hard offset block shadows outside a world that actually chose them.
- Sparklines, progress rings or rounded rectangles standing in for content.
- Monospace as a costume for "technical" rather than for code and data.
- A system display face as the display voice of a branded page.
- A modal for a task that needs neither interruption nor protected focus.
- Geometric masks (circles, polygons) approximating a photo's real outline.

## Light slop means polish only

Before restyling existing UI, judge how much is generic. Light slop: fix those spots and leave the rest.
Nothing generic: report that and change nothing. Heavy slop: restyle through the passes. A restyle nobody
asked for is a regression.
