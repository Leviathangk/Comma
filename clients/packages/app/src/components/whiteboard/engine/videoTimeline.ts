/**
 * Pure geometry of the Video Editor Bar's timeline: ruler ticks, the playhead
 * pill's position and trim drags. No DOM, no state; every input that is zero,
 * negative or not finite gives a finite, in-range result.
 */

import { formatVideoTime } from "./schema";

/** Major ruler steps, in seconds; longer clips use whole minutes. */
const RULER_STEPS_S = [1, 2, 5, 10, 15, 30, 60] as const;
/** Least distance between two major ruler labels. */
export const RULER_MIN_LABEL_GAP_PX = 64;
/** Room a centered `00:00` label needs on each side. */
const RULER_LABEL_HALF_W = 18;
/** Least room between a minor dot and a label's edge. */
const RULER_DOT_GAP_PX = 4;

export interface RulerTick {
  ms: number;
  x: number;
  label: string;
  align: "start" | "center";
}

export interface RulerTicks {
  stepMs: number;
  majors: RulerTick[];
  /** X of one dot between two majors. */
  minors: number[];
}

const EMPTY_TICKS: RulerTicks = { stepMs: 0, majors: [], minors: [] };

function finitePositive(n: number): number {
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * Major labels every `stepMs`, the smallest step that keeps adjacent labels at
 * least `minGapPx` apart, plus one minor dot between majors. A label that would
 * cross the right edge is dropped, so none collide or clip.
 */
export function computeRulerTicks(
  durationMs: number,
  trackWidthPx: number,
  minGapPx: number = RULER_MIN_LABEL_GAP_PX
): RulerTicks {
  const d = finitePositive(durationMs);
  const w = finitePositive(trackWidthPx);
  if (d <= 0 || w <= 0) return EMPTY_TICKS;
  const gap = Math.max(1, finitePositive(minGapPx));
  const pxPerMs = w / d;
  const stepS =
    RULER_STEPS_S.find((s) => s * 1000 * pxPerMs >= gap) ??
    Math.ceil(gap / pxPerMs / 60_000) * 60;
  const stepMs = stepS * 1000;
  const majors: RulerTick[] = [];
  const minors: number[] = [];
  for (let ms = 0; ms <= d; ms += stepMs) {
    const x = ms * pxPerMs;
    if (ms === 0) {
      majors.push({ ms, x, label: formatVideoTime(ms), align: "start" });
    } else if (x + RULER_LABEL_HALF_W <= w) {
      majors.push({ ms, x, label: formatVideoTime(ms), align: "center" });
    }
    // A dot between two labels, clear of the start-aligned first one
    const mid = (ms + stepMs / 2) * pxPerMs;
    const clear = ms > 0 || mid >= RULER_LABEL_HALF_W * 2 + RULER_DOT_GAP_PX;
    if (clear && mid < w - 2) minors.push(mid);
  }
  return { stepMs, majors, minors };
}

/** Left edge of a pill centered on `frac` of the track, kept inside it. */
export function clampTimecodePillX(
  frac: number,
  trackWidthPx: number,
  pillWidthPx: number
): number {
  const w = finitePositive(trackWidthPx);
  const pill = finitePositive(pillWidthPx);
  const f = Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : 0;
  return Math.max(0, Math.min(Math.max(0, w - pill), f * w - pill / 2));
}

export type TrimDragPart = "start" | "end" | "scrub";

export interface TrimDragResult {
  startMs: number;
  endMs: number;
  playheadMs: number;
}

/**
 * Applies a drag of `part` to `frac` of the clip: `0 <= start <= end - minSpan`,
 * `end <= duration`, and a scrub stays inside the range. The playhead follows
 * the dragged edge.
 */
export function resolveTrimDrag(
  part: TrimDragPart,
  frac: number,
  curStartMs: number,
  curEndMs: number,
  durationMs: number,
  minSpanMs: number
): TrimDragResult {
  const d = Math.round(finitePositive(durationMs));
  const span = Math.min(d, Math.round(finitePositive(minSpanMs)));
  const f = Number.isFinite(frac) ? Math.max(0, Math.min(1, frac)) : 0;
  const ms = Math.round(f * d);
  let end = Number.isFinite(curEndMs) ? Math.max(0, Math.min(d, curEndMs)) : d;
  let start = Number.isFinite(curStartMs) ? Math.max(0, Math.min(end, curStartMs)) : 0;
  if (end - start < span) {
    start = Math.max(0, Math.min(start, d - span));
    end = start + span;
  }
  if (part === "start") {
    start = Math.max(0, Math.min(end - span, ms));
    return { startMs: start, endMs: end, playheadMs: start };
  }
  if (part === "end") {
    end = Math.min(d, Math.max(start + span, ms));
    return { startMs: start, endMs: end, playheadMs: end };
  }
  return { startMs: start, endMs: end, playheadMs: Math.max(start, Math.min(end, ms)) };
}

export type RulerMarkKind = "start" | "center" | "dot";

/** The horizontal extent of a ruler mark at `x`: a label (start-aligned or centered) or a dot. */
export function rulerMarkSpan(
  x: number,
  kind: RulerMarkKind
): { left: number; right: number } {
  const at = Number.isFinite(x) ? x : 0;
  if (kind === "start") return { left: at, right: at + RULER_LABEL_HALF_W * 2 };
  if (kind === "center")
    return { left: at - RULER_LABEL_HALF_W, right: at + RULER_LABEL_HALF_W };
  return { left: at - 1, right: at + 1 };
}

/** Clearance kept on each side of the playhead pill. */
export const TIMECODE_PILL_CLEARANCE_PX = 6;

/** Whether a ruler mark spanning `[left, right]` would show under the pill. */
export function isUnderTimecodePill(
  span: { left: number; right: number },
  pillLeft: number,
  pillWidthPx: number,
  clearancePx: number = TIMECODE_PILL_CLEARANCE_PX
): boolean {
  const from = pillLeft - clearancePx;
  const to = pillLeft + finitePositive(pillWidthPx) + clearancePx;
  return span.right > from && span.left < to;
}

/** `MM:SS.d` for the playhead pill. */
export function formatPlayheadTime(ms: number): string {
  const tenths = Number.isFinite(ms) ? Math.max(0, Math.floor(ms / 100)) : 0;
  const mins = Math.floor(tenths / 600);
  const secs = Math.floor((tenths % 600) / 10);
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}.${tenths % 10}`;
}
