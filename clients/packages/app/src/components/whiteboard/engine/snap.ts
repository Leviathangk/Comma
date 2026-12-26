/**
 * Figma-grade smart alignment, equal-spacing detection, and Alt-hover
 * distance measurement. Constant 5px screen threshold, Cmd/Ctrl override.
 */

import type { WhiteboardNode, WorldRect } from "./schema";

export const SNAP_THRESHOLD_SCREEN_PX = 5.0;

export type ResizeHandle = "nw" | "ne" | "sw" | "se";

export interface SnapCrossPoint {
  x: number;
  y: number;
}

export interface SnapGuideLine {
  axis: "x" | "y";
  position: number;
  start: number;
  end: number;
  crosses: SnapCrossPoint[];
}

export interface EqualSpacingSegment {
  from: number;
  to: number;
  crossCoord: number;
  gap: number;
}

export interface EqualSpacingGuide {
  axis: "x" | "y";
  segments: EqualSpacingSegment[];
}

export interface ProjectionLine {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface DistanceMeasurement {
  axis: "x" | "y";
  from: number;
  to: number;
  crossCoord: number;
  distance: number;
  projections: ProjectionLine[];
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: SnapGuideLine[];
  equalSpacing: EqualSpacingGuide[];
}

export interface ResizeSnapResult {
  rect: WorldRect;
  guides: SnapGuideLine[];
}

function rectEdgesX(r: WorldRect): [number, number, number] {
  return [r.x, r.x + r.w * 0.5, r.x + r.w];
}

function rectEdgesY(r: WorldRect): [number, number, number] {
  return [r.y, r.y + r.h * 0.5, r.y + r.h];
}

function rangesOverlap(a0: number, a1: number, b0: number, b1: number): boolean {
  return a0 < b1 && b0 < a1;
}

/**
 * Computes Figma-style smart snap for a moving bounding box against candidate
 * static nodes, including 6-line edge/center snapping and equal-spacing gaps.
 */
export function computeDragSnap(
  moving: WorldRect,
  candidates: readonly WhiteboardNode[],
  zoom: number,
  disableSnap = false
): SnapResult {
  if (disableSnap || candidates.length === 0 || !Number.isFinite(zoom) || zoom <= 0) {
    return { dx: 0, dy: 0, guides: [], equalSpacing: [] };
  }

  const threshold = SNAP_THRESHOLD_SCREEN_PX / zoom;

  let bestDx: number | null = null;
  let bestDistX = threshold + 1e-6;
  let bestDy: number | null = null;
  let bestDistY = threshold + 1e-6;

  const movX = rectEdgesX(moving);
  const movY = rectEdgesY(moving);

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    const candX = rectEdgesX(c);
    const candY = rectEdgesY(c);

    for (let mi = 0; mi < 3; mi++) {
      for (let ci = 0; ci < 3; ci++) {
        const diff = candX[ci]! - movX[mi]!;
        const abs = Math.abs(diff);
        if (abs < bestDistX) {
          bestDistX = abs;
          bestDx = diff;
        }
      }
    }

    for (let mi = 0; mi < 3; mi++) {
      for (let ci = 0; ci < 3; ci++) {
        const diff = candY[ci]! - movY[mi]!;
        const abs = Math.abs(diff);
        if (abs < bestDistY) {
          bestDistY = abs;
          bestDy = diff;
        }
      }
    }
  }

  // Equal-spacing snap on X and Y when edge/center snap didn't lock closer.
  let eqSnapX = findEqualSpacingSnapAxis("x", moving, candidates, threshold);
  if (eqSnapX && Math.abs(eqSnapX.delta) < bestDistX) {
    bestDx = eqSnapX.delta;
    bestDistX = Math.abs(eqSnapX.delta);
  }

  let eqSnapY = findEqualSpacingSnapAxis("y", moving, candidates, threshold);
  if (eqSnapY && Math.abs(eqSnapY.delta) < bestDistY) {
    bestDy = eqSnapY.delta;
    bestDistY = Math.abs(eqSnapY.delta);
  }

