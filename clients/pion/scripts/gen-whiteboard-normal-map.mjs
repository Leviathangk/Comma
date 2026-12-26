// Generates the Pion and TypeScript wrappers from the pre-generated 256x256 seamless
// C1 mirror-symmetric organic normal + height map (`clients/shared/assets/whiteboard-skeleton-normal.png`).
// Pass `--regen-png` to regenerate the canonical PNG itself from the analytic cosine modes;
// default & `--check` read the committed PNG bytes directly so CI is 100% invariant to OS zlib versions.
//
// Usage:
//   node clients/pion/scripts/gen-whiteboard-normal-map.mjs [--check] [--regen-png]
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, relative, resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { checking, clientsDir, emit, str } from "./lib.mjs";

const regenPng = process.argv.includes("--regen-png");

const W = 256;
const H = 256;
const PI = Math.PI;

// Balanced 19-mode 2D cosine harmonic table: [ax, ay, amp].
// Analytical partial derivatives dh/du and dh/dv vanish identically on u in {0,1} and v in {0,1},
// guaranteeing exact C1 continuity (< 1e-14) under mirror-fold sampling across CLAMP_TO_EDGE & REPEAT.
const MODES = [
  [1, 1, 0.24],
  [2, 1, -0.22],
  [1, 2, 0.23],
  [2, 2, 0.19],
  [3, 1, -0.17],
  [1, 3, -0.16],
  [3, 2, 0.15],
  [2, 3, -0.14],
  [3, 3, 0.11],
  [4, 1, 0.09],
  [1, 4, -0.09],
  [4, 2, -0.08],
  [2, 4, 0.08],
  [4, 3, 0.06],
  [3, 4, -0.06],
  [5, 2, -0.045],
  [2, 5, 0.045],
  [5, 3, 0.032],
  [3, 5, -0.032],
];

function evalField(u, v) {
  const s1u = Math.sin(PI * u);
  const c1u = Math.cos(PI * u);
  const s2u = Math.sin(2 * PI * u);
  const c2u = Math.cos(2 * PI * u);
  const s3u = Math.sin(3 * PI * u);
  const c3u = Math.cos(3 * PI * u);
  const s1v = Math.sin(PI * v);
  const c1v = Math.cos(PI * v);
  const s2v = Math.sin(2 * PI * v);
  const c2v = Math.cos(2 * PI * v);
  const s3v = Math.sin(3 * PI * v);
  const c3v = Math.cos(3 * PI * v);

  const wu = 0.052 * s1u * c1v - 0.034 * s2u * c2v + 0.022 * s1u * c3v - 0.016 * s3u * c1v;
  const wv = -0.048 * c1u * s1v + 0.032 * c2u * s2v - 0.020 * c3u * s1v + 0.016 * c1u * s3v;

  const dwu_du =
    0.052 * PI * c1u * c1v -
    0.034 * 2 * PI * c2u * c2v +
    0.022 * PI * c1u * c3v -
    0.016 * 3 * PI * c3u * c1v;
  const dwu_dv =
    -0.052 * PI * s1u * s1v +
    0.034 * 2 * PI * s2u * s2v -
    0.022 * 3 * PI * s1u * s3v +
    0.016 * PI * s3u * s1v;
  const dwv_du =
    0.048 * PI * s1u * s1v -
    0.032 * 2 * PI * s2u * s2v +
    0.020 * 3 * PI * s3u * s1v -
    0.016 * PI * s1u * s3v;
  const dwv_dv =
    -0.048 * PI * c1u * c1v +
    0.032 * 2 * PI * c2u * c2v -
    0.020 * PI * c3u * c1v +
    0.016 * 3 * PI * c1u * c3v;

  const uu = u + wu;
  const vv = v + wv;

  let h = 0;
  let dh_duu = 0;
  let dh_dvv = 0;
  for (const [ax, ay, amp] of MODES) {
    const cu = Math.cos(ax * PI * uu);
    const su = Math.sin(ax * PI * uu);
    const cv = Math.cos(ay * PI * vv);
    const sv = Math.sin(ay * PI * vv);
    h += amp * cu * cv;
    dh_duu += -amp * ax * PI * su * cv;
    dh_dvv += -amp * ay * PI * cu * sv;
  }
  const dh_du = dh_duu * (1 + dwu_du) + dh_dvv * dwv_du;
  const dh_dv = dh_duu * dwu_dv + dh_dvv * (1 + dwv_dv);
  return { h, dh_du, dh_dv };
}

