// Views built on top of calculate(): pay periods, raise scenarios, marginal
// rate, the same profile in every state, and the tax-versus-income curve.

import { calculate } from "./calculate.ts";
import { hoursPerYear, weeksPerYear } from "./income.ts";
import type { Breakdown, Bundle, Profile } from "./types.ts";

export interface Periods {
  hourly: number;
  daily: number;
  weekly: number;
  biweekly: number;
  semimonthly: number;
  monthly: number;
  quarterly: number;
  yearly: number;
}

/**
 * Spreads a yearly amount over each pay period. Hourly, daily and weekly use
 * the hours and weeks actually worked. The rest divide the calendar year.
 */
export function perPeriod(yearly: number, profile: Profile, daysPerWeek = 5): Periods {
  const weeks = weeksPerYear(profile.income);
  const hours = hoursPerYear(profile.income);
  return {
    hourly: hours > 0 ? yearly / hours : 0,
    daily: weeks > 0 ? yearly / (weeks * daysPerWeek) : 0,
    weekly: weeks > 0 ? yearly / weeks : 0,
    biweekly: yearly / 26,
    semimonthly: yearly / 24,
    monthly: yearly / 12,
    quarterly: yearly / 4,
    yearly,
  };
}

export interface PayChange {
  /** Positive for a raise, negative for a cut. A percent of 5 means 5%. */
  amount: number;
  unit: "dollars" | "percent";
  /** Whether a dollar amount is per year or per hour. Ignored for percent. */
  per: "year" | "hour";
}

/** The same profile with base pay raised or lowered. Bonus is left alone. */
export function applyChange(profile: Profile, change: PayChange): Profile {
  const { income } = profile;
  if (income.kind === "salary") {
    const delta =
      change.unit === "percent"
        ? (income.annual * change.amount) / 100
        : change.per === "hour"
          ? change.amount * hoursPerYear(income)
          : change.amount;
    return { ...profile, income: { ...income, annual: Math.max(0, income.annual + delta) } };
  }
  // For hourly pay a yearly dollar change is spread over paid hours, with
  // overtime hours weighted by their multiplier.
  const paidHours =
    (income.hoursPerWeek +
      (income.overtimeHoursPerWeek ?? 0) * (income.overtimeMultiplier ?? 1.5)) *
    income.weeksPerYear;
  const delta =
    change.unit === "percent"
      ? (income.rate * change.amount) / 100
      : change.per === "hour"
        ? change.amount
        : paidHours > 0
          ? change.amount / paidHours
          : 0;
  return { ...profile, income: { ...income, rate: Math.max(0, income.rate + delta) } };
}

/**
 * Share of the next dollars of pay that goes to tax, across federal, payroll
 * and state. Measured by adding `step` dollars of pay, so it reflects
 * phase-outs and credits as well as brackets.
 */
export function marginalRate(profile: Profile, data: Bundle, step = 100, local: string[] = []): number {
  const base = calculate(profile, data, local).totals.tax;
  const bumped = calculate({ ...profile, bonus: profile.bonus + step }, data, local).totals.tax;
  return (bumped - base) / step;
}

export interface StateComparison {
  code: string;
  name: string;
  stateTax: number;
  /** Local income tax counted in totalTax: the ZIP's in the profile's own state, none elsewhere. */
  localTax: number;
  /** True for the profile's own state when ZIP local taxes were given, so localTax is counted. */
  includesLocal: boolean;
  totalTax: number;
  /** Household gross pay, for tax as a share of gross. */
  grossTotal: number;
  takeHome: number;
  /** Take-home here minus take-home in the profile's own state. */
  takeHomeDifference: number;
  hasLocalIncomeTaxes: boolean;
  hasStatePayrollTax: boolean;
  /** The full calculation for this state, for explaining the difference line by line. */
  breakdown: Breakdown;
}

/**
 * The same profile run through every state, sorted by take-home, highest first.
 * `local` is the home ZIP's local tax keys. They, and the profile's work ZIP keys, apply
 * only in the profile's own state, so that row matches the main calculation. Other states
 * leave local income tax out, since it depends on where in the state you'd live, unless
 * `elsewhere` gives a ZIP's local tax keys for that state (living and working there).
 */
