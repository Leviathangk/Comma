/**
 * Comma Whiteboard `.cboard.json` v1 schema, strict validation, and ETag CAS
 * node-level 3-way merge. Pure TypeScript with zero React or DOM dependencies.
 */

export const WHITEBOARD_SCHEMA_VERSION = 1 as const;
export const MAX_BOARD_NODES = 2000;
export const MAX_BOARD_BYTES = 2 * 1024 * 1024;
export const MIN_CROP_SPAN = 0.02;
export const MIN_NODE_SIZE = 16;
export const MIN_VIDEO_TRIM_MS = 200;

export type WhiteboardNodeKind = "image" | "video";

export type WhiteboardVideoPlaybackRate = 0.5 | 1 | 1.5 | 2;

export const WHITEBOARD_VIDEO_SPEEDS: readonly WhiteboardVideoPlaybackRate[] = [
  0.5, 1, 1.5, 2,
] as const;

export interface WhiteboardVideoMeta {
  duration_ms: number;
  trim_start_ms?: number | undefined;
  trim_end_ms?: number | undefined;
  poster_path?: string | undefined;
  muted?: boolean | undefined;
  playback_rate?: WhiteboardVideoPlaybackRate | undefined;
  loop?: boolean | undefined;
}

export const BOARD_ID_REGEX = /^[A-Za-z0-9_-]{4,64}$/;
export const UPLOAD_PATH_REGEX = /^\/uploads\/[A-Za-z0-9_-]{22}-[A-Za-z0-9._-]+$/;

export type WhiteboardEditAction =
  | "quick_edit"
  | "remove_bg"
  | "upscale"
  | "split_layers";

export const WHITEBOARD_EDIT_ACTIONS: readonly WhiteboardEditAction[] = [
  "quick_edit",
  "remove_bg",
  "upscale",
  "split_layers",
] as const;

export interface WhiteboardCamera {
  x: number;
  y: number;
  zoom: number;
}