function buildRgba() {
  const heights = new Float64Array(W * H);
  const dxs = new Float64Array(W * H);
  const dys = new Float64Array(W * H);
  let hMin = Infinity;
  let hMax = -Infinity;
  let maxGrad = 0;

  for (let y = 0; y < H; y++) {
    const v = (y + 0.5) / H;
    for (let x = 0; x < W; x++) {
      const u = (x + 0.5) / W;
      const { h, dh_du, dh_dv } = evalField(u, v);
      const idx = y * W + x;
      heights[idx] = h;
      dxs[idx] = dh_du;
      dys[idx] = dh_dv;
      if (h < hMin) hMin = h;
      if (h > hMax) hMax = h;
      const g = Math.hypot(dh_du, dh_dv);
      if (g > maxGrad) maxGrad = g;
    }
  }

  const slopeScale = 0.72 / Math.max(1e-6, maxGrad);
  const rgba = Buffer.alloc(W * H * 4);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const idx = y * W + x;
      const gx = -dxs[idx] * slopeScale;
      const gy = -dys[idx] * slopeScale;
      const inv = 1.0 / Math.hypot(gx, gy, 1.0);
      const nx = gx * inv;
      const ny = gy * inv;
      const hn = (heights[idx] - hMin) / Math.max(1e-6, hMax - hMin);
      const p = idx * 4;
      rgba[p] = Math.max(0, Math.min(255, Math.round((nx * 0.5 + 0.5) * 255)));
      rgba[p + 1] = Math.max(0, Math.min(255, Math.round((ny * 0.5 + 0.5) * 255)));
      rgba[p + 2] = Math.max(0, Math.min(255, Math.round(hn * 255)));
      rgba[p + 3] = 255;
    }
  }
  return rgba;
}

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(w, h, rgba) {
  const filtered = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0; y < h; y++) {
    const srcRow = y * w * 4;
    const dstRow = y * (w * 4 + 1);
    filtered[dstRow] = 1; // Sub filter
    for (let i = 0; i < w * 4; i++) {
      const a = i >= 4 ? rgba[srcRow + i - 4] : 0;
      filtered[dstRow + 1 + i] = (rgba[srcRow + i] - a) & 0xff;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6; // RGBA
  const idat = deflateSync(filtered, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function emitClientFile(relFromClients, content, isBinary, summary) {
  const out = resolve(clientsDir, relFromClients);
  if (checking) {
    if (!existsSync(out)) {
      console.error(`${relative(clientsDir, out)} is missing: run node clients/pion/scripts/gen-whiteboard-normal-map.mjs`);
      process.exitCode = 1;
      return;
    }
    const now = isBinary ? readFileSync(out) : readFileSync(out, "utf8");
    const same = isBinary ? Buffer.compare(now, content) === 0 : now === content;
    if (!same) {
      console.error(`${relative(clientsDir, out)} is stale: run node clients/pion/scripts/gen-whiteboard-normal-map.mjs`);
      process.exitCode = 1;
      return;
    }
    console.log(`${relative(clientsDir, out)} up to date (${summary})`);
    return;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, content);
  console.log(`wrote ${relative(clientsDir, out)} (${summary})`);
}

const pngPath = resolve(clientsDir, "shared/assets/whiteboard-skeleton-normal.png");
let png;
if (regenPng || (!checking && !existsSync(pngPath))) {
  png = encodePng(W, H, buildRgba());
  mkdirSync(dirname(pngPath), { recursive: true });
  writeFileSync(pngPath, png);
  console.log(`wrote ${relative(clientsDir, pngPath)} (${W}x${H} ${png.length} B)`);
} else {
  if (!existsSync(pngPath)) {
    console.error(`${relative(clientsDir, pngPath)} is missing: run node clients/pion/scripts/gen-whiteboard-normal-map.mjs --regen-png`);
    process.exit(1);
  }
  png = readFileSync(pngPath);
  // Validate PNG signature + 256x256 8-bit RGBA IHDR without re-running OS-dependent zlib deflate.
  const isValidPng =
    png.length > 33 &&
    png[0] === 137 &&
    png[1] === 80 &&
    png[2] === 78 &&
    png[3] === 71 &&
    png.readUInt32BE(16) === W &&
    png.readUInt32BE(20) === H &&
    png[24] === 8 &&
    png[25] === 6;
  if (!isValidPng) {
    console.error(`${relative(clientsDir, pngPath)} is not a valid ${W}x${H} RGBA8 PNG`);
    process.exit(1);
  }
  if (checking) {
    console.log(`${relative(clientsDir, pngPath)} up to date (${W}x${H} ${png.length} B)`);
  }
}

const b64 = png.toString("base64");
const summary = `${W}x${H} ${png.length} B`;

// 2. Pion base64 chunks in comma_app
const pionLines = [
  "// GENERATED by clients/pion/scripts/gen-whiteboard-normal-map.mjs from clients/shared/assets/whiteboard-skeleton-normal.png.",
  "// Do not edit: run the script again.",
  "",
  `pub let wb_normal_map_width : Int = ${W}`,
  `pub let wb_normal_map_height : Int = ${H}`,
  "pub let wb_normal_map_b64 : Array[String] = [",
];
for (let i = 0; i < b64.length; i += 100) {
  pionLines.push(`  ${str(b64.slice(i, i + 100))},`);
}
pionLines.push("]");
pionLines.push("");
emit("packages/comma_app/src/whiteboard_normal_made.pion", pionLines.join("\n"), summary);

// 3. Electron/Web TypeScript data URL module (zero CORS / zero bundler path hazard)
const tsLines = [
  "// GENERATED by clients/pion/scripts/gen-whiteboard-normal-map.mjs from clients/shared/assets/whiteboard-skeleton-normal.png.",
  "// Do not edit: run the script again.",
  "",
  `export const WHITEBOARD_NORMAL_MAP_WIDTH = ${W};`,
  `export const WHITEBOARD_NORMAL_MAP_HEIGHT = ${H};`,
  `export const WHITEBOARD_NORMAL_MAP_PNG_DATA_URL = [`,
  `  "data:image/png;base64,",`,
];
const chunkStep = 96;
for (let i = 0; i < b64.length; i += chunkStep) {
  tsLines.push(`  ${JSON.stringify(b64.slice(i, i + chunkStep))},`);
}
tsLines.push(`].join("");`);
tsLines.push("");
emitClientFile(
  "packages/app/src/components/whiteboard/engine/whiteboardNormalMap.generated.ts",
  tsLines.join("\n"),
  false,
  summary,
);
