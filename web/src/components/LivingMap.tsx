"use client";

import { useMemo, useState } from "react";
import type { StateLiving } from "@engine";
import { compactUsd, signedUsd, usd } from "@/lib/format";

interface Props {
  rows: StateLiving[];
  /** The state taxes are figured for. */
  home: string;
  levelLabel: string;
  hasCustom: boolean;
  /** You own where you live now; other states are still priced as renting. */
  owns: boolean;
  /** Your ZIP's place when one is in use, whose local tax your own state counts. */
  placeName: string | null;
  /** A work ZIP adds its local tax to your own state. */
  hasWork: boolean;
  onUseState: (code: string) => void;
}

type Measure = "leftOver" | "expenses";
type SortKey = "name" | "takeHome" | "expenses" | "rent" | "leftOver";

// A tile grid: every state the same size, placed roughly where it sits on a map.
const GRID: Record<string, [number, number]> = {
  AK: [0, 0], ME: [0, 11],
  VT: [1, 10], NH: [1, 11],
  WA: [2, 0], ID: [2, 1], MT: [2, 2], ND: [2, 3], MN: [2, 4], IL: [2, 5], WI: [2, 6], MI: [2, 7], NY: [2, 8], RI: [2, 9], MA: [2, 10],
  OR: [3, 0], NV: [3, 1], WY: [3, 2], SD: [3, 3], IA: [3, 4], IN: [3, 5], OH: [3, 6], PA: [3, 7], NJ: [3, 8], CT: [3, 9],
  CA: [4, 0], UT: [4, 1], CO: [4, 2], NE: [4, 3], MO: [4, 4], KY: [4, 5], WV: [4, 6], VA: [4, 7], MD: [4, 8], DE: [4, 9],
  AZ: [5, 1], NM: [5, 2], KS: [5, 3], AR: [5, 4], TN: [5, 5], NC: [5, 6], SC: [5, 7], DC: [5, 8],
  OK: [6, 3], LA: [6, 4], MS: [6, 5], AL: [6, 6], GA: [6, 7],
  HI: [7, 0], TX: [7, 3], FL: [7, 8],
};

// Blue steps for magnitude, from least to most. When some state comes up short,
// what is left over diverges around zero: blue for money left, red for a shortfall.
const BLUE = ["var(--seq-1)", "var(--seq-2)", "var(--seq-3)", "var(--seq-4)"];
const RED = ["var(--neg-1)", "var(--neg-2)", "var(--neg-3)", "var(--neg-4)"];
// Text on each step, set per light and dark mode in the stylesheet.
const STEP_INK = ["var(--step-ink-1)", "var(--step-ink-2)", "var(--step-ink-3)", "var(--step-ink-4)"];

interface Scale {
  color: (v: number) => { background: string; color: string };
  legend: { label: string; background: string }[];
}

/**
 * Up to four steps over magnitudes, split at quantiles and rounded to readable figures.
 * Bounds that round to the same figure, or leave a step empty, are dropped, so a short
 * list (one to three states) gets fewer steps rather than repeated ones.
 */
function quantileSteps(magnitudes: number[]) {
  const sorted = [...magnitudes].sort((a, b) => a - b);
  const n = sorted.length;
  const k = Math.min(4, n);
  const bounds: number[] = [];
  for (let i = 1; i < k; i++) {
    const b = nearest(sorted[Math.min(n - 1, Math.floor((i / k) * n))]);
    // Each bound must leave at least one value below it and one at or above it.
    if (b > sorted[0] && b <= sorted[n - 1] && (bounds.length === 0 || b > bounds[bounds.length - 1])) bounds.push(b);
  }
  const step = (m: number) => {
    let i = 0;
    while (i < bounds.length && m >= bounds[i]) i++;
    return i;
  };
  return { bounds, step, min: n ? sorted[0] : 0, max: n ? sorted[n - 1] : 0 };
}

/** Which of the four ramp colors to use for 1 to 4 steps, lightest first. */
const RAMP_PICK: Record<number, number[]> = { 1: [2], 2: [1, 3], 3: [0, 2, 3], 4: [0, 1, 2, 3] };