export interface WhiteboardCrop {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

export interface WhiteboardAsset {
  file_path: string;
  mime_type: string;
  source_conversation_id?: string | null;
  source_message_id?: string | null;
  source_attachment_index?: number | null;
}

export interface WhiteboardLineage {
  parent_node_id: string | null;
  source_task_id: string | null;
  action: WhiteboardEditAction | null;
  prompt: string | null;
}

export interface WhiteboardPendingTask {
  task_id: string;
  action: WhiteboardEditAction;
  status: "running" | "failed";
  prompt: string | null;
  error: string | null;
}

export interface WhiteboardNode {
  id: string;
  kind: WhiteboardNodeKind;
  title: string;
  x: number;
  y: number;
  w: number;
  h: number;
  natural_w: number;
  natural_h: number;
  z_index: number;
  locked: boolean;
  asset: WhiteboardAsset;
  crop: WhiteboardCrop;
  video?: WhiteboardVideoMeta | null | undefined;
  lineage: WhiteboardLineage;
  pending_task: WhiteboardPendingTask | null;
  updated_at_ms: number;
}

/** Named canvas backgrounds shared with the Pion client (`.cboard.json` `canvas.background`). */
export type WhiteboardBackgroundPreset =
  | "default"
  | "white"
  | "warm"
  | "cool"
  | "slate"
  | "charcoal";

/** A preset key, or a custom `#RRGGBB` color. */
export type WhiteboardBackground = WhiteboardBackgroundPreset | `#${string}`;

export interface WhiteboardCanvasSettings {
  background: WhiteboardBackground;
  show_grid: boolean;
}

export interface WhiteboardBackgroundPresetSpec {
  key: WhiteboardBackgroundPreset;
  /** Color in a light theme. */
  light: string;
  /** Color in a dark theme. Only `default` follows the theme. */
  dark: string;
}

export const WHITEBOARD_BG_PRESETS: readonly WhiteboardBackgroundPresetSpec[] = [
  { key: "default", light: "#EFEFF2", dark: "#1A1B1E" },
  { key: "white", light: "#FBFBFB", dark: "#FBFBFB" },
  { key: "warm", light: "#F3EFE8", dark: "#F3EFE8" },
  { key: "cool", light: "#E7EBF0", dark: "#E7EBF0" },
  { key: "slate", light: "#2A2C30", dark: "#2A2C30" },
  { key: "charcoal", light: "#141517", dark: "#141517" },
] as const;

export const DEFAULT_CANVAS_SETTINGS: Readonly<WhiteboardCanvasSettings> =
  Object.freeze({
    background: "default",
    show_grid: true,
  });

const HEX_COLOR_REGEX = /^#[0-9a-fA-F]{6}$/;

export function isWhiteboardBackgroundPreset(
  value: unknown
): value is WhiteboardBackgroundPreset {
  return (
    typeof value === "string" &&
    WHITEBOARD_BG_PRESETS.some((preset) => preset.key === value)
  );
}

/** Accepts a preset key or `#RRGGBB` (stored upper-case); anything else becomes `"default"`. */
export function normalizeCanvasBackground(value: unknown): WhiteboardBackground {
  if (isWhiteboardBackgroundPreset(value)) return value;
  if (typeof value === "string" && HEX_COLOR_REGEX.test(value)) {
    return value.toUpperCase() as WhiteboardBackground;
  }
  return "default";
}

/** Reads an optional `canvas` object; missing or invalid fields take their defaults. */
export function normalizeCanvasSettings(value: unknown): WhiteboardCanvasSettings {
  const raw =
    value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  return {
    background: normalizeCanvasBackground(raw.background),
    show_grid:
      typeof raw.show_grid === "boolean"
        ? raw.show_grid
        : DEFAULT_CANVAS_SETTINGS.show_grid,
  };
}

/** The `#RRGGBB` color a background paints in the given theme. */
export function resolveCanvasBackground(
  background: WhiteboardBackground,
  theme: "light" | "dark"
): string {
  const preset = WHITEBOARD_BG_PRESETS.find((p) => p.key === background);
  if (preset) return theme === "dark" ? preset.dark : preset.light;
  return HEX_COLOR_REGEX.test(background) ? background.toUpperCase() : "#EFEFF2";
}

/** Relative luma in [0, 1]: `(0.299 R + 0.587 G + 0.114 B) / 255`. */
export function canvasBackgroundLuma(hex: string): number {
  if (!HEX_COLOR_REGEX.test(hex)) return 1;
  const r = Number.parseInt(hex.slice(1, 3), 16);
  const g = Number.parseInt(hex.slice(3, 5), 16);
  const b = Number.parseInt(hex.slice(5, 7), 16);
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
}

export function isDarkCanvasBackground(hex: string): boolean {
  return canvasBackgroundLuma(hex) < 0.5;
}

/** Grid dot color: dark ink on a light background, light ink on a dark one. */
export function canvasGridDotColor(hex: string): string {
  return isDarkCanvasBackground(hex)
    ? "rgba(255, 255, 255, 0.14)"
    : "rgba(17, 24, 39, 0.16)";
}

/** A color as hue in degrees [0, 360), saturation and value in [0, 1]. */
export interface HsvColor {
  h: number;
  s: number;
  v: number;
}

/** `#RRGGBB` to HSV; an invalid color reads as white. */
export function hexToHsv(hex: string): HsvColor {
  if (!HEX_COLOR_REGEX.test(hex)) return { h: 0, s: 0, v: 1 };
  const r = Number.parseInt(hex.slice(1, 3), 16) / 255;
  const g = Number.parseInt(hex.slice(3, 5), 16) / 255;
  const b = Number.parseInt(hex.slice(5, 7), 16) / 255;
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  let h = 0;
  if (d > 0) {
    if (max === r) h = ((g - b) / d) % 6;
    else if (max === g) h = (b - r) / d + 2;
    else h = (r - g) / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  return { h, s: max === 0 ? 0 : d / max, v: max };
}

/** HSV to upper-case `#RRGGBB`; out-of-range inputs are clamped. */
export function hsvToHex({ h, s, v }: HsvColor): string {
  const hue = (((h % 360) + 360) % 360) / 60;
  const sat = Math.min(1, Math.max(0, s));
  const val = Math.min(1, Math.max(0, v));
  const c = val * sat;
  const x = c * (1 - Math.abs((hue % 2) - 1));
  const [r, g, b] =
    hue < 1
      ? [c, x, 0]
      : hue < 2
        ? [x, c, 0]
        : hue < 3
          ? [0, c, x]
          : hue < 4
            ? [0, x, c]
            : hue < 5
              ? [x, 0, c]
              : [c, 0, x];
  const m = val - c;
  const byte = (n: number) =>
    Math.round((n + m) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${byte(r)}${byte(g)}${byte(b)}`.toUpperCase();
}

export interface WhiteboardDocument {
  schema_version: 1;
  id: string;
  title: string;
  conversation_id: string;
  created_at_ms: number;
  updated_at_ms: number;
  camera: WhiteboardCamera;
  canvas: WhiteboardCanvasSettings;
  nodes: WhiteboardNode[];
}

export interface WhiteboardSummary {
  id: string;
  title: string;
  conversation_id: string;
  node_count: number;
  updated_at_ms: number;
  revision: string;
}

export interface WorldRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const FULL_CROP: Readonly<WhiteboardCrop> = Object.freeze({
  u0: 0,
  v0: 0,
  u1: 1,
  v1: 1,
});

export const DEFAULT_CAMERA: Readonly<WhiteboardCamera> = Object.freeze({
  x: 0,
  y: 0,
  zoom: 1,
});

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * Deterministic default board ID for a conversation (shared by Web & Pion):
 * `"wb_"` + sanitized (`[A-Za-z0-9_-]`) first 48 chars of `conversationId`,
 * falling back to `"wb_default"`.
 */
export function defaultConversationBoardId(conversationId: string): string {
  const safe = conversationId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48);
  return safe ? `wb_${safe}` : "wb_default";
}

/**
 * The Task whose board a conversation may open: an `agent_task` owns exactly
 * one board; any other conversation has none.
 */
export function whiteboardTaskConversationId(
  conversation: { kind?: string | undefined; id?: string | undefined } | undefined
): string | undefined {
  return conversation?.kind === "agent_task" && conversation.id
    ? conversation.id
    : undefined;
}

export function isValidBoardId(id: string): boolean {
  return BOARD_ID_REGEX.test(id);
}

export function isValidUploadPath(path: string): boolean {
  return UPLOAD_PATH_REGEX.test(path);
}

export function isValidEditAction(action: unknown): action is WhiteboardEditAction {
  return (
    typeof action === "string" &&
    (WHITEBOARD_EDIT_ACTIONS as readonly string[]).includes(action)
  );
}

/**
 * Clamps and normalizes a UV crop rectangle so it never flips and always
 * respects the minimum span (0.02) within [0, 1].
 */
export function normalizeCrop(
  crop: Partial<WhiteboardCrop> | null | undefined
): WhiteboardCrop {
  if (!crop) return { ...FULL_CROP };
  let u0 = isFiniteNumber(crop.u0) ? Math.min(1, Math.max(0, crop.u0)) : 0;
  let v0 = isFiniteNumber(crop.v0) ? Math.min(1, Math.max(0, crop.v0)) : 0;
  let u1 = isFiniteNumber(crop.u1) ? Math.min(1, Math.max(0, crop.u1)) : 1;
  let v1 = isFiniteNumber(crop.v1) ? Math.min(1, Math.max(0, crop.v1)) : 1;

  if (u0 > u1) {
    const tmp = u0;
    u0 = u1;
    u1 = tmp;
  }
  if (v0 > v1) {
    const tmp = v0;
    v0 = v1;
    v1 = tmp;
  }

  if (u1 - u0 < MIN_CROP_SPAN) {
    if (u0 + MIN_CROP_SPAN <= 1) {
      u1 = u0 + MIN_CROP_SPAN;
    } else {
      u1 = 1;
      u0 = 1 - MIN_CROP_SPAN;
    }
  }
  if (v1 - v0 < MIN_CROP_SPAN) {
    if (v0 + MIN_CROP_SPAN <= 1) {
      v1 = v0 + MIN_CROP_SPAN;
    } else {
      v1 = 1;
      v0 = 1 - MIN_CROP_SPAN;
    }
  }

  return { u0, v0, u1, v1 };
}

export function isFullCrop(crop: WhiteboardCrop | null | undefined): boolean {
  if (!crop) return true;
  return (
    crop.u0 <= 1e-4 && crop.v0 <= 1e-4 && crop.u1 >= 1 - 1e-4 && crop.v1 >= 1 - 1e-4
  );
}

export function isValidCrop(crop: WhiteboardCrop): boolean {
  return (
    isFiniteNumber(crop.u0) &&
    isFiniteNumber(crop.v0) &&
    isFiniteNumber(crop.u1) &&
    isFiniteNumber(crop.v1) &&
    crop.u0 >= 0 &&
    crop.v0 >= 0 &&
    crop.u1 <= 1 &&
    crop.v1 <= 1 &&
    crop.u1 - crop.u0 >= MIN_CROP_SPAN - 1e-9 &&
    crop.v1 - crop.v0 >= MIN_CROP_SPAN - 1e-9
  );
}

export function createWhiteboardId(
  prefix: "wb" | "n" | "wb-edit",
  timestampMs: number,
  seq: number
): string {
  const tsPart = Math.max(0, Math.floor(timestampMs)).toString(36);
  const seqPart = Math.max(0, Math.floor(seq)).toString(36).padStart(4, "0");
  return `${prefix}_${tsPart}${seqPart}`;
}

export function createEmptyBoard(params: {
  id: string;
  title: string;
  conversationId: string;
  nowMs: number;
}): WhiteboardDocument {
  return {
    schema_version: WHITEBOARD_SCHEMA_VERSION,
    id: params.id,
    title: params.title,
    conversation_id: params.conversationId,
    created_at_ms: params.nowMs,
    updated_at_ms: params.nowMs,
    camera: { ...DEFAULT_CAMERA },
    canvas: { ...DEFAULT_CANVAS_SETTINGS },
    nodes: [],
  };
}

export function isValidVideoPlaybackRate(
  value: unknown
): value is WhiteboardVideoPlaybackRate {
  return value === 0.5 || value === 1 || value === 1.5 || value === 2;
}

export function normalizeVideoMeta(raw: unknown): WhiteboardVideoMeta | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (!isFiniteNumber(obj.duration_ms) || obj.duration_ms < 0) return null;
  const duration_ms = Math.round(obj.duration_ms);

  let trim_start_ms =
    isFiniteNumber(obj.trim_start_ms) && obj.trim_start_ms >= 0
      ? Math.round(obj.trim_start_ms)
      : undefined;
  let trim_end_ms =
    isFiniteNumber(obj.trim_end_ms) && obj.trim_end_ms >= 0
      ? Math.round(obj.trim_end_ms)
      : undefined;

  if (trim_start_ms !== undefined || trim_end_ms !== undefined) {
    const start = Math.max(0, Math.min(duration_ms, trim_start_ms ?? 0));
    const end = Math.max(0, Math.min(duration_ms, trim_end_ms ?? duration_ms));
    const minSpan = duration_ms >= MIN_VIDEO_TRIM_MS ? MIN_VIDEO_TRIM_MS : 0;
    if (end - start < minSpan || end <= start) {
      trim_start_ms = undefined;
      trim_end_ms = undefined;
    } else {
      trim_start_ms = start;
      trim_end_ms = end;
    }
  }

  let poster_path: string | undefined;
  if (typeof obj.poster_path === "string" && obj.poster_path.length > 0) {
    if (!isValidUploadPath(obj.poster_path)) return null;
    poster_path = obj.poster_path;
  }

  return {
    duration_ms,
    ...(trim_start_ms !== undefined ? { trim_start_ms } : {}),
    ...(trim_end_ms !== undefined ? { trim_end_ms } : {}),
    ...(poster_path !== undefined ? { poster_path } : {}),
    muted: Boolean(obj.muted),
    playback_rate: isValidVideoPlaybackRate(obj.playback_rate) ? obj.playback_rate : 1,
    loop: obj.loop === undefined ? true : Boolean(obj.loop),
  };
}

export function effectiveVideoRange(video: WhiteboardVideoMeta | null | undefined): {
  startMs: number;
  endMs: number;
  durationMs: number;
} {
  const total = Math.max(0, Math.round(video?.duration_ms ?? 0));
  const startMs = Math.max(0, Math.min(total, Math.round(video?.trim_start_ms ?? 0)));
  const rawEnd =
    video?.trim_end_ms !== undefined
      ? Math.max(0, Math.min(total, Math.round(video.trim_end_ms)))
      : total;
  const endMs = rawEnd > startMs ? rawEnd : total;
  return { startMs, endMs, durationMs: Math.max(0, endMs - startMs) };
}

export function isVideoTrimmed(video: WhiteboardVideoMeta | null | undefined): boolean {
  if (!video || video.duration_ms <= 0) return false;
  const { startMs, endMs } = effectiveVideoRange(video);
  return startMs > 0 || endMs < video.duration_ms;
}

/** True when trim, mute, or speed differs from the raw uploaded video (needs server export). */
export function isVideoEdited(video: WhiteboardVideoMeta | null | undefined): boolean {
  if (!video) return false;
  return (
    isVideoTrimmed(video) || Boolean(video.muted) || (video.playback_rate ?? 1) !== 1
  );
}

/** True when playhead `timeMs` leaves at least `MIN_VIDEO_TRIM_MS` (200ms) on both sides. */
export function canSplitVideoAt(
  video: WhiteboardVideoMeta | null | undefined,
  timeMs: number
): boolean {
  if (!video || video.duration_ms < MIN_VIDEO_TRIM_MS * 2) return false;
  const { startMs, endMs } = effectiveVideoRange(video);
  return timeMs >= startMs + MIN_VIDEO_TRIM_MS && timeMs <= endMs - MIN_VIDEO_TRIM_MS;
}

export function formatVideoTime(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function formatTenthsClock(tenths: number): string {
  const mins = Math.floor(tenths / 600);
  const secs = Math.floor((tenths % 600) / 10);
  const t = tenths % 10;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${t}`;
}

/**
 * Formats a Trim range with 0.1s precision and exact arithmetic consistency:
 * both bounds round to tenths of a second first so `end - start === duration`.
 */
export function formatVideoTrimReadout(startMs: number, endMs: number): string {
  const startT = Math.max(0, Math.round(startMs / 100));
  const endT = Math.max(startT, Math.round(endMs / 100));
  const spanT = endT - startT;
  return `${formatTenthsClock(startT)} – ${formatTenthsClock(endT)} (${(spanT / 10).toFixed(1)}s)`;
}

export function cloneNode(node: WhiteboardNode): WhiteboardNode {
  return {
    ...node,
    asset: { ...node.asset },
    crop: { ...node.crop },
    ...(node.video ? { video: { ...node.video } } : {}),
    lineage: { ...node.lineage },
    pending_task: node.pending_task ? { ...node.pending_task } : null,
  };
}

export function cloneBoard(board: WhiteboardDocument): WhiteboardDocument {
  return {
    ...board,
    camera: { ...board.camera },
    canvas: normalizeCanvasSettings(board.canvas),
    nodes: board.nodes.map(cloneNode),
  };
}

export type ValidateBoardResult =
  | { ok: true; board: WhiteboardDocument }
  | { ok: false; error: string };

export function validateBoard(raw: unknown): ValidateBoardResult {
  if (!raw || typeof raw !== "object") {
    return { ok: false, error: "Board must be an object." };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.schema_version !== WHITEBOARD_SCHEMA_VERSION) {
    return { ok: false, error: "Unsupported schema_version." };
  }
  if (typeof obj.id !== "string" || !isValidBoardId(obj.id)) {
    return { ok: false, error: "Invalid board id." };
  }
  if (typeof obj.title !== "string") {
    return { ok: false, error: "Board title must be a string." };
  }
  if (typeof obj.conversation_id !== "string" || obj.conversation_id.length === 0) {
    return { ok: false, error: "Board conversation_id is required." };
  }
  if (!isFiniteNumber(obj.created_at_ms) || !isFiniteNumber(obj.updated_at_ms)) {
    return { ok: false, error: "Board timestamps must be finite numbers." };
  }
  const cam = obj.camera as Record<string, unknown> | undefined;
  if (
    !cam ||
    typeof cam !== "object" ||
    !isFiniteNumber(cam.x) ||
    !isFiniteNumber(cam.y) ||
    !isFiniteNumber(cam.zoom) ||
    cam.zoom <= 0
  ) {
    return { ok: false, error: "Invalid camera." };
  }
  if (!Array.isArray(obj.nodes)) {
    return { ok: false, error: "Board nodes must be an array." };
  }
  if (obj.nodes.length > MAX_BOARD_NODES) {
    return { ok: false, error: `Board exceeds max ${MAX_BOARD_NODES} nodes.` };
  }

  const seenIds = new Set<string>();
  const nodes: WhiteboardNode[] = [];
  for (let i = 0; i < obj.nodes.length; i++) {
    const rawNode = obj.nodes[i];
    if (!rawNode || typeof rawNode !== "object") {
      return { ok: false, error: `Node at index ${i} must be an object.` };
    }
    const n = rawNode as Record<string, unknown>;
    if (typeof n.id !== "string" || n.id.length === 0 || seenIds.has(n.id)) {
      return { ok: false, error: `Invalid or duplicate node id at index ${i}.` };
    }
    seenIds.add(n.id);
    const kind: WhiteboardNodeKind =
      n.kind === undefined ? "image" : (n.kind as WhiteboardNodeKind);
    if (kind !== "image" && kind !== "video") {
      return { ok: false, error: `Unsupported node kind at index ${i}.` };
    }
    if (
      !isFiniteNumber(n.x) ||
      !isFiniteNumber(n.y) ||
      !isFiniteNumber(n.w) ||
      !isFiniteNumber(n.h) ||
      n.w <= 0 ||
      n.h <= 0 ||
      !isFiniteNumber(n.natural_w) ||
      !isFiniteNumber(n.natural_h) ||
      n.natural_w <= 0 ||
      n.natural_h <= 0 ||
      !isFiniteNumber(n.z_index) ||
      !isFiniteNumber(n.updated_at_ms)
    ) {
      return { ok: false, error: `Invalid numeric fields on node ${n.id}.` };
    }
    const asset = n.asset as Record<string, unknown> | undefined;
    if (
      !asset ||
      typeof asset !== "object" ||
      typeof asset.file_path !== "string" ||
      typeof asset.mime_type !== "string"
    ) {
      return { ok: false, error: `Invalid asset on node ${n.id}.` };
    }
    if (asset.file_path.length > 0 && !isValidUploadPath(asset.file_path)) {
      return { ok: false, error: `Invalid upload path on node ${n.id}.` };
    }
    const rawCrop = n.crop as WhiteboardCrop | null | undefined;
    const crop = rawCrop ? { ...rawCrop } : { ...FULL_CROP };
    if (!isValidCrop(crop)) {
      return { ok: false, error: `Invalid crop bounds on node ${n.id}.` };
    }
    let video: WhiteboardVideoMeta | undefined;
    if (kind === "video") {
      const normalized = normalizeVideoMeta(n.video ?? { duration_ms: 0 });
      if (!normalized) {
        return { ok: false, error: `Invalid video metadata on node ${n.id}.` };
      }
      video = normalized;
    }
    const rawLineage = (n.lineage ?? {}) as Record<string, unknown>;
    const lineage: WhiteboardLineage = {
      parent_node_id:
        typeof rawLineage.parent_node_id === "string"
          ? rawLineage.parent_node_id
          : null,
      source_task_id:
        typeof rawLineage.source_task_id === "string"
          ? rawLineage.source_task_id
          : null,
      action: isValidEditAction(rawLineage.action) ? rawLineage.action : null,
      prompt: typeof rawLineage.prompt === "string" ? rawLineage.prompt : null,
    };

    let pending_task: WhiteboardPendingTask | null = null;
    if (n.pending_task !== null && n.pending_task !== undefined) {
      const pt = n.pending_task as Record<string, unknown>;
      if (
        typeof pt !== "object" ||
        typeof pt.task_id !== "string" ||
        pt.task_id.length < 1 ||
        pt.task_id.length > 128 ||
        !isValidEditAction(pt.action) ||
        (pt.status !== "running" && pt.status !== "failed")
      ) {
        return { ok: false, error: `Invalid pending_task on node ${n.id}.` };
      }
      pending_task = {
        task_id: pt.task_id,
        action: pt.action,
        status: pt.status,
        prompt: typeof pt.prompt === "string" ? pt.prompt : null,
        error: typeof pt.error === "string" ? pt.error : null,
      };
    }

    nodes.push({
      id: n.id,
      kind,
      title: typeof n.title === "string" ? n.title : "",
      x: n.x,
      y: n.y,
      w: n.w,
      h: n.h,
      natural_w: n.natural_w,
      natural_h: n.natural_h,
      z_index: n.z_index,
      locked: Boolean(n.locked),
      asset: {
        file_path: asset.file_path,
        mime_type: asset.mime_type,
        source_conversation_id:
          typeof asset.source_conversation_id === "string"
            ? asset.source_conversation_id
            : null,
        source_message_id:
          typeof asset.source_message_id === "string" ? asset.source_message_id : null,
        source_attachment_index: isFiniteNumber(asset.source_attachment_index)
          ? asset.source_attachment_index
          : null,
      },
      crop,
      ...(video ? { video } : {}),
      lineage,
      pending_task,
      updated_at_ms: n.updated_at_ms,
    });
  }

  return {
    ok: true,
    board: {
      schema_version: WHITEBOARD_SCHEMA_VERSION,
      id: obj.id,
      title: obj.title,
      conversation_id: obj.conversation_id,
      created_at_ms: obj.created_at_ms,
      updated_at_ms: obj.updated_at_ms,
      camera: {
        x: cam.x,
        y: cam.y,
        zoom: Math.min(64, Math.max(0.02, cam.zoom)),
      },
      canvas: normalizeCanvasSettings(obj.canvas),
      nodes,
    },
  };
}

/**
 * Node-level 3-way merge for ETag CAS 412 conflict resolution.
 * Preserves local edits, remote new nodes, and resolves per-node conflicts
 * by `updated_at_ms` (breaking ties in favor of `local`).
 * Always preserves `local.camera` so the user's viewport does not jump.
 */
export function mergeBoards(
  base: WhiteboardDocument | null,
  local: WhiteboardDocument,
  remote: WhiteboardDocument
): WhiteboardDocument {
  const baseMap = new Map<string, WhiteboardNode>();
  if (base) {
    for (const node of base.nodes) baseMap.set(node.id, node);
  }
  const localMap = new Map<string, WhiteboardNode>();
  for (const node of local.nodes) localMap.set(node.id, node);
  const remoteMap = new Map<string, WhiteboardNode>();
  for (const node of remote.nodes) remoteMap.set(node.id, node);

  const allIds = new Set<string>([...localMap.keys(), ...remoteMap.keys()]);

  const mergedNodes: WhiteboardNode[] = [];
  for (const id of allIds) {
    const b = baseMap.get(id);
    const l = localMap.get(id);
    const r = remoteMap.get(id);

    if (l && r) {
      // Both sides have the node: pick the newer timestamp; tie favors local.
      if (r.updated_at_ms > l.updated_at_ms) {
        mergedNodes.push(cloneNode(r));
      } else {
        mergedNodes.push(cloneNode(l));
      }
    } else if (l && !r) {
      // Present locally, absent remotely.
      if (!b) {
        // Added locally since base.
        mergedNodes.push(cloneNode(l));
      } else if (l.updated_at_ms > b.updated_at_ms) {
        // Modified locally while deleted remotely -> preserve local edit.
        mergedNodes.push(cloneNode(l));
      }
      // Else deleted remotely and untouched locally -> drop.
    } else if (!l && r) {
      // Present remotely, absent locally.
      if (!b) {
        // Added remotely since base.
        mergedNodes.push(cloneNode(r));
      } else if (r.updated_at_ms > b.updated_at_ms) {
        // Modified remotely while deleted locally -> preserve remote edit.
        mergedNodes.push(cloneNode(r));
      }
      // Else deleted locally and untouched remotely -> drop.
    }
  }

  mergedNodes.sort((a, b) => a.z_index - b.z_index || a.id.localeCompare(b.id));

  let title = local.title;
  if (base) {
    const localTitleChanged = local.title !== base.title;
    const remoteTitleChanged = remote.title !== base.title;
    if (!localTitleChanged && remoteTitleChanged) {
      title = remote.title;
    } else if (localTitleChanged && remoteTitleChanged) {
      title = remote.updated_at_ms > local.updated_at_ms ? remote.title : local.title;
    }
  } else if (remote.updated_at_ms > local.updated_at_ms) {
    title = remote.title;
  }

  const localCanvas = normalizeCanvasSettings(local.canvas);
  const remoteCanvas = normalizeCanvasSettings(remote.canvas);
  const baseCanvas = base ? normalizeCanvasSettings(base.canvas) : null;
  const remoteNewer = remote.updated_at_ms > local.updated_at_ms;
  const pickCanvasField = <K extends keyof WhiteboardCanvasSettings>(
    key: K
  ): WhiteboardCanvasSettings[K] => {
    if (localCanvas[key] === remoteCanvas[key]) return localCanvas[key];
    if (baseCanvas) {
      const localChanged = localCanvas[key] !== baseCanvas[key];
      const remoteChanged = remoteCanvas[key] !== baseCanvas[key];
      if (!localChanged && remoteChanged) return remoteCanvas[key];
      if (localChanged && !remoteChanged) return localCanvas[key];
    }
    return remoteNewer ? remoteCanvas[key] : localCanvas[key];
  };
  const canvas: WhiteboardCanvasSettings = {
    background: pickCanvasField("background"),
    show_grid: pickCanvasField("show_grid"),
  };

  return {
    schema_version: WHITEBOARD_SCHEMA_VERSION,
    id: local.id,
    title,
    conversation_id: local.conversation_id || remote.conversation_id,
    created_at_ms: Math.min(local.created_at_ms, remote.created_at_ms),
    updated_at_ms: Math.max(local.updated_at_ms, remote.updated_at_ms),
    camera: { ...local.camera },
    canvas,
    nodes: mergedNodes.slice(0, MAX_BOARD_NODES),
  };
}

export const NODE_GAP = 32;
export const COLLISION_MARGIN = 16;
export const MAX_COLUMN_STACK = 3;

export function rectsOverlap(a: WorldRect, b: WorldRect, margin = 0): boolean {
  return (
    a.x < b.x + b.w + margin &&
    a.x + a.w + margin > b.x &&
    a.y < b.y + b.h + margin &&
    a.y + a.h + margin > b.y
  );
}

/**
 * Deterministic collision-free placement for a derived edit (`remove_bg`,
 * `upscale`, `quick_edit`) beside `source` (`whiteboard-contract.md` v5 §6.1).
 *
 * Sibling variants of the same `source` stack vertically in the preferred right
 * column (`colX = source.x + source.w + 32`), up to `MAX_COLUMN_STACK = 3`
 * rows, then advance rightward into a fresh column. Guaranteed zero overlap.
 */
export function placeDerivedNode(
  source: WhiteboardNode,
  width: number,
  height: number,
  nodes: readonly WhiteboardNode[]
): { x: number; y: number } {
  let colX = source.x + source.w + NODE_GAP;

  const rightChildren = nodes.filter(
    (n) => n.lineage.parent_node_id === source.id && Math.abs(n.x - colX) <= 48
  );

  let y = source.y;
  let stackRow = 0;
  let maxRightInCol = colX + width;

  if (rightChildren.length > 0) {
    let lowestBottom = -Infinity;
    for (const child of rightChildren) {
      if (child.y + child.h > lowestBottom) lowestBottom = child.y + child.h;
      if (child.x + child.w > maxRightInCol) maxRightInCol = child.x + child.w;
    }
    y = lowestBottom + NODE_GAP;
    stackRow = rightChildren.length;
  }

  for (let colAttempt = 0; colAttempt < 64; colAttempt += 1) {
    while (stackRow < MAX_COLUMN_STACK) {
      const cand: WorldRect = { x: colX, y, w: width, h: height };
      let lowestBlockerBottom = -Infinity;
      let collided = false;
      for (const n of nodes) {
        if (rectsOverlap(cand, n, COLLISION_MARGIN)) {
          collided = true;
          if (n.y + n.h > lowestBlockerBottom) lowestBlockerBottom = n.y + n.h;
          if (n.x + n.w > maxRightInCol) maxRightInCol = n.x + n.w;
        }
      }
      if (!collided) {
        return { x: colX, y };
      }
      y = lowestBlockerBottom + NODE_GAP;
      stackRow += 1;
    }

    colX = Math.max(colX + width, maxRightInCol) + NODE_GAP;
    y = source.y;
    stackRow = 0;
    maxRightInCol = colX + width;
  }

  let maxRight = colX;
  for (const n of nodes) {
    if (n.x + n.w > maxRight) maxRight = n.x + n.w;
  }
  return { x: maxRight + NODE_GAP, y: source.y };
}

/**
 * Places additional horizontal nodes to the right of `anchor` along `anchor.y`,
 * stepping right on any collision against `occupied` (and each other).
 */
export function placeHorizontalFollowing(
  anchor: WorldRect,
  sizes: readonly { w: number; h: number }[],
  existing: readonly WorldRect[]
): { x: number; y: number }[] {
  const occupied: WorldRect[] = [...existing, anchor];
  const positions: { x: number; y: number }[] = [];
  let prevRight = anchor.x + anchor.w;
  const rowY = anchor.y;

  for (const size of sizes) {
    let x = prevRight + NODE_GAP;
    for (let guard = 0; guard < 128; guard += 1) {
      const cand: WorldRect = { x, y: rowY, w: size.w, h: size.h };
      let maxBlockerRight = -Infinity;
      let collided = false;
      for (const occ of occupied) {
        if (rectsOverlap(cand, occ, COLLISION_MARGIN)) {
          collided = true;
          if (occ.x + occ.w > maxBlockerRight) maxBlockerRight = occ.x + occ.w;
        }
      }
      if (!collided) break;
      x = maxBlockerRight + NODE_GAP;
    }
    const placed: WorldRect = { x, y: rowY, w: size.w, h: size.h };
    occupied.push(placed);
    positions.push({ x, y: rowY });
    prevRight = x + size.w;
  }

  return positions;
}

/**
 * Deterministic collision-free placement for multi-output `split_layers`:
 * layer 0 uses `placeDerivedNode`, subsequent layers expand horizontally
 * rightward along `layer0.y` with `NODE_GAP = 32` and collision avoidance.
 */
export function placeSplitLayersNodes(
  source: WhiteboardNode,
  sizes: readonly { w: number; h: number }[],
  nodes: readonly WhiteboardNode[]
): { x: number; y: number }[] {
  if (sizes.length === 0) return [];
  const firstSize = sizes[0]!;
  const firstPos = placeDerivedNode(source, firstSize.w, firstSize.h, nodes);
  if (sizes.length === 1) return [firstPos];

  const rest = placeHorizontalFollowing(
    { x: firstPos.x, y: firstPos.y, w: firstSize.w, h: firstSize.h },
    sizes.slice(1),
    nodes
  );
  return [firstPos, ...rest];
}

/**
 * Deterministic collision-free placement for standalone nodes opened from chat
 * or dropped onto the canvas (`whiteboard-contract.md` v5 §6.1).
 *
 * Empty board -> `(0, 0)`. Otherwise appends to the bottom row until row width
 * exceeds `max(avgW, 240) * 3.5`, then wraps cleanly to a new row.
 */
export function placeStandaloneNode(
  width: number,
  height: number,
  nodes: readonly WhiteboardNode[]
): { x: number; y: number } {
  if (nodes.length === 0) {
    return { x: 0, y: 0 };
  }

  let boardMinX = Infinity;
  let boardMaxBottom = -Infinity;
  let totalW = 0;
  let bottomAnchor = nodes[0]!;
  for (const n of nodes) {
    if (n.x < boardMinX) boardMinX = n.x;
    if (n.y + n.h > boardMaxBottom) {
      boardMaxBottom = n.y + n.h;
      bottomAnchor = n;
    }
    totalW += n.w;
  }
  const avgW = totalW / nodes.length;
  const maxRowWidth = Math.max(avgW, 240) * 3.5;

  const rowNodes = nodes.filter(
    (n) => n.y < bottomAnchor.y + bottomAnchor.h && n.y + n.h > bottomAnchor.y
  );
  let rowLeft = Infinity;
  let rowRight = -Infinity;
  let rowY = Infinity;
  for (const n of rowNodes) {
    if (n.x < rowLeft) rowLeft = n.x;
    if (n.x + n.w > rowRight) rowRight = n.x + n.w;
    if (n.y < rowY) rowY = n.y;
  }

  let x: number;
  let y: number;
  if (rowRight + NODE_GAP + width - rowLeft <= maxRowWidth) {
    x = rowRight + NODE_GAP;
    y = rowY;
  } else {
    x = boardMinX;
    y = boardMaxBottom + NODE_GAP;
  }

  for (let guard = 0; guard < 128; guard += 1) {
    const cand: WorldRect = { x, y, w: width, h: height };
    let maxBlockerRight = -Infinity;
    let maxBlockerBottom = -Infinity;
    let collided = false;
    for (const n of nodes) {
      if (rectsOverlap(cand, n, COLLISION_MARGIN)) {
        collided = true;
        if (n.x + n.w > maxBlockerRight) maxBlockerRight = n.x + n.w;
        if (n.y + n.h > maxBlockerBottom) maxBlockerBottom = n.y + n.h;
      }
    }
    if (!collided) return { x, y };
    const nextX = maxBlockerRight + NODE_GAP;
    if (nextX + width - boardMinX <= maxRowWidth) {
      x = nextX;
    } else {
      x = boardMinX;
      y = Math.max(y + height, maxBlockerBottom) + NODE_GAP;
    }
  }

  return { x: boardMinX, y: boardMaxBottom + NODE_GAP };
}

/**
 * Finds a clean non-overlapping world position for a new node of size `(w, h)`.
 * If `anchor` is provided, places to the right of `anchor` first, stepping right
 * or down until clear of existing nodes.
 */
export function findNonOverlappingPlacement(
  nodes: readonly WhiteboardNode[],
  w: number,
  h: number,
  anchor?: { x: number; y: number }
): { x: number; y: number } {
  const gap = 32;
  const startX = anchor ? anchor.x : 80;
  const startY = anchor ? anchor.y : 80;

  const isFree = (x: number, y: number) =>
    !nodes.some((n) => rectsOverlap({ x, y, w, h }, n, 12));

  if (isFree(startX, startY)) {
    return { x: startX, y: startY };
  }

  // Step right in columns, wrapping to next row every 4 tries.
  for (let row = 0; row < 20; row++) {
    for (let col = 0; col < 6; col++) {
      const cx = startX + col * (w + gap);
      const cy = startY + row * (h + gap);
      if (isFree(cx, cy)) {
        return { x: cx, y: cy };
      }
    }
  }

  // Fallback: place to the right of the rightmost node.
  let maxRight = startX;
  for (const n of nodes) {
    if (n.x + n.w > maxRight) maxRight = n.x + n.w;
  }
  return { x: maxRight + gap, y: startY };
}

export function nextZIndex(nodes: readonly WhiteboardNode[]): number {
  let max = 0;
  for (const n of nodes) {
    if (n.z_index > max) max = n.z_index;
  }
  return max + 1;
}
