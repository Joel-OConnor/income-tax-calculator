import type { LocalTax } from "../../dataset/schema.ts";
import type { Breakdown, Bundle, Profile } from "./types.ts";

type State = Bundle["states"][string];

export interface LocalInput {
  profile: Profile;
  /** Gross pay less cafeteria-plan deductions, 401(k) deferrals included. */
  ficaWages: number;
  /** Federal wages: `ficaWages` less traditional 401(k) deferrals. */
  federalWages: number;
  state: Breakdown["state"];
}

/** Filer, spouse and every dependent: the count per-exemption amounts multiply. */
function exemptions(profile: Profile): number {
  return (profile.filingStatus === "mfj" ? 2 : 1) + profile.dependents.children + profile.dependents.other;
}

/** One local tax for a year, following the steps in LocalTax's schema comment. */
export function localTaxAmount(tax: LocalTax, input: LocalInput): number {
  const status = input.profile.filingStatus;
  let base =
    tax.base === "wages"
      ? input.ficaWages
      : tax.base === "federalWages"
        ? input.federalWages
        : tax.base === "stateTaxableIncome"
          ? input.state.taxableIncome
          : tax.base === "stateAgi"
            ? input.state.agi
            : input.state.taxBeforeRefundable;
  if (tax.wageCap !== undefined) base = Math.min(base, tax.wageCap);
  if (tax.exemption) base = Math.max(0, base - tax.exemption * exemptions(input.profile));
  if (base <= 0) return 0;
  if (tax.minBase && base < tax.minBase[status]) return 0;
  if (tax.flat) return tax.flat[status];
  if (tax.rate !== undefined) return tax.rate * Math.max(0, base - (tax.threshold?.[status] ?? 0));
  const brackets = tax.brackets![status];
  if (tax.wholeIncome) {
    const bracket = [...brackets].reverse().find(([from]) => base > from) ?? brackets[0];
    return bracket[1] * base;
  }
  let total = 0;
  for (let i = 0; i < brackets.length; i++) {
    const [from, rate] = brackets[i];
    const to = brackets[i + 1]?.[0] ?? Infinity;
    if (base <= from) break;
    total += (Math.min(base, to) - from) * rate;
  }
  return total;
}

/** Every local tax a resident of the given keys pays. Unknown keys are skipped. */
export function localTaxes(keys: string[], data: Bundle, input: LocalInput): Breakdown["local"] {
  const items = [];
  for (const key of keys) {
    const tax = data.localTaxes?.values[key];
    if (!tax || tax.state !== input.state.code) continue;
    items.push({ key, name: tax.name, level: tax.level, tax: localTaxAmount(tax, input) });
  }
  return { items, total: items.reduce((a, b) => a + b.tax, 0) };
}

/** Employee contributions to state programs such as disability insurance and paid leave. */
export function statePayrollTaxes(
  state: State,
  wages: { fica: number; federal: number },
  weeks = 52,
): Breakdown["statePayroll"] {
  const items = (state.payrollTaxes?.programs ?? []).map((p) => {
    const base = Math.min(wages[p.wages], p.wageBase ?? Infinity);
    let tax = base * p.rate;
    if (p.weeklyMax !== undefined) tax = Math.min(tax, p.weeklyMax * weeks);
    if (p.annualMax !== undefined) tax = Math.min(tax, p.annualMax);
    return { name: p.name, tax, employerChoice: p.employerChoice };
  });
  return { items, total: items.reduce((a, b) => a + b.tax, 0) };
}
