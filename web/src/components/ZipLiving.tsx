"use client";

import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { livingByZip, RENTING } from "@engine";
import type { BudgetSettings, Bundle, CostOfLiving, Profile, ZipLivingTable, ZipPrices } from "@engine";
import { compactUsd, usd } from "@/lib/format";
import { cssVar, rampThrough } from "@/lib/ramp";
import { readShapes } from "@/lib/topo";
import type { MapShapes, Topology } from "@/lib/topo";
import { ZipCanvas } from "./ZipCanvas";

interface Props {
  profile: Profile;
  settings: BudgetSettings;
  bundle: Bundle;
  col: CostOfLiving;
  /** Versions of the stored ZIP table and outlines, so the browser can cache them. */
  zipsSha: string;
  shapesSha: string | null;
  /** The ZIP code the budget above uses, if any. */
  homeZip: string | null;
  levelLabel: string;
  onUseZip: (zip: string, state: string) => void;
}

/** The ZIP table as the server sends it: one array per column. */
interface MapZips {
  sha: string;
  zips: string[];
  state: string[];
  name: string[];
  priceArea: string[];
  rents: number[];
  general: number[];
  grocery: number[];
  localTaxes: string[][];
  population: number[];
  /** Effective property tax rate, percent of home value. */
  propertyTaxRate: number[];
  /** Median value of owner-occupied homes, 2025 dollars. */
  homeValue: number[];
  /** 1 where the median is only known to be $2,000,000 or more. */
  homeValueCapped: number[];
  /** Share of people in urban areas and the size class of the area, or null where unknown. Missing from older servers. */
  urban?: ({ share: number; size: number } | null)[];
}

type Measure = "leftOver" | "effective" | "expenses" | "stateLocalTax" | "propertyTax";

const MEASURES: { key: Measure; label: string }[] = [
  { key: "leftOver", label: "Left over" },
  { key: "effective", label: "Effective cost" },
  { key: "expenses", label: "Living costs" },
  { key: "stateLocalTax", label: "State and local tax with SDI and paid leave" },
  { key: "propertyTax", label: "Property tax rate" },
];

const percent = (n: number) => `${n.toFixed(2)}%`;

/** Steps per arm of the color ramp. */
const STEPS = 6;
/** The narrowest view when zooming to a ZIP, in map units (the country is 1,000 across). */
const ZIP_VIEW = 14;
/** ZIPs with fewer people than this are left out of the best and worst lists. */
const MIN_POPULATION = 5_000;

interface Scale {
  color: (v: number) => string;
  legend: { label: string; color: string }[];
}

/** A value and how many people it stands for. */
type Weighted = { v: number; w: number };

/**
 * Bounds splitting `values` into `steps` groups holding about the same number of
 * people, rounded to readable figures. Weighting by people keeps the steps where
 * people live: counted by ZIP, rural ZIPs would take most of the steps.
 */
function niceDollars(n: number): number {
  const step = Math.abs(n) >= 10_000 ? 1_000 : Math.abs(n) >= 1_000 ? 100 : 10;
  return Math.round(n / step) * step;
}

/** Rates in percent, to the nearest 0.05. */
const niceRate = (n: number) => Math.round(n * 20) / 20;

function quantileBounds(values: Weighted[], steps: number, nice = niceDollars): number[] {
  const sorted = [...values].sort((a, b) => a.v - b.v);
  const total = sorted.reduce((s, x) => s + x.w, 0) || 1;
  const bounds: number[] = [];
  let seen = 0;
  let next = 1;
  for (const x of sorted) {
    seen += x.w;
    while (next < steps && seen >= (next / steps) * total) {
      const b = nice(x.v);
      if (bounds.length === 0 || b > bounds[bounds.length - 1]) bounds.push(b);
      next++;
    }
  }
  return bounds;
}

function stepOf(bounds: number[], v: number): number {
  let i = 0;
  while (i < bounds.length && v >= bounds[i]) i++;
  return i;
}

