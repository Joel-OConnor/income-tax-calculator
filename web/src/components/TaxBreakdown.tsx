"use client";

import { useState } from "react";
import type { BracketSlice, Breakdown } from "@engine";
import { pct, rate, signedUsd, usd } from "@/lib/format";

interface Props {
  base: Breakdown;
  scenario: Breakdown;
  hasChange: boolean;
}

interface Part {
  key: string;
  label: string;
  color: string;
  /** Text color for a share printed inside the block. */
  ink: string;
  value: (b: Breakdown) => number;
}

const stateAndLocal = (b: Breakdown) => b.state.tax + b.local.total + b.statePayroll.total;
/** Refundable credits paid out beyond the tax they cancel, federal and state. */
const creditsPaid = (b: Breakdown) => Math.max(0, -b.federal.tax) + Math.max(0, -stateAndLocal(b));

// Order and colors are fixed, so a part keeps its color whatever the amounts are.
const PARTS: Part[] = [
  { key: "federal", label: "Federal income tax", color: "var(--series-1)", ink: "var(--on-series-1)", value: (b) => Math.max(0, b.federal.tax) },
  {
    key: "state",
    label: "State and local tax",
    color: "var(--series-2)",
    ink: "var(--on-series-2)",
    value: (b) => Math.max(0, stateAndLocal(b)),
  },
  { key: "payroll", label: "Social Security and Medicare", color: "var(--series-3)", ink: "var(--on-series-3)", value: (b) => b.fica.total },
  { key: "saved", label: "Retirement, health and benefits", color: "var(--series-4)", ink: "var(--on-series-4)", value: (b) => b.totals.employeeContributions },
  // Take-home from pay: the part of gross left after tax and contributions. Credits paid out come on top.
  { key: "home", label: "Take-home", color: "var(--series-neutral)", ink: "var(--ink)", value: (b) => Math.max(0, b.totals.takeHome - creditsPaid(b)) },
  { key: "credits", label: "Credits paid to you", color: "var(--series-5)", ink: "var(--on-series-5)", value: creditsPaid },
];

function DollarBar({ label, breakdown }: { label: string; breakdown: Breakdown }) {
  const [hover, setHover] = useState<number | null>(null);
  const values = PARTS.map((p) => p.value(breakdown));
  // Shares are of gross pay. Credits paid out make the bar run past it.
  const gross = breakdown.gross.total;
  const total = values.reduce((a, b) => a + b, 0);
  if (total <= 0 || gross <= 0) return null;
  const share = (i: number) => (PARTS[i].key === "credits" ? "+" : "") + pct(values[i] / gross, 0);

  // Where each block starts, as a share of the bar, for placing the tooltip.
  const starts = values.map((_, i) => values.slice(0, i).reduce((a, b) => a + b, 0) / total);
  const summary = PARTS.filter((_, i) => values[i] > 0)
    .map((p) => `${p.label} ${usd(values[PARTS.indexOf(p)])}, ${share(PARTS.indexOf(p))}`)
    .join("; ");

  return (
    <div className="barrow">
      <span>{label}</span>
      <div className="segbar" role="img" aria-label={`${label}: ${summary}`}>
        {PARTS.map((part, i) => {
          const width = values[i] / total;
          if (width <= 0) return null;
          return (
            <button
              key={part.key}
              type="button"
              className="seg"
              style={{ flex: `${width} 1 0`, background: part.color, color: part.ink }}
              aria-label={`${part.label}: ${usd(values[i])}, ${share(i)} of gross`}
              onPointerEnter={() => setHover(i)}
              onPointerLeave={() => setHover(null)}
              onFocus={() => setHover(i)}
              onBlur={() => setHover(null)}
            >
              {/* A share is printed only where the block is wide enough to hold it. */}
              {width >= 0.07 ? share(i) : ""}
            </button>
          );
        })}
        {hover !== null && (
          <div
            className="tip"
            style={{ left: `${Math.min(92, Math.max(8, (starts[hover] + values[hover] / total / 2) * 100))}%` }}
          >
            <strong>
              {PARTS[hover].key === "credits" ? "+" : ""}
              {usd(values[hover])}
            </strong>
            {PARTS[hover].label}, {PARTS[hover].key === "credits" ? `${pct(values[hover] / gross)} on top of gross` : `${pct(values[hover] / gross)} of gross`}
          </div>
        )}
      </div>
    </div>
  );
}

