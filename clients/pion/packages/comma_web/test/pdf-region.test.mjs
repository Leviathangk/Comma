// An area of a PDF the app asks about (web-views.mjs `installPdfRegions`): found by the number `H.pdfOpen` gave the
// PDF, read by pdf.js as the Electron app reads it (pdfRegionEdit.ts), told on `comma.pdf_region`.

import test from "node:test";
import assert from "node:assert/strict";
import { installPdfRegions, pdfRegionPicture, pdfRegionText } from "../web/web-views.mjs";

// (a page 600 x 800 points; PDF space has its origin bottom-left, the page as shown top-left)
const pageWith = (items, toView = (x, y) => [x, 800 - y]) => ({
  asked: [],
  getViewport(of) {
    this.asked.push(of);
    return { width: 600, height: 800, convertToViewportPoint: toView };
  },
  getTextContent: async () => ({
    items: items.map(({ str, x, y, hasEOL = false }) => ({ str, transform: [10, 0, 0, 10, x, y], width: str.length * 5, height: 10, hasEOL })),
  }),
  render: () => ({ promise: Promise.resolve() }),
});

// (the page's PDF calls, and what the app is told)
const host = (provider) => {
  const told = [];
  let last = 0;
  const H = {
    pdfOpen(bytes) {
      last += 1;
      H.opened = H.pdfProvider.open(bytes);
      return last;
    },
    closed: [],
    pdfClose: (doc) => H.closed.push(doc),
    env: (name) => `env:${name}`,
    post(channel, json, bytes) {
      told.push([channel, JSON.parse(json), bytes]);
    },
    requestFrame() {},
  };
  installPdfRegions(H, provider);
  return { H, told };
};
// (every promise step of an answer the provider has ready: more than it takes, so one never told is seen as such)
const answered = async () => {
  for (let step = 0; step < 50; step += 1) await null;
};
const region = { x: 80, y: 80, width: 300, height: 80 };
const ask = (H, id, doc) => H.env("__pdf_region:" + JSON.stringify({ id, doc, page: 1, region }));

test("the text of an area is what the page shows there, in its order", async () => {
  const page = pageWith([
    { str: "Q3 Revenue", x: 100, y: 700, hasEOL: true },
    { str: "Highlights", x: 100, y: 660 },
    { str: "Header", x: 100, y: 780 },
    { str: "Left", x: 20, y: 660 },
    { str: "Footer note", x: 100, y: 40 },
    { str: "Side margin", x: 520, y: 660 },
  ]);
  assert.equal(await pdfRegionText(page, region), "Q3 Revenue\nHighlights");
  const turned = pageWith([{ str: "Turned title", x: 100, y: 700 }], (x, y) => [y, x]);
  assert.equal(await pdfRegionText(turned, { x: 690, y: 140, width: 40, height: 10 }), "Turned title");
});

test("the picture of an area is that area alone, at most 4 px a point and 1568 px long", async (t) => {
  const canvases = [];
  globalThis.document = {
    createElement: () => {
      const canvas = {
        getContext: () => ({}),
        toBlob(done) {
          this.drawn = [this.width, this.height];
          done(new Blob([new Uint8Array([137, 80])]));
        },
      };
      canvases.push(canvas);
      return canvas;
    },
  };
  t.after(() => delete globalThis.document);
  const page = pageWith([]);
  assert.deepEqual(await pdfRegionPicture(page, region), new Uint8Array([137, 80]));
  assert.deepEqual(page.asked, [{ scale: 4, offsetX: -320, offsetY: -320 }]);
  assert.deepEqual(canvases[0].drawn, [1200, 320]);
  assert.deepEqual([canvases[0].width, canvases[0].height], [0, 0]);
  await pdfRegionPicture(page, { ...region, width: 784 });
  assert.deepEqual(canvases[1].drawn, [1568, 160]);
});

test("an area is read of the PDF its number names, and told once with its picture", async () => {
  const asked = [];
  let handle = 40;
  const { H, told } = host({
    open: async () => ({ handle: ++handle, pages: 3, sizes: [] }),
    region: async (...args) => {
      asked.push(args);
      return { text: "Total 12", picture: new Uint8Array([1]) };
    },
  });
  const first = H.pdfOpen(new Uint8Array([1, 2]));
  const second = H.pdfOpen(new Uint8Array([1, 2]));
  assert.equal(ask(H, 7, second), "", "not open yet");
  await H.opened;
  assert.equal(ask(H, 7, second), "1");
  await answered();
  assert.deepEqual(asked, [[42, 1, region]]);
  assert.deepEqual(told, [["comma.pdf_region", { id: 7, ok: true, text: "Total 12" }, new Uint8Array([1])]]);
  H.pdfClose(second);
  assert.equal(ask(H, 8, second), "", "closed");
  assert.equal(ask(H, 9, first), "1");
  assert.deepEqual(H.closed, [second]);
  assert.equal(H.env("__origin"), "env:__origin", "every other call goes on");
});

test("an area that cannot be read is told as such", async () => {
  const { H, told } = host({
    open: async () => ({ handle: 1, pages: 1, sizes: [] }),
    region: async () => {
      throw new Error("PDF closed");
    },
  });
  const doc = H.pdfOpen(new Uint8Array([1]));
  await H.opened;
  assert.equal(ask(H, 3, doc), "1");
  await answered();
  assert.deepEqual(told, [["comma.pdf_region", { id: 3, ok: false }, undefined]]);
});