export function compareStates(
  profile: Profile,
  data: Bundle,
  local: string[] = [],
  elsewhere: Record<string, string[]> = {},
): StateComparison[] {
  const { workLocalTaxes: _work, ...portable } = profile;
  const run = (code: string) =>
    code === profile.state
      ? calculate(profile, data, local)
      : calculate({ ...portable, state: code }, data, elsewhere[code] ?? []);
  const home = run(profile.state).totals.takeHome;
  return Object.keys(data.states)
    .map((code) => {
      const b = run(code);
      return {
        code,
        name: b.state.name,
        stateTax: b.state.tax,
        localTax: b.local.total,
        includesLocal:
          code === profile.state
            ? local.length > 0 || (profile.workLocalTaxes?.length ?? 0) > 0
            : (elsewhere[code]?.length ?? 0) > 0,
        totalTax: b.totals.tax,
        grossTotal: b.gross.total,
        takeHome: b.totals.takeHome,
        takeHomeDifference: Math.round((b.totals.takeHome - home) * 100) / 100,
        hasLocalIncomeTaxes: b.state.hasLocalIncomeTaxes,
        hasStatePayrollTax: b.state.hasStatePayrollTax,
        breakdown: b,
      };
    })
    .sort((a, b) => b.takeHome - a.takeHome || a.code.localeCompare(b.code));
}

export interface DifferenceLine {
  key: string;
  label: string;
  kind: "federal" | "fica" | "state" | "local" | "statePayroll" | "contributions";
  /** What the line costs in the base calculation and in the other one. */
  base: number;
  other: number;
  /** Effect on take-home of moving from base to other: positive means more take-home there. */
  effect: number;
}

/**
 * Every tax and deduction from pay, side by side for two calculations of the same pay
 * (two states, usually). The effects add up exactly to the difference in take-home, so
 * each line is a reason the take-home differs. Lines that are zero in both are left out.
 */
export function differenceLines(base: Breakdown, other: Breakdown): DifferenceLine[] {
  const lines: DifferenceLine[] = [];
  const add = (key: string, label: string, kind: DifferenceLine["kind"], a: number, b: number) => {
    if (Math.abs(a) < 0.005 && Math.abs(b) < 0.005) return;
    lines.push({ key, label, kind, base: a, other: b, effect: a - b });
  };
  // Gross pay is the same in both, so only what comes out of it can differ.
  const grossGap = other.gross.total - base.gross.total;
  if (Math.abs(grossGap) >= 0.005) {
    lines.push({ key: "gross", label: "Gross pay", kind: "contributions", base: base.gross.total, other: other.gross.total, effect: grossGap });
  }
  add("federal", "Federal income tax", "federal", base.federal.tax, other.federal.tax);
  add("socialSecurity", "Social Security", "fica", base.fica.socialSecurity, other.fica.socialSecurity);
  add("medicare", "Medicare", "fica", base.fica.medicare + base.fica.additionalMedicare, other.fica.medicare + other.fica.additionalMedicare);
  add("state", "State income tax", "state", base.state.tax, other.state.tax);
  const byName = <T extends { name: string; tax: number }>(items: T[]) => {
    const m = new Map<string, number>();
    for (const i of items) m.set(i.name, (m.get(i.name) ?? 0) + i.tax);
    return m;
  };
  const named = (prefix: string, kind: DifferenceLine["kind"], a: Map<string, number>, b: Map<string, number>, state: (side: "a" | "b") => string) => {
    for (const name of new Set([...a.keys(), ...b.keys()])) {
      const label = a.has(name) && b.has(name) ? name : `${name} (${state(a.has(name) ? "a" : "b")})`;
      add(`${prefix}:${name}`, label, kind, a.get(name) ?? 0, b.get(name) ?? 0);
    }
  };
  const code = (side: "a" | "b") => (side === "a" ? base.state.code : other.state.code);
  named("local", "local", byName(base.local.items), byName(other.local.items), code);
  named("payroll", "statePayroll", byName(base.statePayroll.items), byName(other.statePayroll.items), code);
  add("contributions", "Retirement, health and benefit contributions", "contributions", base.totals.employeeContributions, other.totals.employeeContributions);
  return lines;
}

export interface StateTaxStep {
  key: string;
  label: string;
  amount: number;
  /** How the step combines: the starting income, a subtraction, an addition, or a subtotal. */
  op: "start" | "minus" | "plus" | "equals";
}