interface Line {
  label: string;
  color?: string;
  value: (b: Breakdown) => number;
  total?: boolean;
}

const LINES: Line[] = [
  { label: "Gross pay", value: (b) => b.gross.total, total: true },
  { label: "Of which tips", value: (b) => b.gross.tips },
  { label: "Of which your spouse's pay", value: (b) => b.gross.spouse },
  { label: "Federal income tax", color: "var(--series-1)", value: (b) => b.federal.tax },
  { label: "State income tax", color: "var(--series-2)", value: (b) => b.state.tax },
  { label: "Local income tax", color: "var(--series-2)", value: (b) => b.local.total },
  { label: "State disability, paid leave and similar", color: "var(--series-2)", value: (b) => b.statePayroll.total },
  { label: "Social Security", color: "var(--series-3)", value: (b) => b.fica.socialSecurity },
  { label: "Medicare", color: "var(--series-3)", value: (b) => b.fica.medicare + b.fica.additionalMedicare },
  { label: "Traditional 401k", color: "var(--series-4)", value: (b) => b.contributions.traditional401k },
  { label: "Roth 401k", color: "var(--series-4)", value: (b) => b.contributions.roth401k },
  { label: "Traditional IRA", color: "var(--series-4)", value: (b) => b.contributions.traditionalIra },
  { label: "Roth IRA", color: "var(--series-4)", value: (b) => b.contributions.rothIra },
  { label: "HSA", color: "var(--series-4)", value: (b) => b.contributions.hsa },
  { label: "Health insurance premiums", color: "var(--series-4)", value: (b) => b.contributions.healthPremiums },
  { label: "Health FSA", color: "var(--series-4)", value: (b) => b.contributions.fsa },
  { label: "Commuter benefits", color: "var(--series-4)", value: (b) => b.contributions.commuter },
  { label: "Take-home", color: "var(--series-neutral)", value: (b) => b.totals.takeHome, total: true },
];

