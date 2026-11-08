# Review

Read-only. The repo's tokens, components and `DESIGN.md` are the standard; a finding names the concrete case
(file, line, what renders) and the fix. Accessibility basics and missing states are in the `ui` lens review:
do not repeat them, score them here only as a dimension. Judge from the code, and from a render when the brief
gave you one; say which.

## Slop signs

Each is a finding only when the repo's own system does not call for it.

- Layout: identical icon-heading-text cards as the structure, cards inside cards, a hero-metric block, section
  numbers, an eyebrow label over a heading, centred everything, equal spacing between every block.
- Colour: gradient text, glass or blur as decoration, a coloured side border on cards or alerts, a different
  accent per feature, plain grey text on a coloured surface, a palette not drawn from tokens.
- Type: a system display face on a branded page, more than two families, many weights, Title Case Everywhere,
  digits that jump when they update (no tabular numerals), headings that overflow at narrow widths.
- Icons: emoji or glyphs as icons, mixed stroke weights or sizes, unlabeled icons nobody knows.
- Details: `transition: all`, a hover that only changes opacity, a zero-offset coloured glow, hard block shadows,
  a modal where an inline step would do, default browser selection, scrollbars and focus rings.
- Motion: the same entrance on every section, motion with no reduced-motion alternative.
- Content: placeholder names and figures, invented statistics, a stat strip, three testimonials in one shape.

## Score

Score 0-4 on five dimensions (modified from Impeccable, Apache-2.0; see `THIRD-PARTY.md`). Report the scores in a
table with the key finding per row, then findings by severity: P0 blocks a task, P1 is major or an AA violation,
P2 a workaround exists, P3 polish (keep few).

| Dimension | Look for | 0 | 4 |
|---|---|---|---|
| Accessibility | contrast under 4.5:1 (3:1 large), missing labels or roles, no visible focus, keyboard traps, divs for buttons, heading order, missing alt, `prefers-reduced-motion` ignored or killed outright | fails level A | AA fully met |
| Performance | layout reads and writes in loops, animating layout properties, unbounded blur or shadow effects, no lazy loading, broad `will-change`, needless re-renders, unused imports | severe | lean |
| Theming | hard-coded colours, no dark variant or poor dark contrast, wrong or mixed tokens, values that do not follow a theme switch | hard-coded everything | full tokens, dark works |
| Responsive | fixed widths, targets under 44px (24px is the AA floor), horizontal scroll, text-scaling breakage, mouse-only drag handlers, no `touch-action` on a drag surface, drag state never cleared on cancel | desktop only | fluid, gestures work under touch |
| Implementation integrity | repeated shortcuts, drift from the design system, decorative or misleading content, structure interchangeable with an unrelated product | systemic drift | coherent, intentional |

Total /20: 18-20 excellent, 14-17 good, 10-13 acceptable, 6-9 poor, 0-5 critical. Start the report with the
integrity verdict: does the UI express one coherent system for this product? Note what works well, too.
A render proves layout, not a gesture: say what you did not exercise.

## Copy tells

Condensed from Taste Skill `references/copy-tells.md` (MIT); see `THIRD-PARTY.md`. One tell proves little;
clusters and repetition are the signal. Literal uses stay (a climbing harness, the client's own brand name).

- Ban words standing in for a fact: delve, tapestry, realm, seamless, effortless, robust, powerful, elevate,
  unlock, empower, harness, cutting-edge, game-changer, best-in-class, world-class, reimagine, leverage.
- Stock lines: "In today's fast-paced world", "Say goodbye to", "Whether you're A or B", "Look no further",
  "at your fingertips", "It's not just X, it's Y", "Ready to transform your X?".
- Residue: lorem ipsum, `{{tokens}}`, "[Company Name]", stray markdown on the page. The strongest tell.
- Shapes: an -ing rider on a fact (", ensuring a smooth start"); a question answered at once ("The result?");
  "serves as" or "plays a key role" where "is" works; em dashes and exclamation marks throughout.
- Template: eyebrow, claim heading, lede and three cards in every section; "X. Y." two-fragment headings;
  number-pair headings; negation runs ("No forms, no back-and-forth"); virtue words about itself (honest,
  quietly, genuinely); a dry one-liner closing each paragraph; a footer sign-off.
- Invented specifics: round neat figures ("98% satisfied", "3x faster"), a default cast of names (Priya, Marcus,
  Acme, Nimbus). Names and numbers come from the brief or the data, nothing else.
- Process talk: "This section shows", "Below, you'll find".
- Microcopy left stock: a hand-tuned hero over a default error and a default thank-you.

Not tells: correct grammar, plain "is" and "has", a list of three when there are three things, copy the client
wrote, a narrow claim the data proves.
