import { describe, expect, it } from "vitest";
import {
  canvasStorageKey,
  readCanvasLayout,
  saveCanvasLayout,
  reconcileCanvasPositions,
  connectLinearNodes,
  zoomCanvasAt,
  fitCanvas,
  clampCanvasPoint,
} from "../src/features/sop/canvas-model";

const storage = () => {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      values.set(key, value);
    },
  };
};

describe("SOP canvas layout boundaries", () => {
  it("isolates layout by account and workflow and roundtrips only existing IDs", () => {
    const target = storage();
    const layout = {
      positions: { a: { x: -50, y: 80 }, deleted: { x: 1, y: 1 } },
      viewport: { x: 30, y: 40, zoom: 1.2 },
    };
    expect(saveCanvasLayout(target, 8, "flow:a", layout)).toBe(true);
    expect(
      readCanvasLayout(target, 8, "flow:a", ["a", "b"])?.positions,
    ).toEqual({ a: { x: -50, y: 80 } });
    expect(readCanvasLayout(target, 9, "flow:a", ["a"])).toBeNull();
    expect(readCanvasLayout(target, 8, "flow:b", ["a"])).toBeNull();
    expect(canvasStorageKey(8, "a:b")).not.toBe(canvasStorageKey("8:a", "b"));
  });

  it("rejects malformed geometry and handles denied storage without throwing", () => {
    const target = storage();
    const key = canvasStorageKey(1, "flow");
    target.values.set(key, "bad json");
    expect(readCanvasLayout(target, 1, "flow", ["a"])).toBeNull();
    target.values.set(
      key,
      JSON.stringify({
        version: 1,
        positions: { a: { x: "12", y: 3 }, b: { x: 50, y: 80 } },
        viewport: { x: 0, y: 0, zoom: 0 },
      }),
    );
    expect(readCanvasLayout(target, 1, "flow", ["a", "b"])).toEqual({
      positions: { b: { x: 50, y: 80 } },
      viewport: { x: 0, y: 0, zoom: 1 },
    });
    const denied = {
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(
      saveCanvasLayout(denied, 1, "flow", {
        positions: {},
        viewport: { x: 0, y: 0, zoom: 1 },
      }),
    ).toBe(false);
  });

  it("retains dragged positions, removes deleted IDs, and places additions after the final node", () => {
    const positions = reconcileCanvasPositions(["a", "b", "c"], {
      a: { x: -100, y: 20 },
      gone: { x: 0, y: 0 },
    });
    expect(Object.keys(positions)).toEqual(["a", "b", "c"]);
    expect(positions.a).toEqual({ x: -100, y: 20 });
    expect(positions.b.x).toBeGreaterThan(positions.a.x);
    expect(positions.c.x).toBeGreaterThan(positions.b.x);
    expect(clampCanvasPoint({ x: Infinity, y: -1e8 })).toEqual({
      x: 0,
      y: -100000,
    });
  });

  it("rewires a linear sequence without duplicates, loss, branches or cycles", () => {
    const ids = ["a", "b", "c", "d"];
    expect(connectLinearNodes(ids, "a", "d")).toEqual(["b", "c", "a", "d"]);
    expect(connectLinearNodes(ids, "d", "b")).toEqual(["a", "d", "b", "c"]);
    expect(connectLinearNodes(ids, "b", "b")).toEqual(ids);
    expect(connectLinearNodes(ids, "missing", "b")).toEqual(ids);
    expect(connectLinearNodes(ids, "a", "b")).toEqual(ids);
    expect(ids).toEqual(["a", "b", "c", "d"]);
  });

  it("places duplicated and inserted nodes without covering existing or newly placed cards", () => {
    const original = {
      a: { x: 240, y: 180 },
      b: { x: 568, y: 180 },
      c: { x: 896, y: 180 },
    };
    const result = reconcileCanvasPositions(
      ["a", "copy", "another", "b", "c"],
      original,
    );
    expect(result.a).toEqual(original.a);
    expect(result.b).toEqual(original.b);
    expect(result.c).toEqual(original.c);
    const points = Object.values(result);
    points.forEach((point, index) =>
      points.slice(index + 1).forEach((other) => {
        expect(
          Math.abs(point.x - other.x) >= 264 ||
            Math.abs(point.y - other.y) >= 172,
        ).toBe(true);
      }),
    );
  });

  it("finds finite free positions near the coordinate boundary without repeated clamping", () => {
    const original = {
      a: { x: 100000, y: 100000 },
      b: { x: 99736, y: 100000 },
    };
    const result = reconcileCanvasPositions(
      ["a", "new", "other", "b"],
      original,
    );
    expect(result.a).toEqual(original.a);
    expect(result.b).toEqual(original.b);
    const points = Object.values(result);
    points.forEach((point, index) => {
      expect(Number.isFinite(point.x) && Number.isFinite(point.y)).toBe(true);
      expect(Math.abs(point.x)).toBeLessThanOrEqual(100000);
      expect(Math.abs(point.y)).toBeLessThanOrEqual(100000);
      points.slice(index + 1).forEach((other) => {
        expect(
          Math.abs(point.x - other.x) >= 264 ||
            Math.abs(point.y - other.y) >= 172,
        ).toBe(true);
      });
    });
  });

  it("keeps the world point under the cursor fixed while zooming", () => {
    const before = { x: 90, y: -40, zoom: 0.8 };
    const anchor = { x: 350, y: 220 };
    const after = zoomCanvasAt(before, 1.4, anchor);
    expect((anchor.x - before.x) / before.zoom).toBeCloseTo(
      (anchor.x - after.x) / after.zoom,
    );
    expect((anchor.y - before.y) / before.zoom).toBeCloseTo(
      (anchor.y - after.y) / after.zoom,
    );
    expect(zoomCanvasAt(before, 0, anchor).zoom).toBeGreaterThan(0);
  });

  it("fits all nodes and terminal cards into the available viewport", () => {
    const positions = { a: { x: -100, y: -80 }, b: { x: 600, y: 380 } };
    const viewport = fitCanvas(positions, 960, 640);
    expect(viewport.zoom).toBeGreaterThan(0);
    expect(-300 * viewport.zoom + viewport.x).toBeGreaterThanOrEqual(20);
    expect((600 + 440) * viewport.zoom + viewport.x).toBeLessThanOrEqual(940);
    expect(-80 * viewport.zoom + viewport.y).toBeGreaterThanOrEqual(20);
    expect((380 + 148) * viewport.zoom + viewport.y).toBeLessThanOrEqual(620);
  });
});
