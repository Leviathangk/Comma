import { describe, expect, it } from "vitest";
import { MIN_VIDEO_TRIM_MS } from "../schema";
import {
  clampTimecodePillX,
  computeRulerTicks,
  formatPlayheadTime,
  isUnderTimecodePill,
  resolveTrimDrag,
  rulerMarkSpan,
} from "../videoTimeline";

const BAD_NUMBERS = [0, -1, -5000, Number.NaN, Number.POSITIVE_INFINITY];

function allFinite(values: readonly number[]): boolean {
  return values.every((v) => Number.isFinite(v));
}

describe("video editor timeline geometry", () => {
  it("spaces ruler labels at least 64px apart inside the track at any duration and width", () => {
    for (const durationMs of [
      150, 800, 4_000, 12_400, 41_000, 95_000, 600_000, 3_600_000,
    ]) {
      for (const trackW of [1, 40, 300, 340, 520, 752]) {
        const { majors, minors } = computeRulerTicks(durationMs, trackW);
        expect(majors[0]).toMatchObject({ ms: 0, x: 0, label: "00:00" });
        for (let i = 1; i < majors.length; i += 1) {
          expect(majors[i]!.x - majors[i - 1]!.x).toBeGreaterThanOrEqual(64);
          expect(majors[i]!.x + 18).toBeLessThanOrEqual(trackW);
        }
        for (const x of minors) {
          expect(x).toBeLessThan(trackW);
          // Clear of every label: the first is start-aligned (0..36px), the rest centered (±18px)
          expect(x).toBeGreaterThanOrEqual(40);
          for (const t of majors.slice(1))
            expect(Math.abs(x - t.x)).toBeGreaterThanOrEqual(22);
        }
      }
    }
    expect(computeRulerTicks(41_000, 752).majors.map((t) => t.label)).toEqual([
      "00:00",
      "00:05",
      "00:10",
      "00:15",
      "00:20",
      "00:25",
      "00:30",
      "00:35",
      "00:40",
    ]);
    // A 2px minimum gap picks the finest step
    expect(computeRulerTicks(10_000, 752, 2).stepMs).toBe(1000);
  });

  it("gives no ticks for an empty, negative or non-finite duration or width", () => {
    for (const bad of BAD_NUMBERS) {
      expect(computeRulerTicks(bad, 752)).toEqual({
        stepMs: 0,
        majors: [],
        minors: [],
      });
      expect(computeRulerTicks(41_000, bad)).toEqual({
        stepMs: 0,
        majors: [],
        minors: [],
      });
    }
  });

  it("keeps the timecode pill inside the track", () => {
    expect(clampTimecodePillX(0, 700, 52)).toBe(0);
    expect(clampTimecodePillX(0.5, 700, 52)).toBe(324);
    expect(clampTimecodePillX(1, 700, 52)).toBe(648);
    expect(clampTimecodePillX(-3, 700, 52)).toBe(0);
    expect(clampTimecodePillX(9, 700, 52)).toBe(648);
    // A pill wider than the track sits at its start
    expect(clampTimecodePillX(0.7, 40, 52)).toBe(0);
    for (const bad of BAD_NUMBERS) {
      for (const x of [
        clampTimecodePillX(bad, 700, 52),
        clampTimecodePillX(0.5, bad, 52),
        clampTimecodePillX(0.5, 700, bad),
      ]) {
        expect(Number.isFinite(x)).toBe(true);
        expect(x).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(700);
      }
    }
  });

  it("resolves trim drags inside 0 <= start <= end - minSpan <= duration", () => {
    const d = 12_400;
    const m = MIN_VIDEO_TRIM_MS;
    // Start handle follows the pointer; the playhead follows the edge
    expect(resolveTrimDrag("start", 0.25, 0, d, d, m)).toEqual({
      startMs: 3100,
      endMs: d,
      playheadMs: 3100,
    });
    // ...but never closer than minSpan to the end, nor below 0
    expect(resolveTrimDrag("start", 0.99, 0, 5000, d, m).startMs).toBe(5000 - m);
    expect(resolveTrimDrag("start", -1, 2000, 5000, d, m).startMs).toBe(0);
    // End handle: never past the duration, never closer than minSpan to the start
    expect(resolveTrimDrag("end", 2, 1000, 5000, d, m).endMs).toBe(d);
    expect(resolveTrimDrag("end", 0, 1000, 5000, d, m)).toEqual({
      startMs: 1000,
      endMs: 1000 + m,
      playheadMs: 1000 + m,
    });
    // Scrub keeps the range and clamps the playhead into it
    expect(resolveTrimDrag("scrub", 0.5, 1000, 5000, d, m)).toEqual({
      startMs: 1000,
      endMs: 5000,
      playheadMs: 5000,
    });
    expect(resolveTrimDrag("scrub", 0.2, 1000, 5000, d, m).playheadMs).toBe(2480);
  });

  it("stays finite and in range for empty, short and broken clips", () => {
    // Shorter than one minimum span: the whole clip is the range
    expect(resolveTrimDrag("start", 0.5, 0, 150, 150, MIN_VIDEO_TRIM_MS)).toEqual({
      startMs: 0,
      endMs: 150,
      playheadMs: 0,
    });
    expect(resolveTrimDrag("end", 0.1, 0, 150, 150, MIN_VIDEO_TRIM_MS)).toEqual({
      startMs: 0,
      endMs: 150,
      playheadMs: 150,
    });
    for (const part of ["start", "end", "scrub"] as const) {
      for (const bad of BAD_NUMBERS) {
        const results = [
          resolveTrimDrag(part, bad, 0, 5000, 10_000, MIN_VIDEO_TRIM_MS),
          resolveTrimDrag(part, 0.5, bad, bad, 10_000, MIN_VIDEO_TRIM_MS),
          resolveTrimDrag(part, 0.5, 0, 5000, bad, MIN_VIDEO_TRIM_MS),
          resolveTrimDrag(part, 0.5, 0, 5000, 10_000, bad),
        ];
        for (const r of results) {
          expect(allFinite([r.startMs, r.endMs, r.playheadMs])).toBe(true);
          expect(r.startMs).toBeGreaterThanOrEqual(0);
          expect(r.startMs).toBeLessThanOrEqual(r.endMs);
          expect(r.playheadMs).toBeGreaterThanOrEqual(r.startMs);
          expect(r.playheadMs).toBeLessThanOrEqual(r.endMs);
        }
      }
    }
    // A zero-length clip collapses to 0
    expect(resolveTrimDrag("end", 0.5, 0, 0, 0, MIN_VIDEO_TRIM_MS)).toEqual({
      startMs: 0,
      endMs: 0,
      playheadMs: 0,
    });
  });

  it("finds the ruler marks the timecode pill would cover, with 6px clearance", () => {
    expect(rulerMarkSpan(0, "start")).toEqual({ left: 0, right: 36 });
    expect(rulerMarkSpan(366, "center")).toEqual({ left: 348, right: 384 });
    expect(rulerMarkSpan(40, "dot")).toEqual({ left: 39, right: 41 });
    expect(rulerMarkSpan(Number.NaN, "dot")).toEqual({ left: -1, right: 1 });
    // Pill over 310..362: the 00:10 label at 366 (348..384) is covered
    expect(isUnderTimecodePill(rulerMarkSpan(366, "center"), 310, 52)).toBe(true);
    // Within the clearance on either side: still covered
    expect(isUnderTimecodePill({ left: 365, right: 380 }, 310, 52)).toBe(true);
    expect(isUnderTimecodePill({ left: 280, right: 305 }, 310, 52)).toBe(true);
    // Clear of it
    expect(isUnderTimecodePill({ left: 369, right: 400 }, 310, 52)).toBe(false);
    expect(isUnderTimecodePill({ left: 260, right: 303 }, 310, 52)).toBe(false);
    expect(isUnderTimecodePill(rulerMarkSpan(0, "start"), 310, Number.NaN)).toBe(false);
  });

  it("formats the playhead pill as MM:SS.d", () => {
    expect(formatPlayheadTime(0)).toBe("00:00.0");
    expect(formatPlayheadTime(3_170)).toBe("00:03.1");
    expect(formatPlayheadTime(61_000)).toBe("01:01.0");
    expect(formatPlayheadTime(-20)).toBe("00:00.0");
    expect(formatPlayheadTime(Number.NaN)).toBe("00:00.0");
  });
});