/** Steps for one arm of the ramp, from least to most, with legend labels for the first step and the rest. */
function arm(
  ramp: string[],
  magnitudes: number[],
  under: (n: number) => string,
  over: (n: number) => string,
  only: (lo: number, hi: number) => string,
) {
  const { bounds, step, min, max } = quantileSteps(magnitudes);
  const pick = RAMP_PICK[bounds.length + 1];
  const labels =
    bounds.length === 0
      ? [only(min, max)]
      : [under(bounds[0]), ...bounds.map((b) => over(b))];
  return {
    color: (m: number) => {
      const r = pick[step(m)];
      return { background: ramp[r], color: STEP_INK[r] };
    },
    legend: pick.map((r, i) => ({ background: ramp[r], label: labels[i] })),
  };
}

/** "$300" or "$300 to $1,200", for a step that covers every value. */
const span = (prefix: string, lo: number, hi: number) =>
  nearest(lo) === nearest(hi) ? `${prefix}${compactUsd(nearest(lo))}` : `${prefix}${compactUsd(nearest(lo))} to ${compactUsd(nearest(hi))}`;

/**
 * Blue for money left, red for a shortfall, each arm stepped by its own quartiles.
 * With a shortfall nowhere (or everywhere), only one arm shows.
 */
function leftOverScale(values: number[]): Scale {
  const left = arm(
    BLUE,
    values.filter((v) => v >= 0),
    (n) => `Under +${compactUsd(n)}`,
    (n) => `+${compactUsd(n)}+`,
    (lo, hi) => span("+", lo, hi),
  );
  const short = arm(
    RED,
    values.filter((v) => v < 0).map((v) => -v),
    (n) => `Short under ${compactUsd(n)}`,
    (n) => `Short ${compactUsd(n)}+`,
    (lo, hi) => span("Short ", lo, hi),
  );
  const hasLeft = values.some((v) => v >= 0);
  const hasShort = values.some((v) => v < 0);
  return {
    color: (v) => (v < 0 ? short.color(-v) : left.color(v)),
    // Read left to right from the biggest shortfall to the most left over.
    legend: [...(hasShort ? [...short.legend].reverse() : []), ...(hasLeft ? left.legend : [])],
  };
}

function costScale(values: number[]): Scale {
  return arm(BLUE, values, (n) => `Under ${compactUsd(n)}`, (n) => `${compactUsd(n)}+`, (lo, hi) => span("", lo, hi));
}

/** Rounds to $100 under $10,000 and $1,000 above, so legend labels read cleanly. */
function nearest(n: number): number {
  const step = Math.abs(n) >= 10_000 ? 1_000 : 100;
  return Math.round(n / step) * step;
}

