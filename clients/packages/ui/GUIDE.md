# Comma UI Package Guide

Figma source: `VnkgBb2xCr5bRp4KHrLrqs` ([Comma Design System](https://www.figma.com/design/VnkgBb2xCr5bRp4KHrLrqs/Comma-Design-System)).

Icons are **Invar icons** ([catalog](https://afk-surf.github.io/invar-ui/#/icons), npm `@invar-ui/icons`). A brand's mark is its Central Icons glyph (`@central-icons-react/...`). Never add an exported SVG.

## Add an icon

1. Find the Invar icon in the catalog. Figma names a Central glyph in the icon instance's `data-name`; choose the Invar icon with the same meaning.
2. Add an entry to `src/components/icons/iconRegistry.ts`. `invar` names the icon. For an icon from Figma, also record its real node id, its Figma name (`centralName`), and its `variant`. Do not invent a node id.
3. For one of the design's small marks (a small chevron, tick, or cross), set `scale`. The stroke keeps its width.
4. Run the generators. They write the drawings that the React and Pion clients share.
5. Export the icon from `src/components/icons/index.tsx` with `createInvarIcon`.

The shared token owns the stroke width. Use `comma-icon-slot` for a fixed-size wrapper.

```sh
pnpm --dir clients --filter @comma/ui generate:invar-glyphs
node clients/pion/scripts/gen-icons.mjs
pnpm --dir clients --filter @comma/chat-contract generate:card-icon-defaults
```

```sh
pnpm --dir clients exec vitest run packages/ui/src/components/icons
```