/** Share of people at exactly zero above which zero gets a step of its own. */
const ZERO_SHARE = 0.05;

/**
 * Steps over magnitudes, least to most, split at quantiles. `under` labels the
 * first step and `over` the rest, given the step's lower bound. The first step is
 * left out when nothing falls below the lowest bound. With `zeroLabel`, values of
 * exactly zero get a step of their own when enough people have them and nothing is
 * negative, so (for taxes) places with none stand apart from places with a little.
 */
function sequential(
  values: Weighted[],
  ramp: (n: number) => string[],
  under: (n: number) => string,
  over: (n: number) => string,
  zeroLabel?: string,
  nice = niceDollars,
): Scale {
  const total = values.reduce((s, x) => s + x.w, 0) || 1;
  const zeroW = values.reduce((s, x) => s + (x.v === 0 ? x.w : 0), 0);
  const splitZero = zeroLabel !== undefined && zeroW / total >= ZERO_SHARE && values.every((x) => x.v >= 0);
  const rest = splitZero ? values.filter((x) => x.v !== 0) : values;
  const bounds = quantileBounds(rest, splitZero ? STEPS - 1 : STEPS, nice);
  if (bounds.length === 0) {
    const colors = ramp(splitZero && rest.length > 0 ? 2 : 1);
    const legend = [];
    if (splitZero) legend.push({ color: colors[0], label: zeroLabel });
    if (rest.length > 0) legend.push({ color: colors[colors.length - 1], label: over(rest[0].v) });
    return { color: (v) => (splitZero && v === 0 ? colors[0] : colors[colors.length - 1]), legend };
  }
  const min = rest.reduce((m, x) => Math.min(m, x.v), Infinity);
  const hasUnder = min < bounds[0];
  const colors = ramp((splitZero ? 1 : 0) + (hasUnder ? 1 : 0) + bounds.length);
  const legend: Scale["legend"] = [];
  if (splitZero) legend.push({ color: colors[0], label: zeroLabel });
  // Where the quantile steps start in `colors`, counting a dropped first step.
  const offset = (splitZero ? 1 : 0) - (hasUnder ? 0 : 1);
  if (hasUnder) legend.push({ color: colors[offset], label: under(bounds[0]) });
  bounds.forEach((b, i) => legend.push({ color: colors[offset + i + 1], label: over(b) }));
  return {
    color: (v) =>
      splitZero && v === 0
        ? colors[0]
        : colors[Math.min(colors.length - 1, Math.max(0, offset + stepOf(bounds, v)))],
    legend,
  };
}

/** Blue for money left, red for a shortfall, each side stepped by its own quantiles. */
function diverging(values: Weighted[], blue: (n: number) => string[], red: (n: number) => string[]): Scale {
  const left = values.filter((x) => x.v >= 0);
  const short = values.filter((x) => x.v < 0).map((x) => ({ v: -x.v, w: x.w }));
  const up = left.length
    ? sequential(left, blue, (n) => `Under +${compactUsd(n)}`, (n) => `+${compactUsd(n)}+`)
    : null;
  const down = short.length
    ? sequential(short, red, (n) => `Short under ${compactUsd(n)}`, (n) => `Short ${compactUsd(n)}+`)
    : null;
  return {
    color: (v) => (v < 0 ? (down ?? up)!.color(-v) : (up ?? down)!.color(v)),
    // Read left to right from the biggest shortfall to the most left over.
    legend: [...(down ? [...down.legend].reverse() : []), ...(up ? up.legend : [])],
  };
}

/** The population-weighted median of `values`. */
function weightedMedian(values: Float64Array, weights: number[]): number {
  const order = Array.from(values.keys())
    .filter((i) => Number.isFinite(values[i]))
    .sort((a, b) => values[a] - values[b]);
  const total = order.reduce((s, i) => s + weights[i], 0);
  let seen = 0;
  for (const i of order) {
    seen += weights[i];
    if (seen >= total / 2) return values[i];
  }
  return values[order[order.length - 1]] ?? 0;
}