  const dx = bestDx ?? 0;
  const dy = bestDy ?? 0;
  const snapped: WorldRect = {
    x: moving.x + dx,
    y: moving.y + dy,
    w: moving.w,
    h: moving.h,
  };

  const guides: SnapGuideLine[] = [];
  const eps = 1e-3;
  const snapX = rectEdgesX(snapped);
  const snapY = rectEdgesY(snapped);

  if (bestDx !== null) {
    const matchedByPos = new Map<number, SnapGuideLine>();
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!;
      const candX = rectEdgesX(c);
      for (let mi = 0; mi < 3; mi++) {
        for (let ci = 0; ci < 3; ci++) {
          if (Math.abs(candX[ci]! - snapX[mi]!) <= eps) {
            const pos = candX[ci]!;
            const key = Math.round(pos * 100);
            const minY = Math.min(snapped.y, c.y);
            const maxY = Math.max(snapped.y + snapped.h, c.y + c.h);
            const existing = matchedByPos.get(key);
            const crosses: SnapCrossPoint[] = [
              { x: pos, y: snapped.y + (mi === 1 ? snapped.h * 0.5 : 0) },
              { x: pos, y: c.y + (ci === 1 ? c.h * 0.5 : 0) },
            ];
            if (mi !== 1) crosses.push({ x: pos, y: snapped.y + snapped.h });
            if (ci !== 1) crosses.push({ x: pos, y: c.y + c.h });
            if (existing) {
              existing.start = Math.min(existing.start, minY);
              existing.end = Math.max(existing.end, maxY);
              existing.crosses.push(...crosses);
            } else {
              matchedByPos.set(key, {
                axis: "x",
                position: pos,
                start: minY,
                end: maxY,
                crosses,
              });
            }
          }
        }
      }
    }
    for (const g of matchedByPos.values()) {
      g.crosses = dedupeCrosses(g.crosses);
      guides.push(g);
    }
  }

  if (bestDy !== null) {
    const matchedByPos = new Map<number, SnapGuideLine>();
    for (let i = 0; i < candidates.length; i++) {
      const c = candidates[i]!;
      const candY = rectEdgesY(c);
      for (let mi = 0; mi < 3; mi++) {
        for (let ci = 0; ci < 3; ci++) {
          if (Math.abs(candY[ci]! - snapY[mi]!) <= eps) {
            const pos = candY[ci]!;
            const key = Math.round(pos * 100);
            const minX = Math.min(snapped.x, c.x);
            const maxX = Math.max(snapped.x + snapped.w, c.x + c.w);
            const existing = matchedByPos.get(key);
            const crosses: SnapCrossPoint[] = [
              { x: snapped.x + (mi === 1 ? snapped.w * 0.5 : 0), y: pos },
              { x: c.x + (ci === 1 ? c.w * 0.5 : 0), y: pos },
            ];
            if (mi !== 1) crosses.push({ x: snapped.x + snapped.w, y: pos });
            if (ci !== 1) crosses.push({ x: c.x + c.w, y: pos });
            if (existing) {
              existing.start = Math.min(existing.start, minX);
              existing.end = Math.max(existing.end, maxX);
              existing.crosses.push(...crosses);
            } else {
              matchedByPos.set(key, {
                axis: "y",
                position: pos,
                start: minX,
                end: maxX,
                crosses,
              });
            }
          }
        }
      }
    }
    for (const g of matchedByPos.values()) {
      g.crosses = dedupeCrosses(g.crosses);
      guides.push(g);
    }
  }

  // Re-evaluate equal spacing at the final snapped position for display pills.
  const equalSpacing: EqualSpacingGuide[] = [];
  eqSnapX = findEqualSpacingSnapAxis("x", snapped, candidates, eps * 10);
  if (eqSnapX) equalSpacing.push(eqSnapX.guide);
  eqSnapY = findEqualSpacingSnapAxis("y", snapped, candidates, eps * 10);
  if (eqSnapY) equalSpacing.push(eqSnapY.guide);

  return { dx, dy, guides, equalSpacing };
}

