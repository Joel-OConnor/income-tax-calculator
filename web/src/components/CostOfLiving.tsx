"use client";

import { useEffect, useState } from "react";
import { defaultBedrooms } from "@engine";
import type {
  Budget,
  BudgetLevel,
  BudgetLine,
  BudgetLineKey,
  BudgetSettings,
  CostOfLiving as Col,
  CustomExpense,
  Profile,
  ZipPlace,
} from "@engine";
import { pct, usd } from "@/lib/format";
import { Segmented, SelectField } from "./fields";

export type ZipStatus = "none" | "loading" | "found" | "missing" | "error";

interface Props {
  profile: Profile;
  settings: BudgetSettings;
  onSettings: (next: BudgetSettings) => void;
  budget: Budget;
  /** Monthly take-home pay from the tax calculation. */
  takeHome: number;
  place: ZipPlace | null;
  zipStatus: ZipStatus;
  col: Col;
  /** Switch the state taxes are figured for. */
  onUseState: (code: string) => void;
}

const LEVELS: { value: BudgetLevel; label: string; hint: string }[] = [
  {
    value: "basic",
    label: "Basic",
    hint: "What a household in the second fifth of incomes spends. Low-cost groceries, a studio if you live alone, home daycare.",
  },
  {
    value: "moderate",
    label: "Moderate",
    hint: "What a middle-income household spends. Moderate-cost groceries, a bedroom for the adults and one or two for children.",
  },
  {
    value: "comfortable",
    label: "Comfortable",
    hint: "What a household in the fourth fifth of incomes spends. The USDA's liberal food plan and an extra bedroom.",
  },
];

/** Table sections, and the colored part of the bar each one belongs to. */
const SECTIONS: { title: string; keys: BudgetLineKey[]; part: number }[] = [
  { title: "Home", keys: ["housing", "household"], part: 0 },
  { title: "Food", keys: ["groceries", "dining"], part: 1 },
  { title: "Getting around", keys: ["carCosts", "carPayment", "transit"], part: 2 },
  { title: "Family and health", keys: ["childcare", "health", "lifeInsurance"], part: 3 },
  { title: "Everyday", keys: ["phoneInternet", "personal", "entertainment"], part: 3 },
];

// Order and colors are fixed, so a part keeps its color whatever the amounts are.
const PARTS = [
  { label: "Home", color: "var(--series-1)", ink: "#fff" },
  { label: "Food", color: "var(--series-2)", ink: "#fff" },
  { label: "Getting around", color: "var(--series-3)", ink: "#fff" },
  { label: "Everything else estimated", color: "var(--series-4)", ink: "var(--on-series-4)" },
  { label: "Your own expenses", color: "var(--series-5)", ink: "var(--on-series-5)" },
  { label: "Left over", color: "var(--series-neutral)", ink: "var(--ink)" },
];

/** Quick adds. A home payment takes the place of rent, and a car loan the place of the car estimate. */
const PRESETS: { label: string; name: string; replaces?: CustomExpense["replaces"] }[] = [
  { label: "Student loan", name: "Student loan" },
  { label: "Mortgage", name: "Mortgage, property tax and insurance", replaces: "housing" },
  { label: "Car loan", name: "Car loan", replaces: "carPayment" },
  { label: "Credit card", name: "Credit card" },
  { label: "Renter's insurance", name: "Renter's insurance" },
  { label: "Subscriptions", name: "Subscriptions" },
  { label: "Savings goal", name: "Savings goal" },
  { label: "Other", name: "" },
];

const REPLACES = { housing: "In place of rent", carPayment: "In place of the car estimate" } as const;

const BEDROOMS = ["Studio", "1 bedroom", "2 bedrooms", "3 bedrooms", "4 bedrooms"];

let nextId = 0;
const newId = () => `${Date.now().toString(36)}${(nextId++).toString(36)}`;