export function LivingMap({ rows, home, levelLabel, hasCustom, owns, placeName, hasWork, onUseState }: Props) {
  const [measure, setMeasure] = useState<Measure>("leftOver");
  const [hover, setHover] = useState<string | null>(null);
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: "leftOver", descending: true });
  const byCode = useMemo(() => new Map(rows.map((r) => [r.code, r])), [rows]);
  const scale = useMemo(
    () =>
      measure === "leftOver"
        ? leftOverScale(rows.map((r) => r.leftOver))
        : costScale(rows.map((r) => r.expenses)),
    [rows, measure],
  );
  const homeRow = byCode.get(home);
  const shown = byCode.get(hover ?? home);

  const ranked = useMemo(() => [...rows].sort((a, b) => b.leftOver - a.leftOver), [rows]);
  const rank = (code: string) => ranked.findIndex((r) => r.code === code) + 1;

  const sorted = useMemo(() => {
    const direction = sort.descending ? -1 : 1;
    return [...rows].sort((a, b) =>
      sort.key === "name"
        ? direction * a.name.localeCompare(b.name)
        : direction * (a[sort.key] - b[sort.key]) || a.name.localeCompare(b.name),
    );
  }, [rows, sort]);
  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, descending: !s.descending } : { key, descending: key !== "name" }));
  const header = (key: SortKey, label: string, numeric = true) => (
    <th
      className={`sortable ${numeric ? "num" : ""}`}
      aria-sort={sort.key === key ? (sort.descending ? "descending" : "ascending") : "none"}
    >
      <button type="button" onClick={() => toggleSort(key)}>
        {label}
        {sort.key === key ? (sort.descending ? " ↓" : " ↑") : ""}
      </button>
    </th>
  );

  return (
    <section className="card">
      <h2>Where your pay goes furthest</h2>
      <p className="sub">
        Your take-home after federal tax, Social Security and Medicare, and each state&apos;s income tax
        and payroll programs (disability and paid leave), minus {levelLabel.toLowerCase()} living costs at
        that state&apos;s average rent and prices.{" "}
        {placeName || hasWork
          ? `${rows.find((r) => r.code === home)?.name ?? home} also counts the local income tax for ${placeName ?? "your ZIP code"}${hasWork ? " and where you work" : ""}; other states leave local income tax out. `
          : "Local income taxes are left out everywhere. Enter a ZIP code to count yours. "}
        {hasCustom ? "Your own expenses are included everywhere. " : ""}
        {owns ? "Every state is priced as renting, since your home stays where it is. " : ""}
        Changes you made to the estimates are not carried to other states, since they describe
        where you live now.
      </p>

      <div className="maphead">
        <div className="segmented" role="group" aria-label="Color states by">
          {(
            [
              ["leftOver", "Left over a month"],
              ["expenses", "Living costs a month"],
            ] as const
          ).map(([value, label]) => (
            <button key={value} type="button" aria-pressed={measure === value} onClick={() => setMeasure(value)}>
              {label}
            </button>
          ))}
        </div>
        <div className="legend steps" aria-label="Color key">
          {scale.legend.map((item, i) => (
            <span key={i} className="step">
              <i style={{ background: item.background }} />
              {item.label}
            </span>
          ))}
        </div>
      </div>

      <div className="tilemap-wrap">
        <div className="tilemap" role="group" aria-label="States colored by the selected measure">
          {Object.entries(GRID).map(([code, [row, column]]) => {
            const r = byCode.get(code);
            if (!r) return null;
            const value = r[measure];
            const style = scale.color(value);
            return (
              <button
                key={code}
                type="button"
                className={`tile-state ${code === home ? "home" : ""}`}
                style={{ gridRow: row + 1, gridColumn: column + 1, ...style }}
                aria-label={`${r.name}: ${usd(r.leftOver)} left over, ${usd(r.expenses)} living costs, ${usd(r.takeHome)} take-home a month`}
                onPointerEnter={() => setHover(code)}
                onPointerLeave={() => setHover(null)}
                onFocus={() => setHover(code)}
                onBlur={() => setHover(null)}
                onClick={() => code !== home && onUseState(code)}
                title={code === home ? "Your state" : `Figure taxes for ${r.name}`}
              >
                <span className="code">{code}</span>
                <span className="amount">{measure === "leftOver" && value > 0 ? "+" : ""}{compactUsd(value)}</span>
              </button>
            );
          })}
        </div>

        {shown && (
          <div className="mapdetail" aria-live="polite">
            <h3>
              {shown.name}
              {shown.code === home && <span className="muted"> · your state</span>}
            </h3>
            <dl>
              <dt>Take-home</dt>
              <dd>{usd(shown.takeHome)}</dd>
              <dt>Living costs</dt>
              <dd>{usd(shown.expenses)}</dd>
              <dt>Rent alone</dt>
              <dd>{usd(shown.rent)}</dd>
              <dt>Left over</dt>
              <dd className={shown.leftOver < 0 ? "down" : ""}>
                <strong>{usd(shown.leftOver)}</strong>
              </dd>
              {homeRow && shown.code !== home && (
                <>
                  <dt>Compared with {home}</dt>
                  <dd className={shown.leftOver > homeRow.leftOver ? "up" : "down"}>
                    {signedUsd(shown.leftOver - homeRow.leftOver)}
                  </dd>
                </>
              )}
            </dl>
            <p className="hint">
              {rank(shown.code)} of {rows.length} for money left over.
              {shown.code !== home ? " Click to figure taxes here." : ""}
            </p>
          </div>
        )}
      </div>

      <div className="scroll">
        <table>
          <thead>
            <tr>
              {header("name", "State", false)}
              {header("takeHome", "Take-home")}
              {header("rent", "Rent")}
              {header("expenses", "Living costs")}
              {header("leftOver", "Left over")}
            </tr>
          </thead>
          <tbody>
            {sorted.map((r) => (
              <tr key={r.code} className={r.code === home ? "homerow" : undefined}>
                <td className="key">{r.name}</td>
                <td className="num">{usd(r.takeHome)}</td>
                <td className="num">{usd(r.rent)}</td>
                <td className="num">{usd(r.expenses)}</td>
                <td className={`num ${r.leftOver < 0 ? "down" : ""}`}>{usd(r.leftOver)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="hint" style={{ marginTop: 8 }}>
        All figures are monthly. State averages hide a lot: a city can cost far more than the rest of
        its state. The ZIP map below has a closer look at any one place.
      </p>
    </section>
  );
}