function dedupeCrosses(points: SnapCrossPoint[]): SnapCrossPoint[] {
  const out: SnapCrossPoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i]!;
    let dup = false;
    for (let j = 0; j < out.length; j++) {
      const q = out[j]!;
      if (Math.abs(p.x - q.x) < 0.5 && Math.abs(p.y - q.y) < 0.5) {
        dup = true;
        break;
      }
    }
    if (!dup) out.push(p);
  }
  return out;
}

function findEqualSpacingSnapAxis(
  axis: "x" | "y",
  moving: WorldRect,
  candidates: readonly WhiteboardNode[],
  threshold: number
): { delta: number; guide: EqualSpacingGuide } | null {
  const isX = axis === "x";
  const mStart = isX ? moving.x : moving.y;
  const mSize = isX ? moving.w : moving.h;
  const mEnd = mStart + mSize;
  const mCross0 = isX ? moving.y : moving.x;
  const mCross1 = isX ? moving.y + moving.h : moving.x + moving.w;

  // Filter candidates that share orthogonal band overlap with moving rect.
  const band: WhiteboardNode[] = [];
  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    const cCross0 = isX ? c.y : c.x;
    const cCross1 = isX ? c.y + c.h : c.x + c.w;
    if (rangesOverlap(mCross0, mCross1, cCross0, cCross1)) {
      band.push(c);
    }
  }
  if (band.length < 2) return null;

  band.sort((a, b) => (isX ? a.x - b.x : a.y - b.y));

  let best: { delta: number; guide: EqualSpacingGuide } | null = null;
  let bestAbs = threshold + 1e-6;

  const crossMid = (a: WorldRect, b: WorldRect) => {
    const a0 = isX ? a.y : a.x;
    const a1 = isX ? a.y + a.h : a.x + a.w;
    const b0 = isX ? b.y : b.x;
    const b1 = isX ? b.y + b.h : b.x + b.w;
    const lo = Math.max(a0, b0);
    const hi = Math.min(a1, b1);
    return (lo + hi) * 0.5;
  };

  // Case 1: moving is strictly between band[i] and band[j] (equal gap on both sides).
  for (let i = 0; i < band.length; i++) {
    const left = band[i]!;
    const lEnd = isX ? left.x + left.w : left.y + left.h;
    for (let j = i + 1; j < band.length; j++) {
      const right = band[j]!;
      const rStart = isX ? right.x : right.y;
      const available = rStart - lEnd - mSize;
      if (available <= 0) continue;
      const targetStart = lEnd + available * 0.5;
      const delta = targetStart - mStart;
      if (Math.abs(delta) < bestAbs) {
        const gap = available * 0.5;
        const snappedMoving: WorldRect = isX
          ? { ...moving, x: targetStart }
          : { ...moving, y: targetStart };
        bestAbs = Math.abs(delta);
        best = {
          delta,
          guide: {
            axis,
            segments: [
              {
                from: lEnd,
                to: targetStart,
                crossCoord: crossMid(left, snappedMoving),
                gap,
              },
              {
                from: targetStart + mSize,
                to: rStart,
                crossCoord: crossMid(snappedMoving, right),
                gap,
              },
            ],
          },
        };
      }
    }
  }

  // Case 2: [A] --gap-- [B] --gap-- [moving]  OR  [moving] --gap-- [A] --gap-- [B]
  for (let i = 0; i < band.length - 1; i++) {
    const a = band[i]!;
    const b = band[i + 1]!;
    const aStart = isX ? a.x : a.y;
    const aEnd = isX ? a.x + a.w : a.y + a.h;
    const bStart = isX ? b.x : b.y;
    const bEnd = isX ? b.x + b.w : b.y + b.h;
    const gap = bStart - aEnd;
    if (gap <= 1) continue;

    // Right of B
    const targetRight = bEnd + gap;
    const deltaRight = targetRight - mStart;
    if (Math.abs(deltaRight) < bestAbs) {
      const snappedMoving: WorldRect = isX
        ? { ...moving, x: targetRight }
        : { ...moving, y: targetRight };
      bestAbs = Math.abs(deltaRight);
      best = {
        delta: deltaRight,
        guide: {
          axis,
          segments: [
            { from: aEnd, to: bStart, crossCoord: crossMid(a, b), gap },
            {
              from: bEnd,
              to: targetRight,
              crossCoord: crossMid(b, snappedMoving),
              gap,
            },
          ],
        },
      };
    }

    // Left of A
    const targetLeftEnd = aStart - gap;
    const deltaLeft = targetLeftEnd - mEnd;
    if (Math.abs(deltaLeft) < bestAbs) {
      const targetLeftStart = targetLeftEnd - mSize;
      const snappedMoving: WorldRect = isX
        ? { ...moving, x: targetLeftStart }
        : { ...moving, y: targetLeftStart };
      bestAbs = Math.abs(deltaLeft);
      best = {
        delta: deltaLeft,
        guide: {
          axis,
          segments: [
            {
              from: targetLeftEnd,
              to: aStart,
              crossCoord: crossMid(snappedMoving, a),
              gap,
            },
            { from: aEnd, to: bStart, crossCoord: crossMid(a, b), gap },
          ],
        },
      };
    }
  }

  return best;
}