/** A whole-dollar input that keeps what is being typed and reports each valid number. */
function MoneyInput(props: { value: number; onChange: (n: number) => void; label: string }) {
  const { value, onChange, label } = props;
  const [text, setText] = useState(String(Math.round(value)));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(String(Math.round(value)));
  }, [value, focused]);
  return (
    <span className="control money">
      <span className="affix">$</span>
      <input
        inputMode="decimal"
        aria-label={label}
        value={text}
        onFocus={(e) => {
          setFocused(true);
          e.target.select();
        }}
        onBlur={() => setFocused(false)}
        onChange={(e) => {
          setText(e.target.value);
          const n = e.target.value.trim() === "" ? 0 : Number(e.target.value.replace(/[,$]/g, ""));
          if (Number.isFinite(n)) onChange(Math.max(0, n));
        }}
      />
    </span>
  );
}

function BudgetBar({ budget, takeHome }: { budget: Budget; takeHome: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const byKey = new Map(budget.lines.map((l) => [l.key, l.amount]));
  const values = [0, 0, 0, 0, budget.customTotal, Math.max(0, takeHome - budget.total)];
  for (const section of SECTIONS) {
    for (const key of section.keys) values[section.part] += byKey.get(key) ?? 0;
  }
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0) return null;
  const starts = values.map((_, i) => values.slice(0, i).reduce((a, b) => a + b, 0) / total);
  const summary = PARTS.map((p, i) => `${p.label} ${usd(values[i])}`).join("; ");

  return (
    <>
      <div className="legend">
        {PARTS.map((p, i) =>
          values[i] > 0 ? (
            <span key={p.label}>
              <i className="swatch" style={{ background: p.color }} />
              {p.label}
            </span>
          ) : null,
        )}
      </div>
      <div className="segbar" role="group" aria-label={`Take-home a month: ${summary}`}>
        {PARTS.map((part, i) => {
          const share = values[i] / total;
          if (share <= 0) return null;
          return (
            <button
              key={part.label}
              type="button"
              className="seg"
              style={{ flex: `${share} 1 0`, background: part.color, color: part.ink }}
              aria-label={`${part.label}: ${usd(values[i])} a month`}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
            >
              {share >= 0.08 ? pct(share, 0) : ""}
            </button>
          );
        })}
        {hover !== null && (
          <div
            className="tip"
            style={{ left: `${Math.min(92, Math.max(8, (starts[hover] + values[hover] / total / 2) * 100))}%` }}
          >
            <strong>{usd(values[hover])} a month</strong>
            {PARTS[hover].label}, {pct(values[hover] / Math.max(takeHome, budget.total))} of{" "}
            {takeHome >= budget.total ? "take-home" : "costs"}
          </div>
        )}
      </div>
    </>
  );
}

function LineRow({
  line,
  onOverride,
}: {
  line: BudgetLine;
  onOverride: (key: BudgetLineKey, value: number | undefined) => void;
}) {
  return (
    <tr className={line.overridden ? "edited" : undefined}>
      <td className="key">
        {line.label}
        <span className="basis">{line.basis}</span>
      </td>
      <td className="num muted">{usd(line.estimate)}</td>
      <td className="num">
        <MoneyInput
          label={`${line.label}, monthly`}
          value={line.amount}
          onChange={(n) => onOverride(line.key, n)}
        />
      </td>
      <td className="reset">
        {line.overridden && (
          <button type="button" className="linkbtn" onClick={() => onOverride(line.key, undefined)}>
            Reset
          </button>
        )}
      </td>
    </tr>
  );
}

