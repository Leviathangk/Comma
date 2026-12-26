/** A finished drawing of an Invar icon in a 24-unit view box. */
export type InvarGlyph = {
  /** Every stroke, as one path: width 2, round caps and joins. */
  line?: string;
  /** Filled shapes, each with the even-odd rule. */
  solid?: readonly string[];
};

/** Which Invar icon draws an entry of the icon registry. */
export type InvarIconUse = {
  /** Name in https://afk-surf.github.io/invar-ui/#/icons */
  name: string;
  filled?: boolean;
  /** Size in its slot, for the design's small marks: the stroke keeps its width. */
  scale?: number;
};

export const invarGlyphView = 24;

/** The export of invarGlyphs.ts that holds `use`: `chevron-down` is `chevronDownOutlined`. */
export const invarGlyphName = ({ name, filled = false, scale = 1 }: InvarIconUse) =>
  name.replaceAll(/-([a-z0-9])/g, (_, letter: string) => letter.toUpperCase()) +
  (filled ? "Filled" : "Outlined") +
  (scale === 1 ? "" : "Small");

/** `glyph` as an SVG document of its paths alone, for hosts that draw markup themselves. */
export const invarGlyphSvg = ({ line, solid = [] }: InvarGlyph) =>
  [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${invarGlyphView} ${invarGlyphView}" fill="none">`,
    ...solid.map((d) => `<path d="${d}" fill="currentColor" fill-rule="evenodd"/>`),
    ...(line === undefined
      ? []
      : [
          `<path d="${line}" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>`,
        ]),
    "</svg>",
  ].join("");
