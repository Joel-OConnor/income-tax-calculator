"use client";

import { useEffect, useState } from "react";
import { childAges, defaultBedrooms } from "@engine";
import type {
  Budget,
  BudgetLevel,
  BudgetLine,
  BudgetLineKey,
  BudgetSettings,
  CostOfLiving as Col,
  CustomExpense,
  HealthCoverage,
  HomeSettings,
  Profile,
  ZipPlace,
} from "@engine";
import { pct, usd } from "@/lib/format";
import { Checkbox, Segmented, SelectField } from "./fields";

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
  /** The typical worker's premium for this household. */
  premium: { annual: number; tier: "single" | "family"; year: number } | null;
}

const COVERAGE: { value: HealthCoverage; label: string }[] = [
  { value: "auto", label: "Automatic" },
  { value: "employer", label: "Through work" },
  { value: "marketplace", label: "Marketplace plan" },
  { value: "none", label: "Covered another way" },
];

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
  { title: "Home", keys: ["housing", "rentersInsurance", "utilities", "propertyTax", "homeUpkeep", "household"], part: 0 },
  { title: "Food", keys: ["groceries", "dining", "alcohol"], part: 1 },
  { title: "Getting around", keys: ["carCosts", "carPayment", "transit"], part: 2 },
  { title: "Family and health", keys: ["childcare", "healthInsurance", "health", "lifeInsurance"], part: 3 },
  { title: "Everyday", keys: ["phoneInternet", "personal", "entertainment"], part: 3 },
];

// Order and colors are fixed, so a part keeps its color whatever the amounts are.
const PARTS = [
  { label: "Home", color: "var(--series-1)", ink: "var(--on-series-1)" },
  { label: "Food", color: "var(--series-2)", ink: "var(--on-series-2)" },
  { label: "Getting around", color: "var(--series-3)", ink: "var(--on-series-3)" },
  { label: "Everything else estimated", color: "var(--series-4)", ink: "var(--on-series-4)" },
  { label: "Your own expenses", color: "var(--series-5)", ink: "var(--on-series-5)" },
  { label: "Left over", color: "var(--series-neutral)", ink: "var(--ink)" },
];

/** Lines that only owners have; a renter's rent already pays for them. */
const OWNER_ONLY = new Set<BudgetLineKey>(["utilities", "propertyTax", "homeUpkeep"]);
/** Lines that only renters have; an owner's home insurance covers renter's insurance. */
const RENTER_ONLY = new Set<BudgetLineKey>(["housing", "rentersInsurance"]);

/** Quick adds. A car loan takes the place of the car estimate. */
const PRESETS: { label: string; name: string; replaces?: CustomExpense["replaces"] }[] = [
  { label: "Student loan", name: "Student loan" },
  { label: "Car loan", name: "Car loan", replaces: "carPayment" },
  { label: "Credit card", name: "Credit card" },
  { label: "Subscriptions", name: "Subscriptions" },
  { label: "Savings goal", name: "Savings goal" },
  { label: "Other", name: "" },
];

const REPLACES = { carPayment: "In place of the car estimate" } as const;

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

/** A dollar field that may be left empty, meaning "not given". */
function OptionalMoney(props: {
  label: string;
  value: number | null;
  onChange: (n: number | null) => void;
  placeholder: string;
  after?: string;
  hint?: string;
}) {
  const { label, value, onChange, placeholder, after, hint } = props;
  const show = (n: number | null) => (n === null ? "" : Math.round(n).toLocaleString("en-US"));
  const [text, setText] = useState(show(value));
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    if (!focused) setText(show(value));
  }, [value, focused]);
  return (
    <label className="field">
      <span>{label}</span>
      <div className="control">
        <span className="affix">$</span>
        <input
          inputMode="decimal"
          aria-label={label}
          placeholder={placeholder}
          value={text}
          onFocus={(e) => {
            setFocused(true);
            e.target.select();
          }}
          onBlur={() => setFocused(false)}
          onChange={(e) => {
            setText(e.target.value);
            const raw = e.target.value.replace(/[,$\s]/g, "");
            if (raw === "") return onChange(null);
            const n = Number(raw);
            if (Number.isFinite(n)) onChange(Math.max(0, n));
          }}
        />
        {after && <span className="affix after">{after}</span>}
      </div>
      {hint && <span className="hint">{hint}</span>}
    </label>
  );
}

