/**
 * A small TopoJSON reader for the ZIP map. The outlines arrive already projected
 * (Albers USA), so all this does is undo the quantization and build canvas paths.
 */

type Ring = number[];
type PolygonArcs = Ring[];

interface TopoGeometry {
  type: "Polygon" | "MultiPolygon" | null;
  arcs?: PolygonArcs | PolygonArcs[];
  properties: Record<string, string>;
}

export interface Topology {
  type: "Topology";
  transform: { scale: [number, number]; translate: [number, number] };
  arcs: [number, number][][];
  objects: Record<string, { type: "GeometryCollection"; geometries: TopoGeometry[] }>;
}

export interface Shape {
  id: string;
  path: Path2D;
  /** Bounds in map units: [minX, minY, maxX, maxY]. */
  box: [number, number, number, number];
}

export interface MapShapes {
  /** Map units are scaled so the map is this wide. */
  width: number;
  height: number;
  zips: Shape[];
  states: Shape[];
  /** The ZIP outlines' index, by ZIP. */
  byZip: Map<string, Shape>;
  /** Finds the ZIP under a point in map units. */
  hit: (x: number, y: number) => Shape | null;
}

export const MAP_WIDTH = 1000;

/** Decodes the arcs into map units, y pointing down, scaled to MAP_WIDTH across. */
function decodeArcs(topology: Topology): { arcs: Float64Array[]; height: number } {
  const [sx, sy] = topology.transform.scale;
  const [tx, ty] = topology.transform.translate;
  const raw = topology.arcs.map((arc) => {
    const out = new Float64Array(arc.length * 2);
    let x = 0;
    let y = 0;
    for (let i = 0; i < arc.length; i++) {
      x += arc[i][0];
      y += arc[i][1];
      out[i * 2] = x * sx + tx;
      out[i * 2 + 1] = y * sy + ty;
    }
    return out;
  });
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const a of raw) {
    for (let i = 0; i < a.length; i += 2) {
      if (a[i] < minX) minX = a[i];
      if (a[i] > maxX) maxX = a[i];
      if (a[i + 1] < minY) minY = a[i + 1];
      if (a[i + 1] > maxY) maxY = a[i + 1];
    }
  }
  const k = MAP_WIDTH / (maxX - minX);
  for (const a of raw) {
    for (let i = 0; i < a.length; i += 2) {
      a[i] = (a[i] - minX) * k;
      // Projected y grows northward; the canvas's grows downward.
      a[i + 1] = (maxY - a[i + 1]) * k;
    }
  }
  return { arcs: raw, height: (maxY - minY) * k };
}

function buildShape(id: string, geometry: TopoGeometry, arcs: Float64Array[]): Shape | null {
  if (!geometry.type || !geometry.arcs) return null;
  const polygons = (geometry.type === "Polygon" ? [geometry.arcs] : geometry.arcs) as PolygonArcs[];
  const path = new Path2D();
  const box: Shape["box"] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const polygon of polygons) {
    for (const ring of polygon) {
      let first = true;
      for (const index of ring) {
        const arc = arcs[index < 0 ? ~index : index];
        const n = arc.length / 2;
        // Each arc after the first starts where the last one ended, so its first point is skipped.
        for (let j = first ? 0 : 1; j < n; j++) {
          const p = index < 0 ? n - 1 - j : j;
          const x = arc[p * 2];
          const y = arc[p * 2 + 1];
          if (first && j === 0) path.moveTo(x, y);
          else path.lineTo(x, y);
          if (x < box[0]) box[0] = x;
          if (y < box[1]) box[1] = y;
          if (x > box[2]) box[2] = x;
          if (y > box[3]) box[3] = y;
        }
        first = false;
      }
      path.closePath();
    }
  }
  return { id, path, box };
}

const GRID = 64;

export function readShapes(topology: Topology): MapShapes {
  const { arcs, height } = decodeArcs(topology);
  const zips: Shape[] = [];
  for (const g of topology.objects.zips.geometries) {
    const shape = buildShape(g.properties.z, g, arcs);
    if (shape) zips.push(shape);
  }
  const states: Shape[] = [];
  for (const g of topology.objects.states.geometries) {
    const shape = buildShape(g.properties.s, g, arcs);
    if (shape) states.push(shape);
  }

  // A coarse grid of the ZIPs whose bounds touch each cell, so a hover tests a few dozen outlines, not all of them.
  const cellW = MAP_WIDTH / GRID;
  const cellH = height / GRID;
  const cells: Shape[][] = Array.from({ length: GRID * GRID }, () => []);
  const clamp = (v: number) => Math.max(0, Math.min(GRID - 1, v));
  for (const s of zips) {
    const x0 = clamp(Math.floor(s.box[0] / cellW));
    const x1 = clamp(Math.floor(s.box[2] / cellW));
    const y0 = clamp(Math.floor(s.box[1] / cellH));
    const y1 = clamp(Math.floor(s.box[3] / cellH));
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) cells[y * GRID + x].push(s);
  }
  const probe = (typeof document !== "undefined" ? document.createElement("canvas") : null)?.getContext("2d");

  return {
    width: MAP_WIDTH,
    height,
    zips,
    states,
    byZip: new Map(zips.map((s) => [s.id, s])),
    hit(x, y) {
      if (!probe || x < 0 || y < 0 || x > MAP_WIDTH || y > height) return null;
      const cell = cells[clamp(Math.floor(y / cellH)) * GRID + clamp(Math.floor(x / cellW))];
      for (const s of cell) {
        if (x < s.box[0] || x > s.box[2] || y < s.box[1] || y > s.box[3]) continue;
        if (probe.isPointInPath(s.path, x, y, "evenodd")) return s;
      }
      return null;
    },
  };
}
