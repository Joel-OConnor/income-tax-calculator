"use client";

import type { Breakdown } from "@engine";
import { pct, signedUsd, usd } from "@/lib/format";

interface Props {
  base: Breakdown;
  scenario: Breakdown;
  baseMarginal: number;
  hasChange: boolean;
  /** The ZIP code's place ("Brooklyn, NY"), or the state's name without one. */
  where: string;
  /** Whether a ZIP code in the state is in use, so local tax could be counted. */
  hasZip: boolean;
}

/** "$1,200", or "$1,200 back" for a credit paid out. */
const owed = (n: number) => (Math.round(n) < 0 ? `${usd(-n)} back` : usd(n));

/** One sentence that sums up the year's tax, the way a person would say it. */
export function headline(b: Breakdown, where: string, hasZip = true): string {
  const gross = b.gross.total;
  const total = b.totals.tax;
  const income = b.federal.tax + b.state.tax + b.local.total;
  const parts = [
    `federal income ${owed(b.federal.tax)}`,
    `state ${owed(b.state.tax)}`,
    ...(b.local.total !== 0 || b.state.hasLocalIncomeTaxes
      ? [hasZip || b.local.total !== 0 ? `local ${owed(b.local.total)}` : "local not counted (no ZIP code)"]
      : []),
    `Social Security and Medicare ${usd(b.fica.total)}`,
    ...(b.statePayroll.total > 0 ? [`state payroll programs ${usd(b.statePayroll.total)}`] : []),
  ];
  const start =
    Math.round(total) < 0
      ? `In ${b.taxYear} in ${where}, credits pay you ${usd(-total)} more than you owe in tax: ${parts.join(", ")}.`
      : `In ${b.taxYear} in ${where} you'll pay ${usd(total)} in tax: ${parts.join(", ")}.`;
  if (gross <= 0) return start;
  const share =
    Math.round(total) < 0
      ? ` That adds ${pct(-total / gross)} to your gross pay`
      : ` That's ${pct(total / gross)} of your gross pay`;
  const incomeShare =
    Math.round(income) < 0 ? `income tax alone pays you back ${pct(-income / gross)}` : `income tax alone is ${pct(income / gross)}`;
  return `${start}${share}; ${incomeShare}.`;
}

export function Summary({ base, scenario, baseMarginal, hasChange, where, hasZip }: Props) {
  const grossChange = scenario.gross.total - base.gross.total;
  const netChange = scenario.totals.takeHome - base.totals.takeHome;
  const kept = grossChange !== 0 ? netChange / grossChange : 0;
  const raise = grossChange >= 0;

  return (
    <>
      <p className="headline">{headline(base, where, hasZip)}</p>
      <section className="summary" aria-label="Summary">
        <div className="card tile hero">
          <span className="label">Take-home pay a year</span>
          <span className="value">{usd(base.totals.takeHome)}</span>
          <span className="delta">
            {usd(base.totals.takeHome / 12)} a month, from {usd(base.gross.total)}{" "}
            {base.gross.spouse > 0 ? "household gross" : "gross"}
          </span>
        </div>
        <div className="card tile">
          <span className="label">Total tax</span>
          {Math.round(base.totals.tax) < 0 ? (
            <>
              <span className="value up">+{usd(-base.totals.tax)}</span>
              <span className="delta">Credits pay you more than you owe</span>
            </>
          ) : (
            <>
              <span className="value">{usd(base.totals.tax)}</span>
              <span className="delta">{pct(base.totals.effectiveRate)} of gross pay</span>
            </>
          )}
        </div>
        <div className="card tile">
          <span className="label">Tax on your next dollar</span>
          <span className="value">{pct(baseMarginal)}</span>
          <span className="delta">Federal, payroll, state and local combined</span>
        </div>
        <div className="card tile">
          <span className="label">Saved and spent before pay</span>
          <span className="value">{usd(base.totals.employeeContributions)}</span>
          <span className="delta">Retirement, health and benefits</span>
        </div>
        <div className="card tile">
          <span className="label">Total compensation</span>
          <span className="value">{usd(base.totals.totalCompensation)}</span>
          <span className="delta">
            {usd(base.totals.totalCompensation - base.gross.total)} from your employer
          </span>
        </div>
      </section>

      {hasChange && grossChange !== 0 && (
        <p className="callout">
          With the {raise ? "raise" : "cut"}, gross pay goes {raise ? "up" : "down"} by{" "}
          <strong>{usd(Math.abs(grossChange))}</strong> and take-home changes by{" "}
          <strong>{signedUsd(netChange)}</strong> a year ({signedUsd(netChange / 12)} a month). You{" "}
          {raise ? "keep" : "lose"} <strong>{pct(kept, 0)}</strong> of each dollar
          {raise ? " of the raise" : " cut"}.
        </p>
      )}

      {base.warnings.length > 0 && (
        <div className="warnings" role="status">
          {base.warnings.map((warning) => (
            <p key={warning}>{warning}</p>
          ))}
        </div>
      )}
    </>
  );
}