function BudgetBar({ budget, takeHome }: { budget: Budget; takeHome: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const byKey = new Map(budget.lines.map((l) => [l.key, l.amount]));
  const values = [budget.mortgage ?? 0, 0, 0, 0, budget.customTotal, Math.max(0, takeHome - budget.total)];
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
  locked,
  onOverride,
}: {
  line: BudgetLine;
  /** Shown but not editable, as when property tax is paid through the mortgage. */
  locked?: boolean;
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
        {locked ? (
          usd(line.amount)
        ) : (
          <MoneyInput label={`${line.label}, monthly`} value={line.amount} onChange={(n) => onOverride(line.key, n)} />
        )}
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
  const { profile, settings, onSettings, budget, takeHome, place, zipStatus, col, onUseState, premium } = props;
  const set = (patch: Partial<BudgetSettings>) => onSettings({ ...settings, ...patch });
  const escrowedWith = (h: HomeSettings) => h.own && h.escrow && h.payment !== null && h.payment > 0;
  const setHome = (patch: Partial<HomeSettings>) => {
    const home = { ...settings.home, ...patch };
    // Property tax and upkeep mean something else once the mortgage pays tax and insurance, so
    // overrides of them made under the other arrangement are dropped rather than counted twice.
    if (escrowedWith(home) !== escrowedWith(settings.home)) {
      const { propertyTax: _tax, homeUpkeep: _upkeep, ...overrides } = settings.overrides;
      set({ home, overrides });
    } else set({ home });
  };
  const owns = settings.home.own;
  const property = budget.property;
  const yourOwn = budget.customTotal + (budget.mortgage ?? 0);
  const stateName = col.states[budget.state] ?? budget.state;
  const youngChildren = profile.dependents.children > 0 && childAges(profile).some((a) => a < 13);
  const cov = budget.coverage;
  let coverageHint: string;
  if (cov.kind === "employer") {
    coverageHint = cov.auto
      ? "Premiums come out of your pay, so the plan counts as through work and is already out of take-home."
      : "Premiums through work are already out of take-home. Enter them on the left.";
  } else if (cov.kind === "none") {
    coverageHint = "No premium counted, as for Medicare, a parent's plan or other coverage.";
  } else if (cov.medicaid) {
    coverageHint = `At this income your household likely qualifies for Medicaid in ${stateName}, so no premium.`;
  } else {
    coverageHint =
      `${cov.auto ? "No premiums come out of your pay, so a marketplace plan is counted. " : ""}Benchmark silver plan ${usd(cov.fullPremium)} a month` +
      (cov.credit > 0
        ? `, less a ${usd(cov.credit)} premium tax credit${cov.povertyPct !== null ? ` at ${Math.round(cov.povertyPct)}% of the poverty line` : ""}.`
        : ", with no premium tax credit at this income.") +
      (cov.auto && premium ? ` Covered at work? Enter your premiums on the left (typical ${usd(premium.annual)} a year).` : "");
  }

  const leftOver = takeHome - budget.total;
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
  if (!settings.zip) where = `Using ${stateName}'s average rent and prices. Enter your home ZIP code under Your details for local figures.`;
  else if (zipStatus === "loading") where = "Looking up that ZIP code…";
  else if (zipStatus === "missing") where = `No rent data for ${settings.zip}. Using the ${stateName} average.`;
  else if (zipStatus === "error") where = `Couldn't look up ${settings.zip}. Using the ${stateName} average.`;
  else if (place) {
    where = `${place.name ? `${place.name}, ` : ""}${place.state}. Rent is HUD's figure for ${
      place.rentSource === "zip" ? "this ZIP code" : "the county"
    }${budget.priceArea ? `; prices are the ${budget.priceArea.name} area's` : ""}.`;
  } else where = `Using ${stateName}'s average rent.`;

  return (
    <section className="card">
      <h2>What&apos;s left after living costs</h2>
      <p className="sub">
        Typical monthly costs for your household where you live, taken out of your take-home pay.
        Every line is an estimate you can change. If you own, switch Housing to Own for your
        mortgage and property tax, and add what else you pay yourself, like a student loan.
      </p>

      <p className="hint colwhere">{where}</p>

      <div className="colcontrols">
        <div className="field">
          <Segmented
            label="Lifestyle"
            value={settings.level}
            options={LEVELS.map(({ value, label }) => ({ value, label }))}
            onChange={(next) => set({ level: next })}
          />
          <span className="hint">{level.hint}</span>
        </div>
        <div className="field homefield">
          <Segmented
            label="Housing"
            value={owns ? "own" : "rent"}
            options={[
              { value: "rent", label: "Rent" },
              { value: "own", label: "Own" },
            ]}
            onChange={(next) => setHome({ own: next === "own" })}
          />
          <SelectField
            label="Home size"
            value={settings.bedrooms === null ? "auto" : String(settings.bedrooms)}
            options={[
              { value: "auto", label: `Fit to household (${BEDROOMS[autoBedrooms].toLowerCase()})` },
              ...BEDROOMS.map((label, i) => ({ value: String(i), label })),
            ]}
            onChange={(v) => set({ bedrooms: v === "auto" ? null : Number(v) })}
          />
          {owns && <span className="hint">Sets the rent the maps below use for other places.</span>}
        </div>
        <div className="field homefield">
          <SelectField
            label="Health insurance"
            value={settings.coverage ?? "auto"}
            options={COVERAGE.map((o) =>
              o.value === "auto"
                ? { ...o, label: `Automatic (${cov.auto ? (cov.kind === "employer" ? "through work" : "marketplace") : "from premiums in pay"})` }
                : o,
            )}
            onChange={(coverage) => set({ coverage })}
          />
          <span className="hint">{coverageHint}</span>
          {youngChildren && (
            <>
              <Checkbox
                label="Someone at home provides childcare"
                checked={settings.childcareNeeded === false}
                onChange={(athome) => set({ childcareNeeded: !athome })}
              />
              <span className="hint">
                {settings.childcareNeeded === false
                  ? "No paid childcare counted."
                  : "Counts full-time paid care for each child under 13, as if every adult works."}
              </span>
            </>
          )}
        </div>
      </div>

      {owns && (
        <div className="owncontrols">
          <OptionalMoney
            label="Home value"
            value={settings.home.value}
            onChange={(value) => setHome({ value: value === 0 ? null : value })}
            placeholder={`${Math.round(property.typicalValue).toLocaleString("en-US")}${property.capped ? "+" : ""}`}
            hint={
              !property.valueIsYours
                ? `Empty uses the typical owner's home ${place ? "here" : `in ${stateName}`}, ${usd(property.typicalValue)}${property.capped ? " or more" : ""}.`
                : `Property tax is ${property.ratePct.toFixed(2)}% of this, about ${usd(property.monthly * 12)} a year.`
            }
          />
          <OptionalMoney
            label="Mortgage payment"
            value={settings.home.payment}
            onChange={(payment) => setHome({ payment })}
            placeholder="Optional"
            after="a month"
            hint={settings.home.payment === 0 ? "Paid off." : "Enter 0 if it's paid off."}
          />
          <div className="field">
            <Checkbox
              label="Payment includes property tax and insurance"
              checked={settings.home.escrow}
              onChange={(escrow) => setHome({ escrow })}
            />
            <span className="hint">
              {settings.home.escrow && !(settings.home.payment && settings.home.payment > 0)
                ? "Applies once you enter a payment."
                : "Most lenders collect these in an escrow account with each payment."}
            </span>
          </div>
        </div>
      )}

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
            {yourOwn > 0
              ? `${usd(budget.linesTotal)} estimated, ${usd(yourOwn)} your own`
              : `For ${budget.householdSize} ${budget.householdSize === 1 ? "person" : "people"}, ${level.label.toLowerCase()}`}
          </span>
        </div>
        <div className="card tile hero">
          <span className="label">
            {owns && budget.mortgage === null ? "Left over before your mortgage" : "Left over a month"}
          </span>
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
              {section.part === 0 && owns && (
                <tr className="mortgage">
                  <td className="key">
                    Mortgage payment
                    <span className="basis">
                      {budget.mortgage === null
                        ? "Not counted yet. Enter your payment above"
                        : budget.mortgage === 0
                          ? "Paid off"
                          : property.escrowed
                            ? "Your payment, with property tax and insurance"
                            : "Your payment"}
                    </span>
                  </td>
                  <td className="num muted" />
                  <td className="num">{budget.mortgage === null ? "" : usd(budget.mortgage)}</td>
                  <td className="reset" />
                </tr>
              )}
              {section.keys
                .filter((key) => (owns ? !RENTER_ONLY.has(key) : !OWNER_ONLY.has(key)))
                .map((key) => (
                  <LineRow
                    key={key}
                    line={byKey.get(key)!}
                    locked={key === "propertyTax" && property.escrowed}
                    onOverride={setOverride}
                  />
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
                  <button
                    type="button"
                    className="linkbtn"
                    onClick={() => {
                      // Only the overrides on screen: ones kept for the other housing mode stay.
                      const overrides = { ...settings.overrides };
                      for (const l of budget.lines) if (l.overridden) delete overrides[l.key];
                      set({ overrides });
                    }}
                  >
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
          already out of take-home pay, so they are not counted again here. The health insurance
          line is only for a plan you buy yourself.
        </li>
        <li>
          Rent is HUD&apos;s fair market rent for fiscal {col.rent.fiscalYear}, which includes
          utilities other than phone and internet and sits a little below the middle of the market
          (the 40th percentile of what recent movers pay). If you own, switch Housing to Own: rent
          drops to utilities and your mortgage, property tax and upkeep come in. The map and the
          state comparison still price every place as renting, since your home doesn&apos;t move with you.
        </li>
        <li>
          Other lines start from what U.S. households of your size spent in {col.spending.year}{" "}
          (BLS Consumer Expenditure Survey), brought to {formatMonth(col.priceMonth)} prices and
          adjusted by the price level of {place ? "your metro area, or your state outside metro areas" : "your state"}{" "}
          (BEA). Car costs use national spending, which runs low for rural areas where people drive
          more.
        </li>
        <li>
          Includes about {usd(budget.salesTax)} a month of sales tax, at{" "}
          {place ? `${place.zip}'s combined rate of` : `${stateName}'s average combined rate of`}{" "}
          {budget.salesRates.general}%
          {budget.salesRates.grocery !== budget.salesRates.general
            ? ` (${budget.salesRates.grocery}% on groceries)`
            : ""}
          , on the taxable part of groceries, eating out, household goods, clothing, entertainment
          and car purchases.
          {place && place.localTaxes.length > 0 && place.state === profile.state
            ? " Take-home above includes this ZIP's local income tax."
            : ""}
        </li>
      </ul>
    </section>
  );
}

function formatMonth(month: string): string {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString("en-US", { month: "long", year: "numeric", timeZone: "UTC" });
}
