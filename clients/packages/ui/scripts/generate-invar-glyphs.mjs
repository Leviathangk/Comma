#!/usr/bin/env node
// Writes src/components/icons/invarGlyphs.ts: every Invar icon iconRegistry.ts names, as finished SVG paths.
//
//   pnpm --dir clients --filter @comma/ui generate:invar-glyphs [--check]
//
// @invar-ui/icons draws an icon from its data when it is asked to, which takes milliseconds for each icon and brings
// the drawing engine with it. Comma draws one look, so the paths are made here once: the React icons, the dynamic UI's
// card icons, the application menu and the Pion clients all read this file, and none of them needs the package.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { renderIconData } from "@invar-ui/icons/svg";
import { format, resolveConfig } from "prettier";
import { iconRegistry } from "../src/components/icons/iconRegistry.ts";
import { invarGlyphName, invarGlyphView } from "../src/components/icons/invarGlyph.ts";

const icons = new URL("../src/components/icons/", import.meta.url);

// Invar's pen for a 20px icon is 1.67 wide: 2 in the 24-unit view box, the stroke the shared icon rules
// (styles.css, cardStyles.ts, comma_ui's icon.pion) already draw at the design's width on the screen.
const drawnSize = 20;

const round = (value) => String(Math.round(value * 1000) / 1000);

/** The arc from (`x0`, `y0`) as Bézier curves, one for each quarter turn or less: six numbers a curve. */
const arcCurves = (x0, y0, [radiusX, radiusY, turn, large, sweep, x, y]) => {
  if (radiusX !== radiusY || turn !== 0)
    throw new Error("only round arcs are expected");
  const [dx, dy] = [x - x0, y - y0];
  const chord = Math.hypot(dx, dy);
  if (chord === 0) return [];
  const radius = Math.max(radiusX, chord / 2);
  const side = large === sweep ? -1 : 1;
  const rise = (side * Math.sqrt(Math.max(0, radius ** 2 - (chord / 2) ** 2))) / chord;
  const [cx, cy] = [(x0 + x) / 2 - dy * rise, (y0 + y) / 2 + dx * rise];
  const start = Math.atan2(y0 - cy, x0 - cx);
  let swept = Math.atan2(y - cy, x - cx) - start;
  if (sweep && swept < 0) swept += 2 * Math.PI;
  if (!sweep && swept > 0) swept -= 2 * Math.PI;
  const count = Math.ceil(Math.abs(swept) / (Math.PI / 2) - 1e-3);
  const step = swept / count;
  const reach = (4 / 3) * Math.tan(step / 4) * radius;
  return Array.from({ length: count }, (_, index) => {
    const [from, to] = [start + step * index, start + step * (index + 1)];
    const end = [cx + radius * Math.cos(to), cy + radius * Math.sin(to)];
    return [
      cx + radius * Math.cos(from) - reach * Math.sin(from),
      cy + radius * Math.sin(from) + reach * Math.cos(from),
      end[0] + reach * Math.sin(to),
      end[1] - reach * Math.cos(to),
      ...(index === count - 1 ? [x, y] : end),
    ];
  });
};

/**
 * An absolute path in the 24-unit view box, `scale` of its size about the centre. Arcs become curves: the icon drawn
 * within words on the Pion clients (comma_ui's icon_inline.pion) reads lines and curves only.
 */
const placed = (path, scale, name) => {
  const unit = (invarGlyphView / drawnSize) * scale;
  const inset = (invarGlyphView * (1 - scale)) / 2;
  const at = (value) => round(value * unit + inset);
  let [x, y, startX, startY] = [0, 0, 0, 0];
  return path.replaceAll(/([A-Za-z])([^A-Za-z]*)/g, (_, command, rest) => {
    const n = (rest.match(/-?(?:\d+\.?\d*|\.\d+)/g) ?? []).map(Number);
    if (command === "Z") {
      [x, y] = [startX, startY];
      return "Z";
    }
    if (command === "A") {
      const curves = arcCurves(x, y, n);
      [x, y] = n.slice(-2);
      return curves.map((curve) => `C${curve.map(at).join(" ")}`).join("");
    }
    const numbers = { M: 2, L: 2, H: 1, V: 1, C: 6 }[command];
    if (n.length !== numbers)
      throw new Error(`${name}: path command ${command}${rest}`);
    if (command === "H") x = n[0];
    else if (command === "V") y = n[0];
    else [x, y] = n.slice(-2);
    if (command === "M") [startX, startY] = [x, y];
    return command + n.map(at).join(" ");
  });
};

const glyphs = new Map();
for (const entry of iconRegistry) {
  if (!("invar" in entry)) continue;
  const key = invarGlyphName(entry.invar);
  if (glyphs.has(key)) continue;
  const { name, filled = false, scale = 1 } = entry.invar;
  const { icon } = await import(`@invar-ui/icons/data/${name}`);
  const { paths } = renderIconData(icon, {
    size: drawnSize,
    fill: filled ? "filled" : "outlined",
  });
  if (paths.length === 0) throw new Error(`${name} draws nothing`);
  const line = [];
  const solid = [];
  for (const path of paths) {
    if (path.opacity !== undefined) throw new Error(`${name}: has an opacity`);
    (path.solid ? solid : line).push(placed(path.d, scale, name));
  }
  const parts = [
    // Strokes of one pen draw the same as one path; fills keep their own even-odd rule.
    ...(line.length ? [`line: ${JSON.stringify(line.join(""))}`] : []),
    ...(solid.length ? [`solid: ${JSON.stringify(solid)}`] : []),
  ];
  glyphs.set(key, `export const ${key}: InvarGlyph = { ${parts.join(", ")} };`);
}

const lines = [
  "// GENERATED by scripts/generate-invar-glyphs.mjs from iconRegistry.ts and @invar-ui/icons. Do not edit: run the",
  "// script again.",
  'import type { InvarGlyph } from "./invarGlyph.ts";',
  "",
  ...[...glyphs].toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([, line]) => line),
  "",
].join("\n");

const out = fileURLToPath(new URL("invarGlyphs.ts", icons));
const source = await format(lines, { ...(await resolveConfig(out)), filepath: out });
if (process.argv.includes("--check")) {
  if (!existsSync(out) || readFileSync(out, "utf8") !== source) {
    console.error(
      "invarGlyphs.ts is stale: run pnpm --dir clients --filter @comma/ui generate:invar-glyphs"
    );
    process.exitCode = 1;
  }
} else {
  writeFileSync(out, source);
  console.log(`wrote invarGlyphs.ts (${glyphs.size} glyphs)`);
}