export function CostOfLiving(props: Props) {
  const { profile, settings, onSettings, budget, takeHome, place, zipStatus, col, onUseState } = props;
  const set = (patch: Partial<BudgetSettings>) => onSettings({ ...settings, ...patch });
  const [zipText, setZipText] = useState(settings.zip ?? "");
  useEffect(() => setZipText(settings.zip ?? ""), [settings.zip]);

  const leftOver = takeHome - budget.total;
  const stateName = col.states[budget.state] ?? budget.state;
  const level = LEVELS.find((l) => l.value === settings.level)!;
  const autoBedrooms = defaultBedrooms(profile, settings.level);
  const byKey = new Map(budget.lines.map((l) => [l.key, l]));
  const anyOverride = budget.lines.some((l) => l.overridden);

  const setOverride = (key: BudgetLineKey, value: number | undefined) => {
    const overrides = { ...settings.overrides };
    if (value === undefined) delete overrides[key];
    else overrides[key] = value;
    set({ overrides });
  };
  const setCustom = (id: string, patch: Partial<CustomExpense>) =>
    set({ custom: settings.custom.map((c) => (c.id === id ? { ...c, ...patch } : c)) });

  let where: string;
  if (zipStatus === "loading") where = "Looking up that ZIP code…";
  else if (zipStatus === "missing") where = `No rent data for ${settings.zip}. Using the ${stateName} average.`;
  else if (zipStatus === "error") where = `Couldn't look up ${settings.zip}. Using the ${stateName} average.`;
  else if (place) {
    where = `${place.name ? `${place.name}, ` : ""}${place.state}. Rent is HUD's figure for ${
      place.rentSource === "zip" ? "this ZIP code" : "the county"
    }.`;
  } else where = `Using ${stateName}'s average rent. Add a ZIP code for local rent.`;

  return (
    <section className="card">
      <h2>What&apos;s left after living costs</h2>
      <p className="sub">
        Typical monthly costs for your household where you live, taken out of your take-home pay.
        Every line is an estimate you can change, and you can add what you pay yourself, like a
        student loan or a mortgage.
      </p>

      <div className="colcontrols">
        <label className="field zip">
          <span>ZIP code</span>
          <div className="control">
            <input
              inputMode="numeric"
              autoComplete="postal-code"
              maxLength={5}
              placeholder="Optional"
              value={zipText}
              onChange={(e) => {
                const text = e.target.value.replace(/\D/g, "").slice(0, 5);
                setZipText(text);
                // A part-typed ZIP falls back to the state average rather than keeping the last one.
                if (text.length === 5) set({ zip: text });
                else if (settings.zip !== null) set({ zip: null });
              }}
            />
          </div>
          <span className="hint">{where}</span>
        </label>
        <div className="field">
          <Segmented
            label="Lifestyle"
            value={settings.level}
            options={LEVELS.map(({ value, label }) => ({ value, label }))}
            onChange={(next) => set({ level: next })}
          />
          <span className="hint">{level.hint}</span>
        </div>
        <SelectField
          label="Home size"
          value={settings.bedrooms === null ? "auto" : String(settings.bedrooms)}
          options={[
            { value: "auto", label: `Fit to household (${BEDROOMS[autoBedrooms].toLowerCase()})` },
            ...BEDROOMS.map((label, i) => ({ value: String(i), label })),
          ]}
          onChange={(v) => set({ bedrooms: v === "auto" ? null : Number(v) })}
        />
      </div>

      {place && place.state !== profile.state && col.states[place.state] && (
        <p className="callout mismatch">
          {settings.zip} is in {col.states[place.state]}, but taxes are figured for{" "}
          {col.states[profile.state] ?? profile.state}.{" "}
          <button type="button" className="linkbtn" onClick={() => onUseState(place.state)}>
            Figure taxes for {col.states[place.state]}
          </button>
        </p>
      )}

      <div className="summary colsummary">
        <div className="card tile">
          <span className="label">Take-home a month</span>
          <span className="value">{usd(takeHome)}</span>
          <span className="delta">After tax, retirement and health premiums</span>
        </div>
        <div className="card tile">
          <span className="label">Living costs a month</span>
          <span className="value">{usd(budget.total)}</span>
          <span className="delta">
            {budget.customTotal > 0
              ? `${usd(budget.linesTotal)} estimated, ${usd(budget.customTotal)} your own`
              : `For ${budget.householdSize} ${budget.householdSize === 1 ? "person" : "people"}, ${level.label.toLowerCase()}`}
          </span>
        </div>
        <div className="card tile hero">
          <span className="label">Left over a month</span>
          <span className={`value ${leftOver < 0 ? "down" : ""}`}>{usd(leftOver)}</span>
          <span className="delta">
            {takeHome > 0
              ? leftOver >= 0
                ? `${pct(leftOver / takeHome, 0)} of take-home, ${usd(leftOver * 12)} a year`
                : `Costs run ${usd(-leftOver)} a month past take-home`
              : "No take-home pay"}
          </span>
        </div>
      </div>

      <BudgetBar budget={budget} takeHome={takeHome} />

      <div className="tablewrap">
        <table className="budget">
          <thead>
            <tr>
              <th>Monthly</th>
              <th className="num">Estimate</th>
              <th className="num">Your amount</th>
              <th aria-label="Reset" />
            </tr>
          </thead>
          {SECTIONS.map((section) => (
            <tbody key={section.title}>
              <tr className="section">
                <th colSpan={4}>
                  <i className="swatch" style={{ background: PARTS[section.part].color }} />
                  {section.title}
                </th>
              </tr>
              {section.keys.map((key) => (
                <LineRow key={key} line={byKey.get(key)!} onOverride={setOverride} />
              ))}
            </tbody>
          ))}
          <tbody>
            <tr className="section">
              <th colSpan={4}>
                <i className="swatch" style={{ background: PARTS[4].color }} />
                Your own expenses
              </th>
            </tr>
            {settings.custom.map((item) => (
              <tr key={item.id} className="custom">
                <td className="key">
                  <span className="control">
                    <input
                      aria-label="Expense name"
                      value={item.label}
                      maxLength={60}
                      onChange={(e) => setCustom(item.id, { label: e.target.value })}
                    />
                  </span>
                </td>
                <td className="num muted replaces">{item.replaces ? REPLACES[item.replaces] : ""}</td>
                <td className="num">
                  <MoneyInput
                    label={`${item.label || "Expense"}, monthly`}
                    value={item.monthly}
                    onChange={(monthly) => setCustom(item.id, { monthly })}
                  />
                </td>
                <td className="reset">
                  <button
                    type="button"
                    className="linkbtn"
                    onClick={() => set({ custom: settings.custom.filter((c) => c.id !== item.id) })}
                  >
                    Remove
                  </button>
                </td>
              </tr>
            ))}
            <tr>
              <td colSpan={4}>
                <div className="presets" role="group" aria-label="Add an expense">
                  {PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      type="button"
                      className="chip"
                      disabled={settings.custom.length >= 40}
                      onClick={() =>
                        set({
                          custom: [
                            ...settings.custom,
                            {
                              id: newId(),
                              label: preset.name,
                              monthly: 0,
                              ...(preset.replaces ? { replaces: preset.replaces } : {}),
                            },
                          ],
                        })
                      }
                    >
                      + {preset.label}
                    </button>
                  ))}
                </div>
              </td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th>Total</th>
              <td className="num muted">{usd(budget.lines.reduce((a, l) => a + l.estimate, 0))}</td>
              <td className="num">
                <strong>{usd(budget.total)}</strong>
              </td>
              <td className="reset">
                {anyOverride && (
                  <button type="button" className="linkbtn" onClick={() => set({ overrides: {} })}>
                    Reset all
                  </button>
                )}
              </td>
            </tr>
          </tfoot>
        </table>
      </div>

      <ul className="notes colnotes">
        {budget.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
        <li>
          Health insurance premiums, retirement saving and anything else entered on the left are
          already out of take-home pay, so they are not counted again here.
        </li>
        <li>
          Rent is HUD&apos;s fair market rent for fiscal {col.rent.fiscalYear}, which includes
          utilities other than phone and internet and sits a little below the middle of the market
          (the 40th percentile of what recent movers pay). If you own, add your mortgage below: rent
          then drops to utilities alone, and the map gives every other state its own rent.
        </li>
        <li>
          Other lines start from what U.S. households of your size spent in {col.spending.year}{" "}
          (BLS Consumer Expenditure Survey), brought to {formatMonth(col.priceMonth)} prices and
          adjusted by each state&apos;s price level (BEA). Car costs use national spending, which
          runs low for rural areas where people drive more.
        </li>
      </ul>
    </section>
  );
}

function formatMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
