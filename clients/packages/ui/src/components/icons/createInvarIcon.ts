import { createElement } from "react";
import type { IconProps } from "./createCentralIcon";
import { type InvarGlyph, invarGlyphView } from "./invarGlyph.ts";

/**
 * A React icon of one of invarGlyphs.ts's drawings. Its slot sizes it; styles.css
 * sets its stroke. Plain TypeScript, so that the generators run it in Node.
 */
export const createInvarIcon = ({ line, solid = [] }: InvarGlyph) =>
  function InvarIcon({ className }: IconProps) {
    return createElement(
      "svg",
      {
        "aria-hidden": true,
        "data-comma-icon": "",
        className,
        width: "24px",
        height: "24px",
        viewBox: `0 0 ${invarGlyphView} ${invarGlyphView}`,
        fill: "none",
        xmlns: "http://www.w3.org/2000/svg",
      },
      ...solid.map((d) =>
        createElement("path", { key: d, d, fill: "currentColor", fillRule: "evenodd" })
      ),
      line !== undefined &&
        createElement("path", {
          d: line,
          stroke: "currentColor",
          strokeWidth: "2",
          strokeLinecap: "round",
          strokeLinejoin: "round",
        })
    );
  };
