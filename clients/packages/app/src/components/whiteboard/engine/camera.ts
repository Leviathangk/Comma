/**
 * 240Hz Figma-grade camera math:
 * - Logarithmic cursor-anchored zoom
 * - 1:1 trackpad pan
 * - Analytical critically-damped spring f(now - start) (zero dt accumulation)
 * - Sidebar resize center lock
 */

import type { WhiteboardCamera, WorldRect } from "./schema";

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 64.0;
export const ZOOM_WHEEL_SENSITIVITY = 0.0022;
export const CAMERA_SPRING_DURATION_MS = 220;
export const PAIR_REFRAME_DURATION_MS = 300;
export const MIN_VISIBLE_NODE_SCREEN_W = 40;

export const SAFE_VIEWPORT_PADDING = {
  top: 72,
  bottom: 88,
  left: 48,
  right: 48,
} as const;

const CRITICALLY_DAMPED_OMEGA = 7.0;
const CRITICALLY_DAMPED_END =
  1 - (1 + CRITICALLY_DAMPED_OMEGA) * Math.exp(-CRITICALLY_DAMPED_OMEGA);

export interface CameraSpring {
  from: WhiteboardCamera;
  to: WhiteboardCamera;
  startMs: number;
  durationMs: number;
}

export function clampZoom(zoom: number): number {
  if (!Number.isFinite(zoom) || zoom <= 0) return 1;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export function screenToWorld(
  camera: WhiteboardCamera,
  screenX: number,
  screenY: number
): { x: number; y: number } {
  const z = clampZoom(camera.zoom);
  return {
    x: (screenX - camera.x) / z,
    y: (screenY - camera.y) / z,
  };
}

export function worldToScreen(
  camera: WhiteboardCamera,
  worldX: number,
  worldY: number
): { x: number; y: number } {
  const z = clampZoom(camera.zoom);
  return {
    x: worldX * z + camera.x,
    y: worldY * z + camera.y,
  };
}

export function panCamera(
  camera: WhiteboardCamera,
  deltaScreenX: number,
  deltaScreenY: number
): WhiteboardCamera {
  if (!Number.isFinite(deltaScreenX) || !Number.isFinite(deltaScreenY)) {
    return camera;
  }
  return {
    x: camera.x + deltaScreenX,
    y: camera.y + deltaScreenY,
    zoom: clampZoom(camera.zoom),
  };
}

/**
 * Zooms strictly anchored at `(screenX, screenY)` so the world point under the
 * cursor stays pixel-identical before and after zooming.
 */
export function zoomToAtPoint(
  camera: WhiteboardCamera,
  screenX: number,
  screenY: number,
  nextZoomRaw: number
): WhiteboardCamera {
  if (!Number.isFinite(screenX) || !Number.isFinite(screenY)) return camera;
  const oldZoom = clampZoom(camera.zoom);
  const nextZoom = clampZoom(nextZoomRaw);
  if (nextZoom === oldZoom) return camera;

  const worldX = (screenX - camera.x) / oldZoom;
  const worldY = (screenY - camera.y) / oldZoom;
  return {
    x: screenX - worldX * nextZoom,
    y: screenY - worldY * nextZoom,
    zoom: nextZoom,
  };
}

/**
 * Logarithmic wheel/pinch zoom: z' = clamp(z * exp(-dy * 0.0022), 0.02, 64).
 */
export function zoomWheelAtPoint(
  camera: WhiteboardCamera,
  screenX: number,
  screenY: number,
  deltaY: number
): WhiteboardCamera {
  if (!Number.isFinite(deltaY) || deltaY === 0) return camera;
  const nextZoom = clampZoom(
    clampZoom(camera.zoom) * Math.exp(-deltaY * ZOOM_WHEEL_SENSITIVITY)
  );
  return zoomToAtPoint(camera, screenX, screenY, nextZoom);
}

/**
 * Preserves the world coordinate at the center of the viewport when the right
 * sidebar is dragged wider or narrower (zero visual jump).
 */
export function lockCenterOnResize(
  camera: WhiteboardCamera,
  oldWidth: number,
  newWidth: number,
  oldHeight = 0,
  newHeight = 0
): WhiteboardCamera {
  const dw = Number.isFinite(newWidth - oldWidth) ? newWidth - oldWidth : 0;
  const dh = Number.isFinite(newHeight - oldHeight) ? newHeight - oldHeight : 0;
  return {
    x: camera.x + dw * 0.5,
    y: camera.y + dh * 0.5,
    zoom: clampZoom(camera.zoom),
  };
}

/**
 * Analytical critically-damped spring progress in [0, 1] as a pure function of
 * elapsed time `f(now - start)`. Strictly deterministic with zero dt accumulation.
 */
export function criticallyDampedProgress(
  elapsedMs: number,
  durationMs = CAMERA_SPRING_DURATION_MS
): number {
  if (durationMs <= 0 || elapsedMs >= durationMs) return 1;
  if (elapsedMs <= 0) return 0;
  const t = elapsedMs / durationMs;
  const raw =
    1 - (1 + CRITICALLY_DAMPED_OMEGA * t) * Math.exp(-CRITICALLY_DAMPED_OMEGA * t);
  return Math.min(1, Math.max(0, raw / CRITICALLY_DAMPED_END));
}

export function createCameraSpring(
  from: WhiteboardCamera,
  to: WhiteboardCamera,
  startMs: number,
  durationMs = CAMERA_SPRING_DURATION_MS
): CameraSpring {
  return {
    from: { x: from.x, y: from.y, zoom: clampZoom(from.zoom) },
    to: { x: to.x, y: to.y, zoom: clampZoom(to.zoom) },
    startMs,
    durationMs,
  };
}

export function evaluateCameraSpring(
  spring: CameraSpring,
  nowMs: number
): { camera: WhiteboardCamera; done: boolean } {
  const elapsed = nowMs - spring.startMs;
  if (elapsed >= spring.durationMs) {
    return { camera: { ...spring.to }, done: true };
  }
  const p = criticallyDampedProgress(elapsed, spring.durationMs);
  // Interpolate zoom in log-space so zoom motion feels perceptually linear.
  const logFrom = Math.log(spring.from.zoom);
  const logTo = Math.log(spring.to.zoom);
  const zoom = clampZoom(Math.exp(logFrom + (logTo - logFrom) * p));
  return {
    camera: {
      x: spring.from.x + (spring.to.x - spring.from.x) * p,
      y: spring.from.y + (spring.to.y - spring.from.y) * p,
      zoom,
    },
    done: false,
  };
}

export function computeFitCamera(
  bounds: WorldRect,
  viewportW: number,
  viewportH: number,
  padding = 56,
  maxZoom = 1.5
): WhiteboardCamera {
  if (viewportW <= 0 || viewportH <= 0 || bounds.w <= 0 || bounds.h <= 0) {
    return { x: 0, y: 0, zoom: 1 };
  }
  const availW = Math.max(32, viewportW - padding * 2);
  const availH = Math.max(32, viewportH - padding * 2);
  const zoom = clampZoom(Math.min(availW / bounds.w, availH / bounds.h, maxZoom));
  const cx = bounds.x + bounds.w * 0.5;
  const cy = bounds.y + bounds.h * 0.5;
  return {
    x: viewportW * 0.5 - cx * zoom,
    y: viewportH * 0.5 - cy * zoom,
    zoom,
  };
}

/** Height of the bottom Video Editor Bar before it is measured. */
export const VIDEO_EDITOR_BAR_DEFAULT_H = 138;
/** The bar's bottom offset (12) plus the clearance kept above it (16). */
export const VIDEO_EDITOR_BAR_GAP_PX = 28;
/** Below this viewport width the focus stage uses the narrow margins. */
const VIDEO_EDITOR_FOCUS_NARROW_W = 480;

/**
 * Camera that centers `node` on the stage left between the top crumb and
 * floating toolbar and the bottom Video Editor Bar. Returns `null` when the
 * stage or the node has no usable size.
 */
export function computeVideoEditorFocusCamera(
  node: WorldRect,
  viewportW: number,
  viewportH: number,
  editorBarHeight = VIDEO_EDITOR_BAR_DEFAULT_H,
  minZoom = MIN_ZOOM,
  maxZoom = MAX_ZOOM
): WhiteboardCamera | null {
  const values = [
    node.x,
    node.y,
    node.w,
    node.h,
    viewportW,
    viewportH,
    editorBarHeight,
  ];
  if (!values.every(Number.isFinite) || node.w <= 0 || node.h <= 0) return null;
  const narrow = viewportW < VIDEO_EDITOR_FOCUS_NARROW_W;
  const safeTop = narrow ? 84 : 96;
  const safeLeft = narrow ? 20 : 40;
  const safeBottom =
    viewportH - (Math.max(0, editorBarHeight) + VIDEO_EDITOR_BAR_GAP_PX);
  const availW = viewportW - safeLeft * 2;
  const availH = safeBottom - safeTop;
  if (availW <= 32 || availH <= 32) return null;
  const hi = Math.min(maxZoom, 1.5);
  const lo = Math.min(minZoom, hi);
  const fit = Math.min(availW / node.w, availH / node.h) * 0.92;
  const zoom = Math.min(hi, Math.max(lo, fit));
  return {
    x: safeLeft + availW * 0.5 - (node.x + node.w * 0.5) * zoom,
    y: safeTop + availH * 0.5 - (node.y + node.h * 0.5) * zoom,
    zoom,
  };
}

export function viewportWorldBounds(
  camera: WhiteboardCamera,
  viewportW: number,
  viewportH: number
): WorldRect {
  const topLeft = screenToWorld(camera, 0, 0);
  const bottomRight = screenToWorld(camera, viewportW, viewportH);
  return {
    x: topLeft.x,
    y: topLeft.y,
    w: Math.max(0, bottomRight.x - topLeft.x),
    h: Math.max(0, bottomRight.y - topLeft.y),
  };
}

/**
 * Exact `cubic-bezier(0.22, 1, 0.36, 1)` smooth-out curve in [0, 1].
 */
export function easeSmoothOut(progress: number): number {
  if (progress <= 0) return 0;
  if (progress >= 1) return 1;
  // Control points: P1 = (0.22, 1.0), P2 = (0.36, 1.0)
  const cx = 3 * 0.22;
  const bx = 3 * (0.36 - 0.22) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * 1.0;
  const by = 3 * (1.0 - 1.0) - cy;
  const ay = 1 - cy - by;

  let t = progress;
  for (let i = 0; i < 5; i += 1) {
    const x = ((ax * t + bx) * t + cx) * t - progress;
    const dx = (3 * ax * t + 2 * bx) * t + cx;
    if (Math.abs(dx) < 1e-6) break;
    t = Math.min(1, Math.max(0, t - x / dx));
  }
  return ((ay * t + by) * t + cy) * t;
}

/**
 * Computes a reframed camera when `newNode` would be clipped, off-screen, or
 * narrower than `MIN_VISIBLE_NODE_SCREEN_W` inside the safe viewport rect
 * (`whiteboard-contract.md` v5 §6.2).
 *
 * Returns `null` when `newNode` already fits cleanly inside the safe viewport
 * so the camera does not move at all.
 */
export function computeEnsurePairInViewCamera(
  camera: WhiteboardCamera,
  source: WorldRect,
  newNode: WorldRect,
  viewportW: number,
  viewportH: number,
  /** Screen pixels covered at the bottom (an open editor bar); padding is the floor. */
  bottomInsetPx = 0
): WhiteboardCamera | null {
  if (viewportW <= 0 || viewportH <= 0 || newNode.w <= 0 || newNode.h <= 0) {
    return null;
  }

  const safeLeft = SAFE_VIEWPORT_PADDING.left;
  const safeTop = SAFE_VIEWPORT_PADDING.top;
  const safeRight = viewportW - SAFE_VIEWPORT_PADDING.right;
  const inset = Number.isFinite(bottomInsetPx) ? bottomInsetPx : 0;
  const safeBottom = viewportH - Math.max(SAFE_VIEWPORT_PADDING.bottom, inset);

  const z = clampZoom(camera.zoom);
  const nl = newNode.x * z + camera.x;
  const nt = newNode.y * z + camera.y;
  const nr = (newNode.x + newNode.w) * z + camera.x;
  const nb = (newNode.y + newNode.h) * z + camera.y;
  const screenW = nr - nl;

  if (
    nl >= safeLeft &&
    nt >= safeTop &&
    nr <= safeRight &&
    nb <= safeBottom &&
    screenW >= MIN_VISIBLE_NODE_SCREEN_W
  ) {
    return null;
  }

  const ux = Math.min(source.x, newNode.x);
  const uy = Math.min(source.y, newNode.y);
  const ur = Math.max(source.x + source.w, newNode.x + newNode.w);
  const ub = Math.max(source.y + source.h, newNode.y + newNode.h);
  const uw = Math.max(1, ur - ux);
  const uh = Math.max(1, ub - uy);

  const availW = Math.max(32, safeRight - safeLeft);
  const availH = Math.max(32, safeBottom - safeTop);
  const fitZoom = Math.min(availW / uw, availH / uh);
  const targetZoom = clampZoom(Math.min(fitZoom, Math.min(z, 1.0)));

  const safeCx = safeLeft + availW * 0.5;
  const safeCy = safeTop + availH * 0.5;
  return {
    x: safeCx - (ux + uw * 0.5) * targetZoom,
    y: safeCy - (uy + uh * 0.5) * targetZoom,
    zoom: targetZoom,
  };
}