export function ZipLiving({
  profile,
  settings,
  bundle,
  col,
  zipsSha,
  shapesSha,
  homeZip,
  levelLabel,
  onUseZip,
}: Props) {
  const section = useRef<HTMLElement>(null);
  const [visible, setVisible] = useState(false);
  const [shapes, setShapes] = useState<MapShapes | null>(null);
  const [data, setData] = useState<MapZips | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [measure, setMeasure] = useState<Measure>("leftOver");
  const [hover, setHover] = useState<{ zip: string; x: number; y: number } | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ box: [number, number, number, number]; padding: number } | null>(null);
  const [region, setRegion] = useState("");
  const [search, setSearch] = useState("");
  const [palette, setPalette] = useState<{ blue: string[]; red: string[]; none: string } | null>(null);

  // The outlines are a few megabytes, so they load when the map scrolls into view.
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const observer = new IntersectionObserver(([entry]) => entry.isIntersecting && setVisible(true), {
      rootMargin: "400px",
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || !shapesSha) return;
    let cancelled = false;
    setError(null);
    Promise.all([
      fetch(`/api/map/shapes?v=${shapesSha}`).then((r) => (r.ok ? (r.json() as Promise<Topology>) : Promise.reject(new Error(`outlines: HTTP ${r.status}`)))),
      fetch(`/api/map/zips?v=${zipsSha}`).then((r) => (r.ok ? (r.json() as Promise<MapZips>) : Promise.reject(new Error(`ZIP table: HTTP ${r.status}`)))),
    ])
      .then(([topology, zips]) => {
        if (cancelled) return;
        setShapes(readShapes(topology));
        setData(zips);
      })
      .catch((e: unknown) => !cancelled && setError(e instanceof Error ? e.message : String(e)));
    return () => {
      cancelled = true;
    };
  }, [visible, shapesSha, zipsSha]);

  // Colors follow light and dark mode.
  useEffect(() => {
    const el = section.current;
    if (!el) return;
    const read = () =>
      setPalette({
        blue: [1, 2, 3, 4].map((i) => cssVar(el, `--seq-${i}`)),
        red: [1, 2, 3, 4].map((i) => cssVar(el, `--neg-${i}`)),
        none: cssVar(el, "--series-neutral"),
      });
    read();
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    media.addEventListener("change", read);
    return () => media.removeEventListener("change", read);
  }, []);

  // Only ZIPs with an outline are priced, in the outlines' order.
  const prices = useMemo((): ZipPrices[] | null => {
    if (!data || !shapes) return null;
    const out: ZipPrices[] = [];
    for (let i = 0; i < data.zips.length; i++) {
      if (!shapes.byZip.has(data.zips[i])) continue;
      out.push({
        zip: data.zips[i],
        state: data.state[i],
        priceArea: data.priceArea[i],
        rents: data.rents.slice(i * 5, i * 5 + 5) as ZipPrices["rents"],
        sales: { general: data.general[i], grocery: data.grocery[i] },
        localTaxes: data.localTaxes[i],
        ...(data.urban?.[i] ? { urban: data.urban[i]! } : {}),
      });
    }
    return out;
  }, [data, shapes]);
  const row = useMemo(() => new Map(data?.zips.map((z, i) => [z, i]) ?? []), [data]);

  // Pricing every ZIP takes a moment, so typing elsewhere on the page isn't held up by it.
  // Every ZIP is taken to be where you live and work, so a work ZIP elsewhere doesn't follow you.
  const portableProfile = useMemo(() => {
    const { workLocalTaxes: _work, ...rest } = profile;
    return rest;
  }, [profile]);
  const deferredProfile = useDeferredValue(portableProfile);
  const { level, bedrooms, custom, coverage, childcareNeeded } = settings;
  const deferredSettings = useDeferredValue(
    useMemo(
      () => ({ level, bedrooms, custom, coverage, childcareNeeded, zip: null, overrides: {}, home: RENTING }),
      [level, bedrooms, custom, coverage, childcareNeeded],
    ),
  );
  const table = useMemo((): ZipLivingTable | null => {
    if (!prices) return null;
    return livingByZip(deferredProfile, deferredSettings, bundle, col, prices);
  }, [prices, deferredProfile, deferredSettings, bundle, col]);
  const stale = deferredProfile !== portableProfile;

  const population = useMemo(
    () => (table ? table.zips.map((z) => data!.population[row.get(z)!] ?? 0) : []),
    [table, data, row],
  );
  const effective = useMemo(() => {
    if (!table) return null;
    const out = new Float64Array(table.zips.length);
    for (let i = 0; i < out.length; i++) out[i] = table.expenses[i] + table.stateLocalTax[i];
    return out;
  }, [table]);
  const typicalEffective = useMemo(
    () => (effective ? weightedMedian(effective, population) : 0),
    [effective, population],
  );

  // Property tax rates are the same for everyone, so they come straight from the ZIP table.
  const propertyRates = useMemo(() => {
    if (!table || !data) return null;
    return Float64Array.from(table.zips, (z) => data.propertyTaxRate[row.get(z)!] ?? NaN);
  }, [table, data, row]);

  const values = useMemo((): Float64Array | null => {
    if (!table || !effective || !propertyRates) return null;
    if (measure === "effective") return effective;
    if (measure === "propertyTax") return propertyRates;
    return table[measure];
  }, [table, effective, propertyRates, measure]);

  const scale = useMemo((): Scale | null => {
    if (!values || !palette) return null;
    // Every ZIP counts at least a little, so empty ones still shape the ends of the scale.
    const finite: Weighted[] = [];
    values.forEach((v, i) => Number.isFinite(v) && finite.push({ v, w: Math.max(1, population[i] ?? 0) }));
    if (finite.length === 0) return null;
    const blue = (n: number) => rampThrough(palette.blue, n);
    const red = (n: number) => rampThrough(palette.red, n);
    if (measure === "propertyTax") {
      return sequential(finite, blue, (n) => `Under ${percent(n)}`, (n) => `${percent(n)}+`, undefined, niceRate);
    }
    return measure === "leftOver"
      ? diverging(finite, blue, red)
      : sequential(
          finite,
          blue,
          (n) => `Under ${compactUsd(n)}`,
          (n) => `${compactUsd(n)}+`,
          measure === "stateLocalTax" ? "None" : undefined,
        );
  }, [values, palette, measure, population]);

  const colors = useMemo(() => {
    const out = new Map<string, string>();
    if (!table || !values || !scale) return out;
    for (let i = 0; i < table.zips.length; i++) {
      if (Number.isFinite(values[i])) out.set(table.zips[i], scale.color(values[i]));
    }
    return out;
  }, [table, values, scale]);

  const index = useMemo(() => new Map(table?.zips.map((z, i) => [z, i]) ?? []), [table]);

  // Best and worst places with enough people to matter, in the chosen state or the country.
  const ranked = useMemo(() => {
    if (!table) return null;
    const pool = [];
    for (let i = 0; i < table.zips.length; i++) {
      const r = row.get(table.zips[i])!;
      if ((data!.population[r] ?? 0) < MIN_POPULATION) continue;
      if (region && data!.state[r] !== region) continue;
      if (!Number.isFinite(table.leftOver[i])) continue;
      pool.push(i);
    }
    pool.sort((a, b) => table.leftOver[b] - table.leftOver[a]);
    return { best: pool.slice(0, 10), worst: pool.slice(-10).reverse(), count: pool.length };
  }, [table, data, row, region]);

  // Zoom to a ZIP with its surroundings: at least ZIP_VIEW map units across (about 70 km).
  const zoomTo = (zip: string) => {
    const s = shapes?.byZip.get(zip);
    if (!s) return;
    const [x0, y0, x1, y1] = s.box;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const half = Math.max(ZIP_VIEW, x1 - x0, y1 - y0) / 2;
    setFocus({ box: [cx - half, cy - half, cx + half, cy + half], padding: 1.2 });
  };
  const pick = (zip: string) => {
    setSelected(zip);
    zoomTo(zip);
  };

  // A ZIP typed in the search before the map's table loaded is picked once it has.
  const pendingSearch = useRef<string | null>(null);
  useEffect(() => {
    const zip = pendingSearch.current;
    if (!zip || index.size === 0) return;
    pendingSearch.current = null;
    if (zip === search && index.has(zip)) pick(zip);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  // The panel below shows the pinned ZIP (or the budget's); hovering only feeds the tooltip.
  const shown = selected ?? homeZip;
  const detail = shown !== null ? index.get(shown) : undefined;
  const hoverDetail = hover ? index.get(hover.zip) : undefined;
  const placeOf = (zip: string) => {
    const r = row.get(zip);
    if (r === undefined) return null;
    const d = data!;
    return {
      name: d.name[r],
      state: d.state[r],
      general: d.general[r],
      grocery: d.grocery[r],
      local: d.localTaxes[r],
      population: d.population[r],
      property: { ratePct: d.propertyTaxRate[r], homeValue: d.homeValue[r], capped: d.homeValueCapped[r] === 1 },
    };
  };

  // The tooltip leads with the measure coloring the map, then what's left over.
  const tipLine = (m: Measure, i: number): string => {
    if (!table) return "";
    const left = `${usd(table.leftOver[i])} left of ${usd(table.takeHome[i])}`;
    if (m === "leftOver") return left;
    const lead =
      m === "propertyTax"
        ? `${propertyRates ? percent(propertyRates[i]) : ""} property tax`
        : m === "effective"
          ? `${usd(effective ? effective[i] : NaN)} effective cost`
          : m === "expenses"
            ? `${usd(table.expenses[i])} living costs`
            : `${usd(table.stateLocalTax[i])} state and local tax`;
    return `${lead} · ${left}`;
  };

  const states = useMemo(
    () => Object.entries(col.states).sort((a, b) => a[1].localeCompare(b[1])),
    [col.states],
  );

  // A full ZIP that isn't on the map: say why rather than doing nothing.
  let searchNote = null;
  if (search.length === 5 && table && !index.has(search)) {
    const known = row.has(search) ? placeOf(search) : null;
    searchNote = (
      <p className="hint zipnote" role="status">
        {known ? (
          <>
            {search} ({known.name}, {known.state}) has no outline on the map, as with PO box and
            single-building ZIP codes.{" "}
            {search !== homeZip && (
              <button type="button" className="linkbtn" onClick={() => onUseZip(search, known.state)}>
                Use it for my budget
              </button>
            )}
          </>
        ) : (
          `${search} isn't a ZIP code in this data.`
        )}
      </p>
    );
  }

  return (
    <section className="card" ref={section}>
      <h2>Every ZIP code: what your pay is worth there</h2>
      <p className="sub">
        Your pay after federal, state and local income tax and state payroll programs there, minus {levelLabel.toLowerCase()} living
        costs at that ZIP&apos;s rent, its metro area&apos;s prices and its own sales tax rate. Your own
        expenses come along everywhere, and every ZIP is priced as renting, since a home you own stays
        where it is.
      </p>

      <div className="maphead">
        <div className="segmented zipmeasures" role="group" aria-label="Color ZIP codes by">
          {MEASURES.map((m) => (
            <button key={m.key} type="button" aria-pressed={measure === m.key} onClick={() => setMeasure(m.key)}>
              {m.label}
            </button>
          ))}
        </div>
        <div className="zipfind">
          <div className="control">
            <input
              aria-label="Find a ZIP code"
              inputMode="numeric"
              placeholder="Find a ZIP"
              maxLength={5}
              value={search}
              onChange={(e) => {
                const text = e.target.value.replace(/\D/g, "").slice(0, 5);
                setSearch(text);
                pendingSearch.current = null;
                if (text.length !== 5) return;
                if (index.has(text)) pick(text);
                else if (index.size === 0) pendingSearch.current = text;
              }}
            />
          </div>
          <div className="control">
            <select
              aria-label="Zoom to a state"
              value={region}
              onChange={(e) => {
                const st = e.target.value;
                setRegion(st);
                const s = shapes?.states.find((x) => x.id === st);
                setFocus(s ? { box: s.box, padding: 1.1 } : { box: [0, 0, shapes?.width ?? 1000, shapes?.height ?? 600], padding: 1 });
              }}
            >
              <option value="">Whole country</option>
              {states.map(([code, name]) => (
                <option key={code} value={code}>
                  {name}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>
      {searchNote}
      {measure === "propertyTax" && (
        <p className="hint">
          What homeowners pay in property tax each year as a share of their home&apos;s value, from Census
          surveys (2020-2024). It&apos;s the same whatever your pay, and renters pay it through rent. Small
          ZIPs lean on their county&apos;s rate, since their own survey figure is noisy.
        </p>
      )}
      {measure === "effective" && (
        <p className="hint">
          Effective cost is living costs (sales tax included) plus state and local income tax and state
          payroll programs, a month: what it costs to live there before federal tax, which is mostly the
          same everywhere (it differs a little for people who itemize state and local tax). The typical ZIP, weighted by people, comes to {usd(typicalEffective)}.
        </p>
      )}
      {scale && (
        <div className="legend steps" aria-label="Color key">
          {scale.legend.map((item, i) => (
            <span key={i} className="step">
              <i style={{ background: item.color }} />
              {item.label}
            </span>
          ))}
          <span className="step">
            <i className="nodata-swatch" />
            No ZIP (unpopulated land)
          </span>
        </div>
      )}

      <div className={`zipmap ${stale ? "stale" : ""}`}>
        {error ? (
          <p className="secondary">Couldn&apos;t load the ZIP map ({error}). Try Sync now.</p>
        ) : !shapesSha ? (
          <p className="secondary">No ZIP outlines are stored yet. Run npm run build:data, then Sync now.</p>
        ) : !shapes || !table ? (
          <div className="mapskeleton">Loading 33,000 ZIP codes…</div>
        ) : (
          <ZipCanvas
            shapes={shapes}
            colors={colors}
            noData="var(--nodata)"
            noDataStripe="var(--nodata-stripe)"
            selected={selected ?? homeZip}
            focus={focus}
            label={`Map of ZIP codes colored by ${MEASURES.find((m) => m.key === measure)!.label.toLowerCase()}. Use the ZIP search or the lists below to read values.`}
            onHover={(zip, at) => setHover(zip && at ? { zip, ...at } : null)}
            onSelect={(zip) => setSelected(zip)}
          />
        )}
        {hover && hoverDetail !== undefined && table && (
          <div className="maptip" style={{ left: hover.x, top: hover.y }}>
            <strong>
              {hover.zip} {placeOf(hover.zip)?.name}, {placeOf(hover.zip)?.state}
            </strong>
            <span>{tipLine(measure, hoverDetail)}</span>
          </div>
        )}
      </div>

      <p className="hint maphelp">
        <span className="mouse">
          Drag to move. Pinch the trackpad, Ctrl or ⌘ + scroll, double-click or the buttons to zoom.
          Hover a ZIP for its numbers, click it to pin them below.
        </span>
        <span className="touch">
          Drag sideways to move. Pinch with two fingers or use the buttons to zoom. Tap a ZIP to pin
          its numbers below.
        </span>
      </p>
      {detail !== undefined && table && shown && effective && (
        <ZipDetail
          zip={shown}
          place={placeOf(shown)!}
          table={table}
          i={detail}
          effective={effective[detail]}
          typical={typicalEffective}
          bundle={bundle}
          isHome={shown === homeZip}
          onUse={() => {
            const p = placeOf(shown);
            if (p) onUseZip(shown, p.state);
          }}
        />
      )}

      {ranked && table && (
        <div className="split ziplists">
          {(
            [
              ["Most left over", ranked.best],
              ["Least left over", ranked.worst],
            ] as const
          ).map(([title, list]) => (
            <div key={title}>
              <h3>
                {title}
                {region ? ` in ${col.states[region]}` : ""}
              </h3>
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>ZIP</th>
                      <th className="num">Living costs</th>
                      <th className="num">Left over</th>
                    </tr>
                  </thead>
                  <tbody>
                    {list.map((i) => {
                      const zip = table.zips[i];
                      const p = placeOf(zip)!;
                      return (
                        <tr key={zip}>
                          <td className="key">
                            <button type="button" className="linkbtn" onClick={() => pick(zip)}>
                              {zip}
                            </button>{" "}
                            <span className="muted">
                              {p.name}, {p.state}
                            </span>
                          </td>
                          <td className="num">{usd(table.expenses[i])}</td>
                          <td className={`num ${table.leftOver[i] < 0 ? "down" : ""}`}>{usd(table.leftOver[i])}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
      {ranked && (
        <p className="hint" style={{ marginTop: 8 }}>
          Lists cover the {ranked.count.toLocaleString("en-US")} ZIP codes with at least{" "}
          {MIN_POPULATION.toLocaleString("en-US")} people. All figures are monthly. Taxes assume you live
          and work in the ZIP. A ZIP takes the taxes of the city or town covering most of its land, so ZIPs
          on a city line can go either way. Changes you made to the estimates stay with your own ZIP.
        </p>
      )}
    </section>
  );
}

function ZipDetail({
  zip,
  place,
  table,
  i,
  effective,
  typical,
  bundle,
  isHome,
  onUse,
}: {
  zip: string;
  place: {
    name: string;
    state: string;
    general: number;
    grocery: number;
    local: string[];
    population: number;
    property: { ratePct: number; homeValue: number; capped: boolean };
  };
  table: ZipLivingTable;
  i: number;
  effective: number;
  typical: number;
  bundle: Bundle;
  isHome: boolean;
  onUse: () => void;
}) {
  const local = place.local.map((k) => bundle.localTaxes?.values[k]?.name).filter(Boolean);
  return (
    <div className="zipdetail" aria-live="polite">
      <div>
        <h3>
          {zip} · {place.name}, {place.state}
          {isHome && <span className="muted"> · your ZIP</span>}
        </h3>
        <dl>
          <dt>Take-home</dt>
          <dd>{usd(table.takeHome[i])}</dd>
          <dt>Living costs</dt>
          <dd>{usd(table.expenses[i])}</dd>
          <dt>Left over</dt>
          <dd className={table.leftOver[i] < 0 ? "down" : ""}>
            <strong>{usd(table.leftOver[i])}</strong>
          </dd>
          <dt>Rent</dt>
          <dd>{usd(table.rent[i])}</dd>
          <dt>Sales tax paid</dt>
          <dd>
            {usd(table.salesTax[i])} at {place.general}%{place.grocery !== place.general ? ` (${place.grocery}% on groceries)` : ""}
          </dd>
          <dt>State and local tax, with SDI and paid leave</dt>
          <dd>{usd(table.stateLocalTax[i])}</dd>
          <dt>Property tax if you own</dt>
          <dd>
            {percent(place.property.ratePct)} · about{" "}
            {usd((place.property.ratePct / 100) * place.property.homeValue / 12)} a month on a typical{" "}
            {usd(place.property.homeValue)}
            {place.property.capped ? "+" : ""} home
          </dd>
          <dt>Effective cost</dt>
          <dd>
            {usd(effective)} · {Math.round((effective / typical) * 100)}% of the typical ZIP
          </dd>
        </dl>
        <p className="hint">
          {local.length > 0 ? `Local income taxes: ${local.join(", ")}. ` : "No local income tax. "}
          {place.population > 0 ? `${place.population.toLocaleString("en-US")} people.` : ""}
        </p>
      </div>
      {!isHome && (
        <button type="button" className="btn" onClick={onUse}>
          Use this ZIP for my budget
        </button>
      )}
    </div>
  );
}
