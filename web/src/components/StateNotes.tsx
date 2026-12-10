"use client";

import type { Bundle } from "@engine";

type State = Bundle["states"][string];

const GROUP_NAMES: Record<string, string> = {
  brackets: "tax brackets",
  standardDeduction: "standard deduction",
  personalExemption: "exemptions",
};

/** What the numbers for this state do not capture, and how fresh its data is. */
export function StateNotes({
  state,
  taxYear,
  local,
  localNotes,
  zipState,
}: {
  state: State;
  taxYear: number;
  /** Local income taxes the calculation included, for the ZIP code in use. */
  local: { name: string }[];
  /** What to know about this state's local taxes, from the data. */
  localNotes: string[];
  /** The state of the budget's ZIP code, or null when no ZIP is in use. */
  zipState: { code: string; name: string } | null;
}) {
  const notes: string[] = [];
  const { rules, incomeTax } = state;

  if (local.length > 0) {
    notes.push(`Includes local income tax for your ZIP code: ${local.map((l) => l.name).join(", ")}.`);
  } else if (rules.hasLocalIncomeTaxes) {
    const where = "Local income taxes (city, county or school district) apply in parts of the state.";
    if (zipState?.code === state.jurisdiction) {
      notes.push(`${where} Your ZIP code has none.`);
    } else if (zipState) {
      notes.push(
        `${where} Your budget's ZIP code is in ${zipState.name}, so no local income tax for ${state.name} is included.`,
      );
    } else {
      notes.push(`${where} Enter a ZIP code in the budget to include yours.`);
    }
  }
  notes.push(...localNotes);
  if (state.payrollTaxes) {
    const choice = state.payrollTaxes.programs.some((p) => p.employerChoice);
    notes.push(
      `Includes the employee share of ${state.payrollTaxes.programs.map((p) => p.name).join(", ")}.` +
        (choice ? " Where your employer decides how much you pay, the most it can be is used." : ""),
    );
  } else if (rules.hasStatePayrollTax) {
    notes.push("State payroll taxes such as disability or paid leave contributions are not included.");
  }

  if (incomeTax.type === "bracketed") {
    const groups = {
      brackets: incomeTax.brackets,
      standardDeduction: incomeTax.standardDeduction,
      personalExemption: incomeTax.personalExemption,
    };
    const stale = Object.entries(groups)
      .filter(([, g]) => g?.valuesTaxYear !== undefined && g.valuesTaxYear !== taxYear)
      .map(([key, g]) => `${GROUP_NAMES[key]} (${g!.valuesTaxYear})`);
    if (stale.length > 0) {
      notes.push(
        `${state.name} has not published all of its ${taxYear} figures yet. Using earlier ones for: ${stale.join(", ")}.`,
      );
    }
    const unconfirmed = Object.entries(groups)
      .filter(([, g]) => g && g.confidence !== "primary")
      .map(([key]) => GROUP_NAMES[key]);
    if (unconfirmed.length > 0) {
      notes.push(
        `Not yet checked against ${state.name}'s own publications: ${unconfirmed.join(", ")}.`,
      );
    }
  }

  const all = [...notes, ...rules.notes];
  if (all.length === 0) return null;

  return (
    <section className="card">
      <h2>What to know about {state.name}</h2>
      <p className="sub">Things that affect what you owe that these numbers leave out or simplify.</p>
      <ul className="notes">
        {all.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>
    </section>
  );
}
