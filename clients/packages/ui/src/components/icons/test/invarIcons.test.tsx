import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import * as toast from "../../toast/ToastIcons";
import * as dialog from "../../dialog/DialogShortcutIcons";
import * as icons from "../index";
import { iconRegistry } from "../iconRegistry";
import { invarGlyphName } from "../invarGlyph";
import * as glyphs from "../invarGlyphs";

const drawn: Record<string, unknown> = { ...icons, ...toast, ...dialog };
const pathsOf = (markup: string) =>
  [...markup.matchAll(/ d="([^"]+)"/g)].map(([, d]) => d);

it("every interface icon draws the Invar icon its registry entry names", () => {
  let checked = 0;
  for (const entry of iconRegistry) {
    const Icon = drawn[entry.exportName];
    if (!("invar" in entry) || typeof Icon !== "function") continue;
    const Component = Icon as () => React.ReactElement;
    const key = invarGlyphName(entry.invar) as keyof typeof glyphs;
    const { line, solid = [] } = glyphs[key];
    expect(pathsOf(renderToStaticMarkup(<Component />)), entry.exportName).toEqual([
      ...solid,
      ...(line === undefined ? [] : [line]),
    ]);
    checked += 1;
  }
  expect(checked).toBeGreaterThan(200);
});
