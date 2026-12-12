export interface CanvasPoint {
  x: number;
  y: number;
}
export interface CanvasViewport extends CanvasPoint {
  zoom: number;
}
export interface CanvasLayout {
  positions: Record<string, CanvasPoint>;
  viewport: CanvasViewport;
}
export const CANVAS_NODE_WIDTH = 240;
export const CANVAS_NODE_HEIGHT = 148;
export const CANVAS_MIN_ZOOM = 0.05;
export const CANVAS_MAX_ZOOM = 1.8;
const limit = 100000;
const number = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const record = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const clamp = (value: number, low: number, high: number) =>
  Math.max(low, Math.min(high, value));
export const clampCanvasPoint = (value: CanvasPoint): CanvasPoint => ({
  x: number(value.x) ? clamp(value.x, -limit, limit) : 0,
  y: number(value.y) ? clamp(value.y, -limit, limit) : 0,
});
export const canvasStorageKey = (account: number | string, workflow: string) =>
  `superpm:sop-canvas:v1:${encodeURIComponent(String(account))}:${encodeURIComponent(workflow)}`;

export function readCanvasLayout(
  storage: Pick<Storage, "getItem">,
  account: number | string,
  workflow: string,
  ids: string[],
): CanvasLayout | null {
  const raw = storage.getItem(canvasStorageKey(account, workflow));
  if (!raw || raw.length > 1000000) return null;
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!record(value) || value.version !== 1 || !record(value.positions))
    return null;
  const positions: Record<string, CanvasPoint> = Object.create(null);
  for (const id of ids) {
    const point = value.positions[id];
    if (record(point) && number(point.x) && number(point.y))
      positions[id] = clampCanvasPoint({ x: point.x, y: point.y });
  }
  const view = value.viewport;
  const viewport =
    record(view) &&
    number(view.x) &&
    number(view.y) &&
    number(view.zoom) &&
    view.zoom > 0
      ? {
          ...clampCanvasPoint({ x: view.x, y: view.y }),
          zoom: clamp(view.zoom, CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM),
        }
      : { x: 0, y: 0, zoom: 1 };
  return { positions, viewport };
}
export function saveCanvasLayout(
  storage: Pick<Storage, "setItem">,
  account: number | string,
  workflow: string,
  layout: CanvasLayout,
) {
  try {
    storage.setItem(
      canvasStorageKey(account, workflow),
      JSON.stringify({ version: 1, ...layout }),
    );
    return true;
  } catch {
    return false;
  }
}
export function reconcileCanvasPositions(
  ids: string[],
  previous: Record<string, CanvasPoint> = {},
): Record<string, CanvasPoint> {
  const result: Record<string, CanvasPoint> = Object.create(null);
  const retained: Record<string, CanvasPoint> = Object.create(null);
  for (const id of ids) {
    const point = previous[id];
    if (point && number(point.x) && number(point.y))
      retained[id] = clampCanvasPoint(point);
  }
  // Reserve later nodes too: inserting a copy before B must not place it on B.
  const occupied = Object.values(retained);
  const horizontalStep = CANVAS_NODE_WIDTH + 24;
  const verticalStep = CANVAS_NODE_HEIGHT + 24;
  const available = (point: CanvasPoint) =>
    occupied.every(
      (other) =>
        Math.abs(point.x - other.x) >= horizontalStep ||
        Math.abs(point.y - other.y) >= verticalStep,
    );
  function findSlot(preferred: CanvasPoint): CanvasPoint {
    if (available(preferred)) return preferred;
    // Search actual in-bounds slots instead of repeatedly clamping the same
    // boundary point. Each existing card can cover at most four grid slots.
    const maxRing = Math.ceil(Math.sqrt(occupied.length * 16 + 16)) + 2;
    for (let ring = 1; ring <= maxRing; ring++) {
      const candidates: CanvasPoint[] = [];
      for (let offset = -ring; offset <= ring; offset++) {
        for (const [dx, dy] of [
          [offset, -ring],
          [offset, ring],
          [-ring, offset],
          [ring, offset],
        ]) {
          const point = {
            x: preferred.x + dx! * horizontalStep,
            y: preferred.y + dy! * verticalStep,
          };
          if (Math.abs(point.x) <= limit && Math.abs(point.y) <= limit)
            candidates.push(point);
        }
      }
      candidates.sort(
        (a, b) =>
          Math.hypot(a.x - preferred.x, a.y - preferred.y) -
          Math.hypot(b.x - preferred.x, b.y - preferred.y),
      );
      const free = candidates.find(available);
      if (free) return free;
    }
    // The finite coordinate plane can only hold finitely many nonoverlapping
    // cards; stop safely if an exceptionally dense imported layout fills it.
    return preferred;
  }
  ids.forEach((id, index) => {
    const existing = retained[id];
    if (existing) result[id] = existing;
    else {
      const prior = index ? result[ids[index - 1]!] : undefined;
      const preferred = prior
        ? clampCanvasPoint({ x: prior.x + 328, y: prior.y })
        : { x: 240, y: 180 };
      result[id] = findSlot(preferred);
      occupied.push(result[id]);
    }
  });
  return result;
}
export function connectLinearNodes(
  ids: string[],
  source: string,
  target: string,
): string[] {
  if (source === target || !ids.includes(source) || !ids.includes(target))
    return [...ids];
  const result = ids.filter((id) => id !== source);
  result.splice(result.indexOf(target), 0, source);
  return result;
}
export function zoomCanvasAt(
  view: CanvasViewport,
  zoom: number,
  anchor: CanvasPoint,
): CanvasViewport {
  const next = clamp(number(zoom) ? zoom : 1, CANVAS_MIN_ZOOM, CANVAS_MAX_ZOOM);
  return {
    x: anchor.x - ((anchor.x - view.x) / view.zoom) * next,
    y: anchor.y - ((anchor.y - view.y) / view.zoom) * next,
    zoom: next,
  };
}
export function fitCanvas(
  positions: Record<string, CanvasPoint>,
  width: number,
  height: number,
): CanvasViewport {
  const points = Object.values(positions);
  if (!points.length) return { x: 0, y: 0, zoom: 1 };
  const minX = Math.min(...points.map((p) => p.x)) - 200;
  const maxX = Math.max(...points.map((p) => p.x)) + CANVAS_NODE_WIDTH + 200;
  const minY = Math.min(...points.map((p) => p.y));
  const maxY = Math.max(...points.map((p) => p.y)) + CANVAS_NODE_HEIGHT;
  const zoom = Math.max(
    0.05,
    Math.min(1, (width - 64) / (maxX - minX), (height - 144) / (maxY - minY)),
  );
  return {
    x: width / 2 - ((minX + maxX) / 2) * zoom,
    y: height / 2 - ((minY + maxY) / 2) * zoom,
    zoom,
  };
}
