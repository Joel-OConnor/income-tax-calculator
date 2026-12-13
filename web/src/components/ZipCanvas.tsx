"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import type { MapShapes } from "@/lib/topo";

interface Props {
  shapes: MapShapes;
  /** Fill for each ZIP. ZIPs left out are drawn in the no-data color. */
  colors: Map<string, string>;
  noData: string;
  /** Stripes drawn over the no-data fill, so empty land can't pass for a light step. */
  noDataStripe?: string;
  selected: string | null;
  /**
   * An area to zoom to, in map units, with how much room to leave around it
   * (1 fills the view). A new object moves the map; the same one does not.
   */
  focus: { box: [number, number, number, number]; padding: number } | null;
  label: string;
  onHover: (zip: string | null, at: { x: number; y: number } | null) => void;
  onSelect: (zip: string) => void;
}

interface View {
  /** Zoom, 1 shows the whole country. */
  k: number;
  /** Offset of the map's top left corner, in CSS pixels. */
  x: number;
  y: number;
}

const MAX_ZOOM = 80;
const FULL: View = { k: 1, x: 0, y: 0 };

/** CSS custom properties resolved to colors the canvas can use. */
function cssColor(el: Element, value: string): string {
  const m = /^var\((--[\w-]+)\)$/.exec(value);
  return m ? getComputedStyle(el).getPropertyValue(m[1]).trim() || value : value;
}

