"use client";

import { useEffect, useMemo, useState } from "react";
import { compareStates, differenceLines, stateTaxSteps } from "@engine";
import type { Bundle, DifferenceLine, Profile, StateComparison, StateTaxStep, ZipPlace } from "@engine";
import { pct, signedUsd, usd } from "@/lib/format";

interface Props {
  profile: Profile;
  bundle: Bundle;
  /** Home ZIP local tax keys, counted for your own state only. */
  local: string[];
  /** Your ZIP's place, when one is in use. */
  placeName: string | null;
  pinned: string[];
  onPinned: (codes: string[]) => void;
  /** A ZIP code chosen for each pinned state. */
  pinnedZips: Record<string, string>;
  onPinnedZips: (zips: Record<string, string>) => void;
}

type SortKey = "name" | "stateTax" | "totalTax" | "takeHome";
const MAX_PINS = 3;

type ZipLookup = { status: "loading" } | { status: "found"; place: ZipPlace } | { status: "missing" | "error" };

/** Looks up each pinned state's ZIP code once. */
function useZipLookups(zips: string[]): Record<string, ZipLookup> {
  const [found, setFound] = useState<Record<string, ZipLookup>>({});
  const key = [...new Set(zips)].sort().join(",");
  useEffect(() => {
    for (const zip of key ? key.split(",") : []) {
      if (found[zip]) continue;
      setFound((f) => ({ ...f, [zip]: { status: "loading" } }));
      fetch(`/api/zip/${zip}`)
        .then(async (r): Promise<ZipLookup> =>
          r.ok ? { status: "found", place: (await r.json()) as ZipPlace } : { status: r.status === 404 || r.status === 400 ? "missing" : "error" },
        )
        .catch((): ZipLookup => ({ status: "error" }))
        .then((result) => setFound((f) => ({ ...f, [zip]: result })));
    }
    // Lookups are kept by ZIP, so a ZIP is fetched once per page load.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return found;
}

const placeLabel = (p: ZipPlace) => `${p.name ? `${p.name}, ` : ""}${p.state} ${p.zip}`;

/** "more" or "less", for a cost that is higher or lower in the other state. */
const moreLess = (n: number) => (n > 0 ? "more" : "less");

export function StateCompare({ profile, bundle, local, placeName, pinned, onPinned, pinnedZips, onPinnedZips }: Props) {
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({
    key: "takeHome",
    descending: true,
  });
  const otherPins = pinned.filter((c) => c !== profile.state);
  const lookups = useZipLookups(otherPins.map((c) => pinnedZips[c]).filter((z): z is string => !!z));

  // Local tax keys for each pinned state whose ZIP was found in that state.
  const elsewhere = useMemo(() => {
    const out: Record<string, string[]> = {};
    for (const code of otherPins) {
      const zip = pinnedZips[code];
      const l = zip ? lookups[zip] : undefined;
      if (l?.status === "found" && l.place.state === code) out[code] = l.place.localTaxes;
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [otherPins.join(","), pinnedZips, lookups]);
  const elsewhereKey = JSON.stringify(elsewhere);

  const rows = useMemo(
    () => compareStates(profile, bundle, local, elsewhere),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [profile, bundle, local, elsewhereKey],
  );
  const byCode = useMemo(() => new Map(rows.map((r) => [r.code, r])), [rows]);
  const home = byCode.get(profile.state);
  const highestStateTax = Math.max(1, ...rows.map((r) => r.stateTax));
  const pinnedRows = otherPins.filter((c) => byCode.has(c)).map((c) => byCode.get(c)!);

  const [focus, setFocus] = useState<string | null>(null);
  const focused = pinnedRows.find((r) => r.code === focus) ?? pinnedRows[0];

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
  const togglePin = (code: string) =>
    onPinned(pinned.includes(code) ? pinned.filter((c) => c !== code) : [...pinned, code].slice(-MAX_PINS));
  const setPinZip = (code: string, zip: string) => {
    const next = { ...pinnedZips };
    if (zip) next[code] = zip;
    else delete next[code];
    onPinnedZips(next);
  };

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

  // Where the row's local tax comes from, for the card.
  const whereLabel = (row: StateComparison, isHome: boolean): string | null => {
    if (isHome) return placeName;
    const zip = pinnedZips[row.code];
    const l = zip ? lookups[zip] : undefined;
    return l?.status === "found" && l.place.state === row.code ? placeLabel(l.place) : null;
  };

  const zipField = (row: StateComparison) => {
    const zip = pinnedZips[row.code] ?? "";
    const l = zip ? lookups[zip] : undefined;
    const problem =
      zip.length === 5 && l
        ? l.status === "missing"
          ? "No data for that ZIP code."
          : l.status === "error"
            ? "Couldn't look that ZIP code up."
            : l.status === "found" && l.place.state !== row.code
              ? `That ZIP code is in ${l.place.state}, not ${row.code}.`
              : null
        : null;
    return (
      <label className="field pinzip">
        <span>ZIP code in {row.name}</span>
        <input
          inputMode="numeric"
          placeholder="Optional"
          maxLength={5}
          value={zip}
          onChange={(e) => setPinZip(row.code, e.target.value.replace(/\D/g, "").slice(0, 5))}
        />
        {problem ? (
          <span className="hint warn">{problem}</span>
        ) : (
          !zip &&
          row.hasLocalIncomeTaxes && <span className="hint">Add one to count {row.name}&apos;s local income taxes.</span>
        )}
      </label>
    );
  };

  const card = (row: StateComparison, isHome: boolean) => {
    const where = whereLabel(row, isHome);
    return (
      <div key={row.code} className={`pin ${isHome ? "home" : ""} ${!isHome && focused?.code === row.code ? "focused" : ""}`}>
        <h3>
          <span>{row.name}</span>
          {isHome ? (
            <span className="muted">Your state</span>
          ) : (
            <button type="button" className="linkbtn" onClick={() => togglePin(row.code)}>
              Remove
            </button>
          )}
        </h3>
        {where && <p className="hint">{where}</p>}
        <dl>
          <dt>Federal income tax</dt>
          <dd>{usd(row.breakdown.federal.tax)}</dd>
          <dt>Social Security and Medicare</dt>
          <dd>{usd(row.breakdown.fica.total)}</dd>
          <dt>State income tax</dt>
          <dd>{usd(row.stateTax)}</dd>
          {row.localTax !== 0 && (
            <>
              <dt>Local income tax</dt>
              <dd>{usd(row.localTax)}</dd>
            </>
          )}
          {row.breakdown.statePayroll.total !== 0 && (
            <>
              <dt>State payroll programs</dt>
              <dd>{usd(row.breakdown.statePayroll.total)}</dd>
            </>
          )}
          <dt className="strong">Total tax</dt>
          <dd className="strong">{usd(row.totalTax)}</dd>
          <dt>Tax as share of gross</dt>
          <dd>{row.grossTotal > 0 ? pct(row.totalTax / row.grossTotal) : "0.0%"}</dd>
          <dt className="strong">Take-home a year</dt>
          <dd className="strong">{usd(row.takeHome)}</dd>
          <dt>Take-home a month</dt>
          <dd>{usd(row.takeHome / 12)}</dd>
          {!isHome && (
            <>
              <dt>Compared with {home?.name}</dt>
              <dd className={row.takeHomeDifference > 0 ? "up" : row.takeHomeDifference < 0 ? "down" : ""}>
                {signedUsd(row.takeHomeDifference)} a year
              </dd>
            </>
          )}
        </dl>
        {!isHome && zipField(row)}
        {!isHome && pinnedRows.length > 1 && (
          <button type="button" className="linkbtn" onClick={() => setFocus(row.code)} disabled={focused?.code === row.code}>
            {focused?.code === row.code ? "Explained below" : "Explain this one below"}
          </button>
        )}
        {row.includesLocal
          ? null
          : row.hasLocalIncomeTaxes && (
              <p className="hint">
                Local income taxes aren&apos;t counted until you enter a ZIP code{isHome ? " at the top of the page" : ""}.
              </p>
            )}
      </div>
    );
  };

  return (
    <section className="card">
      <h2>The same pay in every state</h2>
      <p className="sub">
        Your exact inputs, run through each state&apos;s income tax and its payroll programs, such as
        disability insurance and paid leave. Your own state counts your ZIP&apos;s local income tax, and a
        pinned state counts its local tax once you give it a ZIP code. Other states leave local income tax
        out. Living costs aren&apos;t counted here, so a state with no income tax is not automatically
        cheaper to live in. Where your pay goes furthest, below, adds them.
      </p>

      <div className="pins">
        {home && card(home, true)}
        {pinnedRows.map((r) => card(r, false))}
      </div>
      {pinnedRows.length === 0 && (
        <p className="hint" style={{ marginBottom: 10 }}>
          Star up to {MAX_PINS} states in the table to compare them side by side and see what makes up the difference.
        </p>
      )}

      {home && focused && (
        <Explanation
          home={home}
          other={focused}
          homeWhere={whereLabel(home, true)}
          otherWhere={whereLabel(focused, false)}
          bundle={bundle}
          columns={[home, ...pinnedRows]}
        />
      )}

      <h3 className="subhead">Every state</h3>
      <div className="scroll">
        <table>
          <thead>
            <tr>
              <th aria-label="Pin" />
              {header("name", "State", false)}
              {header("stateTax", "State income tax")}
              {header("totalTax", "Total tax")}
              {header("takeHome", "Take-home")}
              <th className="num">Compared with {home?.code}</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((row) => {
              const isHome = row.code === profile.state;
              const isPinned = pinned.includes(row.code);
              return (
                <tr key={row.code} className={isHome ? "homerow" : undefined}>
                  <td>
                    {!isHome && (
                      <button
                        type="button"
                        className="star"
                        aria-pressed={isPinned}
                        aria-label={`${isPinned ? "Unpin" : "Pin"} ${row.name}`}
                        onClick={() => togglePin(row.code)}
                      >
                        {isPinned ? "★" : "☆"}
                      </button>
                    )}
                  </td>
                  <td className="key">
                    {row.name}
                    {row.includesLocal ? (
                      <span className="tag">{isHome ? "with your local tax" : "with local tax for your ZIP"}</span>
                    ) : (
                      row.hasLocalIncomeTaxes && <span className="tag">local taxes not included</span>
                    )}
                  </td>
                  <td className="num">
                    {row.stateTax > 0 && (
                      <i
                        className="minibar"
                        style={{ width: Math.max(2, (row.stateTax / highestStateTax) * 64), marginRight: 8 }}
                      />
                    )}
                    {usd(row.stateTax)}
                  </td>
                  <td className="num">{usd(row.totalTax)}</td>
                  <td className="num">{usd(row.takeHome)}</td>
                  <td
                    className={`num ${row.takeHomeDifference > 0 ? "up" : row.takeHomeDifference < 0 ? "down" : ""}`}
                  >
                    {isHome ? "" : signedUsd(row.takeHomeDifference)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}

interface ExplanationProps {
  home: StateComparison;
  other: StateComparison;
  homeWhere: string | null;
  otherWhere: string | null;
  bundle: Bundle;
  /** Your state and every pinned state, for the side-by-side state tax table. */
  columns: StateComparison[];
}

/** Why take-home differs between your state and one pinned state, line by line. */
function Explanation({ home, other, homeWhere, otherWhere, bundle, columns }: ExplanationProps) {
  const lines = differenceLines(home.breakdown, other.breakdown);
  const changed = lines.filter((l) => Math.abs(l.effect) >= 0.5).sort((a, b) => Math.abs(b.effect) - Math.abs(a.effect));
  const same = lines.filter((l) => Math.abs(l.effect) < 0.5);
  const biggest = Math.max(1, ...changed.map((l) => Math.abs(l.effect)));
  const gap = other.takeHome - home.takeHome;
  const homeName = homeWhere ?? home.name;
  const otherName = otherWhere ?? other.name;

  return (
    <div className="explain">
      <h3 className="subhead">
        Why {other.name} is {Math.abs(gap) < 0.5 ? "the same as" : `${usd(Math.abs(gap))} ${gap > 0 ? "better" : "worse"} than`} {home.name}
      </h3>
      <p className="lead">
        {Math.abs(gap) < 0.5 ? (
          <>The same pay comes to the same take-home in both.</>
        ) : (
          <>
            On the same pay you&apos;d take home <strong className={gap > 0 ? "up" : "down"}>{usd(Math.abs(gap))} {gap > 0 ? "more" : "less"}</strong> a year
            in {otherName} than in {homeName}, which is {usd(Math.abs(gap) / 12)} a month.{" "}
            {changed.length > 0 && <>{reasonSentence(changed, home, other)}</>}
          </>
        )}
      </p>

      <table className="difftable">
        <thead>
          <tr>
            <th>What comes out of your pay</th>
            <th className="num">{home.name}</th>
            <th className="num">{other.name}</th>
            <th className="num">Effect on take-home</th>
            <th aria-hidden />
          </tr>
        </thead>
        <tbody>
          {changed.map((l) => (
            <tr key={l.key}>
              <td className="key">
                {l.label}
                <div className="hint">{lineReason(l, home, other)}</div>
              </td>
              <td className="num">{usd(l.base)}</td>
              <td className="num">{usd(l.other)}</td>
              <td className={`num ${l.effect > 0 ? "up" : "down"}`}>{signedUsd(l.effect)}</td>
              <td className="barcell">
                <span className={`effectbar ${l.effect > 0 ? "up" : "down"}`} style={{ width: `${(Math.abs(l.effect) / biggest) * 100}%` }} />
              </td>
            </tr>
          ))}
          {same.map((l) => (
            <tr key={l.key} className="zero">
              <td className="key">
                {l.label}
                <div className="hint">The same in both.</div>
              </td>
              <td className="num">{usd(l.base)}</td>
              <td className="num">{usd(l.other)}</td>
              <td className="num">$0</td>
              <td />
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr className="total">
            <th>Take-home a year</th>
            <td className="num">{usd(home.takeHome)}</td>
            <td className="num">{usd(other.takeHome)}</td>
            <td className={`num ${gap > 0 ? "up" : gap < 0 ? "down" : ""}`}>{signedUsd(gap)}</td>
            <td />
          </tr>
        </tfoot>
      </table>

      <StateTaxTable columns={columns} bundle={bundle} />

      {!other.includesLocal && other.hasLocalIncomeTaxes && (
        <p className="hint">
          {other.name} has local income taxes in some places. Enter a ZIP code on its card above to count them.
        </p>
      )}
    </div>
  );
}

/** One or two sentences naming the biggest reasons. */
function reasonSentence(changed: DifferenceLine[], home: StateComparison, other: StateComparison): string {
  const parts = changed.slice(0, 3).map((l) => {
    const amount = usd(Math.abs(l.other - l.base));
    const name = l.label.replace(/ \([A-Z]{2}\)$/, "");
    if (l.base === 0 && l.kind !== "federal") return `${other.name}'s ${name} adds ${amount}`;
    if (l.other === 0 && l.kind !== "federal") return `${home.name}'s ${name}, ${amount}, goes away`;
    return `${l.label.toLowerCase()} is ${amount} ${moreLess(l.other - l.base)}`;
  });
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
  const rest = changed.length > 3 ? " The table has the rest." : "";
  return `Moving from ${home.name} to ${other.name}, ${list}.${rest}`;
}

/** A short reason for one line of the difference. */
function lineReason(l: DifferenceLine, home: StateComparison, other: StateComparison): string {
  const a = home.breakdown;
  const b = other.breakdown;
  switch (l.kind) {
    case "state": {
      if (!b.state.hasIncomeTax) return `${other.name} has no income tax on wages.`;
      if (!a.state.hasIncomeTax) return `${home.name} has no income tax on wages.`;
      return `Taxable income ${usd(a.state.taxableIncome)} vs ${usd(b.state.taxableIncome)}; top rate on your income ${pct(a.state.marginalRate, 2)} vs ${pct(b.state.marginalRate, 2)}; ${pct(a.state.tax / Math.max(1, a.gross.total))} vs ${pct(b.state.tax / Math.max(1, b.gross.total))} of gross. The table below shows each step.`;
    }
    case "federal": {
      if (a.federal.itemizes !== b.federal.itemizes || a.federal.deduction !== b.federal.deduction) {
        const who = b.federal.deduction > a.federal.deduction ? other.name : home.name;
        return `Federal tax is the same everywhere except here: in ${who} your state and local income tax is more than the standard deduction, so it's itemized (deduction ${usd(a.federal.deduction)} vs ${usd(b.federal.deduction)}).`;
      }
      return "Federal income tax depends on the state only through credits and deductions tied to state tax.";
    }
    case "fica":
      return "Social Security and Medicare are federal and don't change by state, except where a state changes what counts as pay.";
    case "local":
      return l.base === 0 ? `Levied in ${other.name} at the ZIP code you gave.` : l.other === 0 ? `Levied where you are now in ${home.name}.` : "Local income tax at each ZIP code.";
    case "statePayroll":
      return l.base === 0
        ? `A state program in ${other.name} (such as disability or paid leave insurance) that comes out of every paycheck.`
        : l.other === 0
          ? `${home.name}'s payroll program, which you wouldn't pay in ${other.name}.`
          : "Both states have this program at different rates or wage caps.";
    case "contributions":
      return "Contributions that are a percent of pay or limited by state rules.";
  }
}

/** Each state's income tax, from the income it starts from to the tax owed, side by side. */
function StateTaxTable({ columns, bundle }: { columns: StateComparison[]; bundle: Bundle }) {
  const steps = columns.map((c) => stateTaxSteps(c.breakdown, bundle));
  // Rows in the order they first appear, so every state's steps line up.
  const order: StateTaxStep[] = [];
  for (const list of steps) {
    for (const s of list) if (!order.some((o) => o.key === s.key)) order.splice(insertAt(order, s, list), 0, s);
  }
  if (order.length === 0) return null;
  const sign = (s: StateTaxStep) => (s.op === "minus" ? "− " : s.op === "plus" ? "+ " : "");
  return (
    <>
      <h3 className="subhead">How each state figures its income tax on your pay</h3>
      <div className="scroll noheight">
        <table className="steptable">
          <thead>
            <tr>
              <th>Step</th>
              {columns.map((c) => (
                <th key={c.code} className="num">
                  {c.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {order.map((row) => (
              <tr key={row.key} className={row.op === "equals" ? "total" : undefined}>
                <td className="key">
                  {sign(row)}
                  {row.label}
                </td>
                {columns.map((c, i) => {
                  const hit = steps[i].find((s) => s.key === row.key);
                  return (
                    <td key={c.code} className={`num ${hit ? "" : "muted"}`}>
                      {!c.breakdown.state.hasIncomeTax ? (row.key === "tax" ? "$0" : "") : hit ? usd(hit.amount) : "—"}
                    </td>
                  );
                })}
              </tr>
            ))}
            <tr>
              <td className="key">Rate on your next dollar of income</td>
              {columns.map((c) => (
                <td key={c.code} className="num">
                  {c.breakdown.state.hasIncomeTax ? pct(c.breakdown.state.marginalRate, 2) : "None"}
                </td>
              ))}
            </tr>
            <tr>
              <td className="key">State income tax as share of gross</td>
              {columns.map((c) => (
                <td key={c.code} className="num">
                  {pct(c.breakdown.state.tax / Math.max(1, c.breakdown.gross.total))}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      <p className="hint">
        States start from different incomes. Most start from federal adjusted gross income, some from federal taxable
        income (so the federal standard deduction carries over), and a few, like Pennsylvania and New Jersey, from their
        own definition of income that can include retirement or health contributions. A dash means the state has no such step.
      </p>
    </>
  );
}

/** Where a step goes among rows already placed: after the step that precedes it in its own list. */
function insertAt(order: StateTaxStep[], step: StateTaxStep, list: StateTaxStep[]): number {
  const i = list.indexOf(step);
  for (let j = i - 1; j >= 0; j--) {
    const at = order.findIndex((o) => o.key === list[j].key);
    if (at >= 0) return at + 1;
  }
  return 0;
}
