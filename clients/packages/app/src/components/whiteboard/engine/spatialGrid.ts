/**
 * 256px bucket spatial hash grid for O(k) hit-testing, marquee selection,
 * and snap-candidate lookup at 240Hz across 1000+ nodes.
 */

import type { WhiteboardNode, WorldRect } from "./schema";

export const SPATIAL_CELL_SIZE = 256;
const CELL_BIAS = 0x800000;
const CELL_STRIDE = 0x1000000;

function cellKey(cx: number, cy: number): number {
  return (cx + CELL_BIAS) * CELL_STRIDE + (cy + CELL_BIAS);
}

export class SpatialGrid {
  private readonly cellSize: number;
  private readonly buckets = new Map<number, WhiteboardNode[]>();
  private readonly seen = new Set<string>();

  constructor(cellSize = SPATIAL_CELL_SIZE) {
    this.cellSize = cellSize;
  }

  clear(): void {
    this.buckets.clear();
  }

  rebuild(nodes: readonly WhiteboardNode[]): void {
    this.buckets.clear();
    const inv = 1 / this.cellSize;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      const minCx = Math.floor(node.x * inv);
      const maxCx = Math.floor((node.x + node.w) * inv);
      const minCy = Math.floor(node.y * inv);
      const maxCy = Math.floor((node.y + node.h) * inv);
      for (let cy = minCy; cy <= maxCy; cy++) {
        for (let cx = minCx; cx <= maxCx; cx++) {
          const key = cellKey(cx, cy);
          let bucket = this.buckets.get(key);
          if (!bucket) {
            bucket = [];
            this.buckets.set(key, bucket);
          }
          bucket.push(node);
        }
      }
    }
  }

  /**
   * Returns all unique nodes whose bounding box intersects `rect`.
   */
  queryRect(rect: WorldRect): WhiteboardNode[] {
    const inv = 1 / this.cellSize;
    const minCx = Math.floor(rect.x * inv);
    const maxCx = Math.floor((rect.x + rect.w) * inv);
    const minCy = Math.floor(rect.y * inv);
    const maxCy = Math.floor((rect.y + rect.h) * inv);

    const results: WhiteboardNode[] = [];
    const rx2 = rect.x + rect.w;
    const ry2 = rect.y + rect.h;
    this.seen.clear();

    for (let cy = minCy; cy <= maxCy; cy++) {
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = this.buckets.get(cellKey(cx, cy));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const node = bucket[i]!;
          if (this.seen.has(node.id)) continue;
          this.seen.add(node.id);
          if (
            node.x <= rx2 &&
            node.x + node.w >= rect.x &&
            node.y <= ry2 &&
            node.y + node.h >= rect.y
          ) {
            results.push(node);
          }
        }
      }
    }
    return results;
  }

  /**
   * Returns the topmost (highest `z_index`) node covering world point `(wx, wy)`.
   */
  hitTest(wx: number, wy: number): WhiteboardNode | null {
    const inv = 1 / this.cellSize;
    const cx = Math.floor(wx * inv);
    const cy = Math.floor(wy * inv);
    const bucket = this.buckets.get(cellKey(cx, cy));
    if (!bucket) return null;

    let best: WhiteboardNode | null = null;
    for (let i = 0; i < bucket.length; i++) {
      const node = bucket[i]!;
      if (
        wx >= node.x &&
        wx <= node.x + node.w &&
        wy >= node.y &&
        wy <= node.y + node.h
      ) {
        if (!best || node.z_index >= best.z_index) {
          best = node;
        }
      }
    }
    return best;
  }
}