function BracketTable({ title, slices, note }: { title: string; slices: BracketSlice[]; note?: string }) {
  return (
    <div>
      <h3>{title}</h3>
      {slices.length === 0 ? (
        <p className="secondary">{note ?? "No income tax on wages."}</p>
      ) : (
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th className="num">Rate</th>
                <th>Taxable income in bracket</th>
                <th className="num">Your income here</th>
                <th className="num">Tax</th>
              </tr>
            </thead>
            <tbody>
              {slices.map((s) => (
                <tr key={s.from} className={s.income === 0 ? "zero" : undefined}>
                  <td className="num">{rate(s.rate)}</td>
                  <td className="key">
                    {s.to === null ? `Over ${usd(s.from)}` : `${usd(s.from)} to ${usd(s.to)}`}
                  </td>
                  <td className="num">{usd(s.income)}</td>
                  <td className="num">{usd(s.tax)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {note && slices.length > 0 && (
        <p className="hint" style={{ marginTop: 8 }}>
          {note}
        </p>
      )}
    </div>
  );
}

/** "7.3% of gross", or for a tax that credits turned negative, "credits pay back 7.3% of gross". */
const shareOfGross = (tax: number, gross: number) => {
  const share = gross > 0 ? tax / gross : 0;
  return Math.round(tax) < 0 ? `credits pay back ${pct(-share)} of gross` : `${pct(share)} of gross`;
};

export function TaxBreakdown({ base, scenario, hasChange }: Props) {
  const gross = base.gross.total;
  const stateExtras = [
    base.state.federalTaxDeduction > 0 &&
      `${usd(base.state.federalTaxDeduction)} of federal income tax deducted`,
    base.state.medicalDeduction > 0 &&
      `${usd(base.state.medicalDeduction)} of health premiums deducted as medical expenses`,
    base.state.payrollTaxDeduction > 0 &&
      `${usd(base.state.payrollTaxDeduction)} of Social Security and Medicare tax deducted`,
    base.state.surtax > 0 && `${usd(base.state.surtax)} surtax`,
    base.state.adjustments > 0 && `${usd(base.state.adjustments)} added by rules for higher incomes`,
    base.state.credits - base.state.childCredits - base.state.earnedIncomeCredit > 0.005 &&
      `${usd(base.state.credits - base.state.childCredits - base.state.earnedIncomeCredit)} of credits`,
    base.state.earnedIncomeCredit > 0 && `${usd(base.state.earnedIncomeCredit)} earned income credit`,
    base.state.childCredits > 0 && `${usd(base.state.childCredits)} of credits for children`,
  ].filter(Boolean);
  const federalExtras = [
    base.federal.itemizes
      ? `${usd(base.federal.deduction)} of state and local tax itemized, which beats the ${usd(base.federal.standardDeduction)} standard deduction`
      : `${usd(base.federal.standardDeduction)} standard deduction`,
    base.federal.overtimeDeduction > 0 && `${usd(base.federal.overtimeDeduction)} overtime deduction`,
    base.federal.tipsDeduction > 0 && `${usd(base.federal.tipsDeduction)} tips deduction`,
    base.federal.seniorDeduction > 0 && `${usd(base.federal.seniorDeduction)} deduction for those 65 and older`,
    base.federal.iraDeduction > 0 && `${usd(base.federal.iraDeduction)} IRA deduction`,
    base.federal.dependentCredits > 0 && `${usd(base.federal.dependentCredits)} of credits for dependents`,
    base.federal.earnedIncomeCredit > 0 && `${usd(base.federal.earnedIncomeCredit)} earned income credit`,
  ].filter(Boolean);

  return (
    <section className="card">
      <h2>Where each dollar goes</h2>
      <p className="sub">Every dollar of gross pay, split into tax, what you set aside, and what you keep.</p>

      <div className="bars">
        <DollarBar label="Now" breakdown={base} />
        {hasChange && <DollarBar label="With change" breakdown={scenario} />}
      </div>
      <div className="legend">
        {PARTS.filter((p) => p.key !== "credits" || creditsPaid(base) > 0 || (hasChange && creditsPaid(scenario) > 0)).map((p) => (
          <span key={p.key}>
            <i className="swatch" style={{ background: p.color }} />
            {p.label}
          </span>
        ))}
      </div>

      <div className="tablewrap">
        <table>
          <thead>
            <tr>
              <th>Item</th>
              <th className="num">A year</th>
              <th className="num">Share of gross</th>
              {hasChange && (
                <>
                  <th className="num">With change</th>
                  <th className="num">Difference</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {LINES.filter((l) => l.total || l.value(base) !== 0 || l.value(scenario) !== 0).map((line) => {
              const now = line.value(base);
              const later = line.value(scenario);
              return (
                <tr key={line.label} className={line.total ? "total" : undefined}>
                  <th scope="row">
                    {line.color && <i className="swatch" style={{ background: line.color }} />}
                    {line.label}
                  </th>
                  <td className="num">{usd(now)}</td>
                  <td className="num">{gross > 0 ? pct(now / gross) : "0.0%"}</td>
                  {hasChange && (
                    <>
                      <td className="num">{usd(later)}</td>
                      <td className="num">{signedUsd(later - now)}</td>
                    </>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      <div className="split" style={{ marginTop: 20 }}>
        <BracketTable
          title={`Federal brackets (${shareOfGross(base.federal.tax, gross)}, top bracket ${rate(base.federal.marginalRate)})`}
          slices={base.federal.slices}
          note={`Taxable income ${usd(base.federal.taxableIncome)} after ${federalExtras.join(", ")}.`}
        />
        <BracketTable
          title={
            base.state.hasIncomeTax
              ? `${base.state.name} brackets (${shareOfGross(base.state.tax, gross)}, top bracket ${rate(base.state.marginalRate)})`
              : `${base.state.name}`
          }
          slices={base.state.slices}
          note={
            base.state.hasIncomeTax
              ? `Taxable income ${usd(base.state.taxableIncome)}.${stateExtras.length ? ` Also ${stateExtras.join(", ")}.` : ""}`
              : `${base.state.name} does not tax wages.`
          }
        />
      </div>
      {(base.local.items.length > 0 || base.statePayroll.items.length > 0) && (
        <p className="hint" style={{ marginTop: 12 }}>
          {base.local.items.length > 0 &&
            `Local: ${base.local.items
              .map(
                (i) =>
                  `${i.name}${i.place === "work" ? " (where you work)" : ""} ${usd(i.tax)}` +
                  (i.credit > 0 ? ` after a ${usd(i.credit)} credit for tax paid where you work` : ""),
              )
              .join(", ")}. `}
          {base.statePayroll.items.length > 0 &&
            `State programs: ${base.statePayroll.items
              .map((i) => `${i.name} ${usd(i.tax)}${i.employerChoice ? " (the most your employer can take; some pay it for you)" : ""}`)
              .join(", ")}.`}
        </p>
      )}
    </section>
  );
}