export function ZipCanvas({ shapes, colors, noData, noDataStripe, selected, focus, label, onHover, onSelect }: Props) {
  const wrap = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [view, setViewState] = useState<View>(FULL);
  const viewRef = useRef(view);
  viewRef.current = view;
  // Pointer moves can arrive faster than renders, so the ref is updated right away
  // and the next move builds on it rather than on the last rendered view.
  const setView = useCallback((v: View) => {
    viewRef.current = v;
    setViewState(v);
  }, []);
  const height = width * (shapes.height / shapes.width);
  const base = width / shapes.width;

  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const observer = new ResizeObserver(([entry]) => setWidth(Math.floor(entry.contentRect.width)));
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Draw. Colors are grouped so each fill color is set once, and ZIPs off screen are skipped.
  useEffect(() => {
    const el = canvas.current;
    if (!el || width === 0) return;
    const dpr = window.devicePixelRatio || 1;
    // Setting a canvas's size clears it, so only do it when the size changed.
    if (el.width !== Math.round(width * dpr)) el.width = Math.round(width * dpr);
    if (el.height !== Math.round(height * dpr)) el.height = Math.round(height * dpr);
    const ctx = el.getContext("2d");
    if (!ctx) return;
    const frame = requestAnimationFrame(() => {
      const scale = base * view.k;
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, el.width, el.height);
      ctx.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * view.x, dpr * view.y);
      const left = -view.x / scale;
      const top = -view.y / scale;
      const right = left + width / scale;
      const bottom = top + height / scale;

      const resolved = new Map<string, string>();
      const resolve = (c: string) => {
        let r = resolved.get(c);
        if (!r) resolved.set(c, (r = cssColor(el, c)));
        return r;
      };

      ctx.fillStyle = resolve(noData);
      for (const s of shapes.states) ctx.fill(s.path, "evenodd");
      // Diagonal stripes over land with no ZIP, a fixed size on screen whatever the zoom.
      if (noDataStripe) {
        const size = Math.round(6 * dpr);
        const tile = document.createElement("canvas");
        tile.width = tile.height = size;
        const t = tile.getContext("2d");
        if (t) {
          t.strokeStyle = resolve(noDataStripe);
          t.lineWidth = 1.2 * dpr;
          t.beginPath();
          t.moveTo(0, size);
          t.lineTo(size, 0);
          t.moveTo(-size / 2, size / 2);
          t.lineTo(size / 2, -size / 2);
          t.moveTo(size / 2, size * 1.5);
          t.lineTo(size * 1.5, size / 2);
          t.stroke();
          const pattern = ctx.createPattern(tile, "repeat");
          if (pattern) {
            pattern.setTransform(new DOMMatrix().scale(1 / (dpr * scale)));
            ctx.fillStyle = pattern;
            for (const s of shapes.states) ctx.fill(s.path, "evenodd");
          }
        }
      }

      const groups = new Map<string, Path2D[]>();
      for (const s of shapes.zips) {
        if (s.box[2] < left || s.box[0] > right || s.box[3] < top || s.box[1] > bottom) continue;
        const color = colors.get(s.id);
        if (!color) continue;
        let list = groups.get(color);
        if (!list) groups.set(color, (list = []));
        list.push(s.path);
      }
      for (const [color, paths] of groups) {
        ctx.fillStyle = resolve(color);
        for (const p of paths) ctx.fill(p, "evenodd");
      }
      // Hairline ZIP edges once zoomed in far enough to see them.
      if (view.k >= 6) {
        ctx.strokeStyle = resolve("var(--surface)");
        ctx.lineWidth = 0.5 / scale;
        for (const [, paths] of groups) for (const p of paths) ctx.stroke(p);
      }
      ctx.strokeStyle = resolve("var(--map-border)");
      ctx.lineWidth = 1 / scale;
      for (const s of shapes.states) ctx.stroke(s.path);

      const picked = selected ? shapes.byZip.get(selected) : undefined;
      if (picked) {
        ctx.strokeStyle = resolve("var(--surface)");
        ctx.lineWidth = 4 / scale;
        ctx.stroke(picked.path);
        ctx.strokeStyle = resolve("var(--ink)");
        ctx.lineWidth = 2 / scale;
        ctx.stroke(picked.path);
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [shapes, colors, noData, noDataStripe, selected, view, width, height, base]);

  const clampView = useCallback(
    (v: View): View => {
      const k = Math.min(MAX_ZOOM, Math.max(1, v.k));
      const w = width * k;
      const h = height * k;
      return { k, x: Math.min(0, Math.max(width - w, v.x)), y: Math.min(0, Math.max(height - h, v.y)) };
    },
    [width, height],
  );

  const zoomAt = useCallback(
    (factor: number, cx: number, cy: number) => {
      const v = viewRef.current;
      const k = Math.min(MAX_ZOOM, Math.max(1, v.k * factor));
      const f = k / v.k;
      setView(clampView({ k, x: cx - (cx - v.x) * f, y: cy - (cy - v.y) * f }));
    },
    [clampView, setView],
  );

  // The view is kept in CSS pixels, so when the canvas changes width the same part of
  // the map stays in view by scaling the offset with it.
  const lastWidth = useRef(0);
  useLayoutEffect(() => {
    const before = lastWidth.current;
    lastWidth.current = width;
    if (before === 0 || width === 0 || before === width) return;
    const v = viewRef.current;
    const f = width / before;
    setView(clampView({ k: v.k, x: v.x * f, y: v.y * f }));
  }, [width, clampView, setView]);

  // Zoom to an area when asked. A focus that arrives before the canvas has a width
  // waits for one; after that, only a new focus object moves the map.
  const appliedFocus = useRef<Props["focus"]>(null);
  useEffect(() => {
    if (!focus || width === 0 || focus === appliedFocus.current) return;
    appliedFocus.current = focus;
    const [x0, y0, x1, y1] = focus.box;
    const bw = Math.max(1e-6, (x1 - x0) * base);
    const bh = Math.max(1e-6, (y1 - y0) * base);
    const k = Math.min(MAX_ZOOM, Math.max(1, Math.min(width / (bw * focus.padding), height / (bh * focus.padding))));
    const cx = ((x0 + x1) / 2) * base;
    const cy = ((y0 + y1) / 2) * base;
    setView(clampView({ k, x: width / 2 - cx * k, y: height / 2 - cy * k }));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus, width]);

  // A trackpad pinch (which arrives as a wheel event with ctrlKey) or Ctrl/Cmd + scroll zooms. A plain
  // scroll is left to the page, so scrolling past the map never gets stuck on it.
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      zoomAt(Math.exp(-e.deltaY * 0.002), e.clientX - r.left, e.clientY - r.top);
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [zoomAt]);

  // Every pointer that is down, by id, at its last position.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  // The pointer moving the map. `multi` is set once a second pointer joins in, so
  // lifting fingers after a pinch never counts as a tap on a ZIP.
  const drag = useRef<{ id: number; x: number; y: number; moved: boolean; multi: boolean } | null>(null);
  // Distance between two fingers and their midpoint, while pinching.
  const pinch = useRef<{ dist: number; x: number; y: number } | null>(null);
  const pending = useRef<number | null>(null);

  const pinchState = () => {
    const [a, b] = [...pointers.current.values()];
    return { dist: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };

  // A pointer lifted or cancelled. Only a tap that no other pointer joined selects.
  const release = (e: ReactPointerEvent<HTMLCanvasElement>, tap: boolean) => {
    if (!pointers.current.delete(e.pointerId)) return;
    const d = drag.current;
    if (pointers.current.size === 1 && d) {
      // One finger stays down after a pinch: it carries on moving the map.
      const [[id, p]] = [...pointers.current.entries()];
      drag.current = { id, x: p.x, y: p.y, moved: true, multi: true };
      pinch.current = null;
      return;
    }
    if (pointers.current.size > 0) {
      if (pointers.current.size >= 2) pinch.current = pinchState();
      return;
    }
    drag.current = null;
    pinch.current = null;
    if (tap && d && d.id === e.pointerId && !d.moved && !d.multi) {
      const { mx, my } = toMap(e.clientX, e.clientY);
      const s = shapes.hit(mx, my);
      if (s) onSelect(s.id);
    }
  };

  const toMap = (clientX: number, clientY: number) => {
    const r = canvas.current!.getBoundingClientRect();
    const v = viewRef.current;
    const scale = base * v.k;
    return { mx: (clientX - r.left - v.x) / scale, my: (clientY - r.top - v.y) / scale, px: clientX - r.left, py: clientY - r.top };
  };

  return (
    <div className="zipcanvas" ref={wrap}>
      <canvas
        ref={canvas}
        style={{ width, height }}
        role="img"
        aria-label={label}
        onPointerDown={(e) => {
          // Only the main mouse button moves or picks; right clicks keep their menu.
          if (e.pointerType === "mouse" && e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (pointers.current.size === 1) {
            drag.current = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false, multi: false };
            return;
          }
          if (drag.current) drag.current.multi = true;
          if (pointers.current.size === 2) {
            pinch.current = pinchState();
            onHover(null, null);
          }
        }}
        onPointerMove={(e) => {
          if (pointers.current.has(e.pointerId)) pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          // Two fingers: follow their midpoint and zoom by how far apart they move.
          const p = pinch.current;
          if (p && pointers.current.size >= 2) {
            const next = pinchState();
            const r = e.currentTarget.getBoundingClientRect();
            const v = viewRef.current;
            const k = Math.min(MAX_ZOOM, Math.max(1, (v.k * next.dist) / p.dist));
            const f = k / v.k;
            const cx = next.x - r.left;
            const cy = next.y - r.top;
            const x = v.x + (next.x - p.x);
            const y = v.y + (next.y - p.y);
            setView(clampView({ k, x: cx - (cx - x) * f, y: cy - (cy - y) * f }));
            pinch.current = next;
            return;
          }
          const d = drag.current;
          if (d && d.id === e.pointerId) {
            const dx = e.clientX - d.x;
            const dy = e.clientY - d.y;
            if (d.moved || Math.abs(dx) + Math.abs(dy) > 3) {
              d.moved = true;
              d.x = e.clientX;
              d.y = e.clientY;
              const v = viewRef.current;
              setView(clampView({ ...v, x: v.x + dx, y: v.y + dy }));
              onHover(null, null);
              return;
            }
          }
          if (pending.current !== null) cancelAnimationFrame(pending.current);
          const { clientX, clientY } = e;
          pending.current = requestAnimationFrame(() => {
            pending.current = null;
            const { mx, my, px, py } = toMap(clientX, clientY);
            const s = shapes.hit(mx, my);
            onHover(s?.id ?? null, s ? { x: px, y: py } : null);
          });
        }}
        onPointerUp={(e) => release(e, true)}
        onPointerCancel={(e) => release(e, false)}
        onPointerLeave={() => onHover(null, null)}
        onDoubleClick={(e) => {
          const { px, py } = toMap(e.clientX, e.clientY);
          zoomAt(2, px, py);
        }}
      />
      <div className="zoombar">
        <button type="button" aria-label="Zoom in" onClick={() => zoomAt(2, width / 2, height / 2)}>
          +
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => zoomAt(0.5, width / 2, height / 2)}>
          −
        </button>
        <button type="button" aria-label="Show the whole country" onClick={() => setView(FULL)} disabled={view.k === 1}>
          ⤢
        </button>
      </div>
    </div>
  );
}