/**
 * Snaps actively resized edges against candidate nodes.
 */
export function computeResizeSnap(
  rect: WorldRect,
  handle: ResizeHandle,
  candidates: readonly WhiteboardNode[],
  zoom: number,
  disableSnap = false
): ResizeSnapResult {
  if (disableSnap || candidates.length === 0 || !Number.isFinite(zoom) || zoom <= 0) {
    return { rect, guides: [] };
  }

  const threshold = SNAP_THRESHOLD_SCREEN_PX / zoom;
  const moveLeft = handle === "nw" || handle === "sw";
  const moveTop = handle === "nw" || handle === "ne";

  let next = { ...rect };
  const guides: SnapGuideLine[] = [];

  const targetX = moveLeft ? next.x : next.x + next.w;
  let bestSnapX: number | null = null;
  let bestDistX = threshold + 1e-6;
  let bestCandX: WhiteboardNode | null = null;

  const targetY = moveTop ? next.y : next.y + next.h;
  let bestSnapY: number | null = null;
  let bestDistY = threshold + 1e-6;
  let bestCandY: WhiteboardNode | null = null;

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i]!;
    for (const cx of rectEdgesX(c)) {
      const d = Math.abs(cx - targetX);
      if (d < bestDistX) {
        bestDistX = d;
        bestSnapX = cx;
        bestCandX = c;
      }
    }
    for (const cy of rectEdgesY(c)) {
      const d = Math.abs(cy - targetY);
      if (d < bestDistY) {
        bestDistY = d;
        bestSnapY = cy;
        bestCandY = c;
      }
    }
  }

  if (bestSnapX !== null && bestCandX) {
    if (moveLeft) {
      const right = next.x + next.w;
      if (right - bestSnapX >= 16) {
        next = { ...next, x: bestSnapX, w: right - bestSnapX };
      }
    } else if (bestSnapX - next.x >= 16) {
      next = { ...next, w: bestSnapX - next.x };
    }
    guides.push({
      axis: "x",
      position: bestSnapX,
      start: Math.min(next.y, bestCandX.y),
      end: Math.max(next.y + next.h, bestCandX.y + bestCandX.h),
      crosses: [
        { x: bestSnapX, y: next.y },
        { x: bestSnapX, y: next.y + next.h },
      ],
    });
  }

  if (bestSnapY !== null && bestCandY) {
    if (moveTop) {
      const bottom = next.y + next.h;
      if (bottom - bestSnapY >= 16) {
        next = { ...next, y: bestSnapY, h: bottom - bestSnapY };
      }
    } else if (bestSnapY - next.y >= 16) {
      next = { ...next, h: bestSnapY - next.y };
    }
    guides.push({
      axis: "y",
      position: bestSnapY,
      start: Math.min(next.x, bestCandY.x),
      end: Math.max(next.x + next.w, bestCandY.x + bestCandY.w),
      crosses: [
        { x: next.x, y: bestSnapY },
        { x: next.x + next.w, y: bestSnapY },
      ],
    });
  }

  return { rect: next, guides };
}