/**
 * How a state's income tax was figured, from the income it starts from to the tax owed,
 * with every step that isn't zero. For a state with no income tax, an empty list.
 */
export function stateTaxSteps(b: Breakdown, data?: Bundle): StateTaxStep[] {
  const s = b.state;
  if (!s.hasIncomeTax) return [];
  const tax = data?.states[s.code]?.incomeTax;
  const startingPoint = tax && tax.type !== "none" ? tax.startingPoint : undefined;
  const steps: StateTaxStep[] = [{ key: "agi", label: "Income the state starts from", amount: s.agi, op: "start" }];
  const minus = (key: string, label: string, amount: number) => {
    if (Math.abs(amount) >= 0.005) steps.push({ key, label, amount, op: "minus" });
  };
  minus("standard", "Standard deduction", s.standardDeduction);
  minus("exemptions", "Personal and dependent exemptions", s.exemptionDeduction);
  minus("medical", "Medical expense deduction", s.medicalDeduction);
  minus("payroll", "Social Security and Medicare deduction", s.payrollTaxDeduction);
  minus("federalTax", "Federal income tax deduction", s.federalTaxDeduction);
  // Anything else the state takes off (or adds back) between its starting income and taxable income.
  const listed = steps.slice(1).reduce((sum, x) => sum + x.amount, 0);
  const other = s.agi - listed - s.taxableIncome;
  if (other >= 0.5) {
    minus(
      "otherDeductions",
      startingPoint === "federal_taxable_income"
        ? "Federal deductions carried over (the state starts from federal taxable income)"
        : "Other deductions",
      other,
    );
  }
  if (other <= -0.5) steps.push({ key: "addBack", label: "Amounts added back", amount: -other, op: "plus" });
  steps.push({ key: "taxable", label: "Taxable income", amount: s.taxableIncome, op: "equals" });
  steps.push({ key: "brackets", label: "Tax from the brackets", amount: s.bracketTax, op: "start" });
  if (Math.abs(s.surtax) >= 0.005) steps.push({ key: "surtax", label: "Surtax", amount: s.surtax, op: "plus" });
  if (Math.abs(s.adjustments) >= 0.005) {
    steps.push({ key: "adjustments", label: "Income-based adjustments (such as recapture)", amount: s.adjustments, op: s.adjustments > 0 ? "plus" : "minus" });
  }
  minus("childCredits", "Credits for children", s.childCredits);
  minus("eitc", "Earned income credit", s.earnedIncomeCredit);
  minus("otherCredits", "Exemption and other credits", s.credits - s.childCredits - s.earnedIncomeCredit);
  steps.push({ key: "tax", label: "State income tax", amount: s.tax, op: "equals" });
  return steps;
}

/** The profile with base pay set so that base pay for the year equals `basePay`. */
export function withBasePay(profile: Profile, basePay: number): Profile {
  const { income } = profile;
  if (income.kind === "salary") return { ...profile, income: { ...income, annual: basePay } };
  const paidHours =
    (income.hoursPerWeek +
      (income.overtimeHoursPerWeek ?? 0) * (income.overtimeMultiplier ?? 1.5)) *
    income.weeksPerYear;
  return { ...profile, income: { ...income, rate: paidHours > 0 ? basePay / paidHours : 0 } };
}

export interface CurvePoint {
  gross: number;
  federal: number;
  fica: number;
  state: number;
  totalTax: number;
  takeHome: number;
}

/**
 * Tax at evenly spaced incomes from 0 to `maxBasePay`, holding everything else
 * in the profile fixed. Percent contributions scale with pay.
 */
export function taxCurve(
  profile: Profile,
  data: Bundle,
  maxBasePay: number,
  points = 200,
  local: string[] = [],
): CurvePoint[] {
  return Array.from({ length: points + 1 }, (_, i) => {
    const b: Breakdown = calculate(withBasePay(profile, (maxBasePay * i) / points), data, local);
    return {
      gross: b.gross.total,
      federal: b.federal.tax,
      fica: b.fica.total,
      // State and local income tax, with state payroll programs.
      state: b.state.tax + b.local.total + b.statePayroll.total,
      totalTax: b.totals.tax,
      takeHome: b.totals.takeHome,
    };
  });
}