/**
 * Computes Figma Alt-hover distance measurements between `source` (selected)
 * and `target` (hovered), including dashed projection lines when edges do not
 * orthogonally overlap.
 */
export function computeAltDistances(
  source: WorldRect,
  target: WorldRect
): DistanceMeasurement[] {
  const out: DistanceMeasurement[] = [];
  const sL = source.x;
  const sR = source.x + source.w;
  const sT = source.y;
  const sB = source.y + source.h;
  const sCx = source.x + source.w * 0.5;
  const sCy = source.y + source.h * 0.5;

  const tL = target.x;
  const tR = target.x + target.w;
  const tT = target.y;
  const tB = target.y + target.h;

  // Horizontal measurement
  if (sR < tL) {
    // Source is strictly left of target
    const dist = tL - sR;
    const overlapY = rangesOverlap(sT, sB, tT, tB);
    const crossY = overlapY ? (Math.max(sT, tT) + Math.min(sB, tB)) * 0.5 : sCy;
    const projections: ProjectionLine[] = [];
    if (!overlapY) {
      const targetEdgeY = crossY < tT ? tT : tB;
      projections.push({ x1: tL, y1: crossY, x2: tL, y2: targetEdgeY });
    }
    out.push({
      axis: "x",
      from: sR,
      to: tL,
      crossCoord: crossY,
      distance: dist,
      projections,
    });
  } else if (tR < sL) {
    // Source is strictly right of target
    const dist = sL - tR;
    const overlapY = rangesOverlap(sT, sB, tT, tB);
    const crossY = overlapY ? (Math.max(sT, tT) + Math.min(sB, tB)) * 0.5 : sCy;
    const projections: ProjectionLine[] = [];
    if (!overlapY) {
      const targetEdgeY = crossY < tT ? tT : tB;
      projections.push({ x1: tR, y1: crossY, x2: tR, y2: targetEdgeY });
    }
    out.push({
      axis: "x",
      from: tR,
      to: sL,
      crossCoord: crossY,
      distance: dist,
      projections,
    });
  } else {
    // Overlapping horizontally: measure left offset if non-zero
    const leftDiff = Math.abs(sL - tL);
    if (leftDiff > 0.5) {
      out.push({
        axis: "x",
        from: Math.min(sL, tL),
        to: Math.max(sL, tL),
        crossCoord: sCy,
        distance: leftDiff,
        projections: [],
      });
    }
  }

  // Vertical measurement
  if (sB < tT) {
    // Source is strictly above target
    const dist = tT - sB;
    const overlapX = rangesOverlap(sL, sR, tL, tR);
    const crossX = overlapX ? (Math.max(sL, tL) + Math.min(sR, tR)) * 0.5 : sCx;
    const projections: ProjectionLine[] = [];
    if (!overlapX) {
      const targetEdgeX = crossX < tL ? tL : tR;
      projections.push({ x1: crossX, y1: tT, x2: targetEdgeX, y2: tT });
    }
    out.push({
      axis: "y",
      from: sB,
      to: tT,
      crossCoord: crossX,
      distance: dist,
      projections,
    });
  } else if (tB < sT) {
    // Source is strictly below target
    const dist = sT - tB;
    const overlapX = rangesOverlap(sL, sR, tL, tR);
    const crossX = overlapX ? (Math.max(sL, tL) + Math.min(sR, tR)) * 0.5 : sCx;
    const projections: ProjectionLine[] = [];
    if (!overlapX) {
      const targetEdgeX = crossX < tL ? tL : tR;
      projections.push({ x1: crossX, y1: tB, x2: targetEdgeX, y2: tB });
    }
    out.push({
      axis: "y",
      from: tB,
      to: sT,
      crossCoord: crossX,
      distance: dist,
      projections,
    });
  } else {
    const topDiff = Math.abs(sT - tT);
    if (topDiff > 0.5) {
      out.push({
        axis: "y",
        from: Math.min(sT, tT),
        to: Math.max(sT, tT),
        crossCoord: sCx,
        distance: topDiff,
        projections: [],
      });
    }
  }

  return out;
}
