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
  /**
   * Share of the household's pay earned at the work place: the filer's share when a
   * spouse has pay of their own. The spouse is taken to work where they live. Default 1.
   */
  workShare?: number;
}

/** Filer, spouse and every dependent: the count per-exemption amounts multiply. */
function exemptions(profile: Profile): number {
  return (profile.filingStatus === "mfj" ? 2 : 1) + profile.dependents.children + profile.dependents.other;
}

/**
 * One local tax for a year, following the steps in LocalTax's schema comment.
 * `nonresident` uses the tax's non-resident rate where it has one.
 */
export function localTaxAmount(tax: LocalTax, input: LocalInput, nonresident = false): number {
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
  const rate = nonresident ? (tax.nonresidentRate ?? tax.rate) : tax.rate;
  if (rate !== undefined) return rate * Math.max(0, base - (tax.threshold?.[status] ?? 0));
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

type LocalItem = Breakdown["local"]["items"][number];

/**
 * Every local tax for someone living in the `home` keys and working in the `work` keys
 * (a ZIP code's `localTaxes` each). With no work keys, work is home. Unknown keys and
 * keys from another state are skipped.
 *   - A residence tax (the default) is owed at home only.
 *   - A work tax is owed only where you work, at its non-resident rate when you live elsewhere.
 *   - A tax on both is owed at home on all pay, and at work at the non-resident rate.
 *   - A home tax with a credit group is reduced by the work taxes of the same group.
 * The filer's pay is earned at the work place. A spouse's pay (the rest of `workShare`)
 * is earned at home. Taxes on pay are split by that share; a flat tax is owed in full by
 * each person who works there.
 */
export function localTaxes(
  home: string[],
  data: Bundle,
  input: LocalInput,
  work: string[] = home,
): Breakdown["local"] {
  const lookup = (key: string) => {
    const tax = data.localTaxes?.values[key];
    return tax && tax.state === input.state.code ? tax : undefined;
  };
  const homeSet = new Set(home);
  const workSet = new Set(work);
  const share = Math.min(1, Math.max(0, input.workShare ?? 1));
  // The part of an amount owed on the share of pay s. A flat tax is owed whole by anyone working there.
  const part = (tax: LocalTax, amount: number, s: number) => (s <= 0 ? 0 : tax.flat ? amount : amount * s);
  const items: (LocalItem & { group?: string; limit?: number })[] = [];
  for (const key of homeSet) {
    const tax = lookup(key);
    if (!tax) continue;
    // A work tax at home is owed only on pay earned at home (a spouse's).
    const atHomeOnly = tax.situs === "work" && !workSet.has(key);
    const amount = atHomeOnly ? part(tax, localTaxAmount(tax, input), 1 - share) : localTaxAmount(tax, input);
    if (atHomeOnly && amount === 0) continue;
    const elsewhere = !workSet.has(key) && tax.creditGroup !== undefined && !atHomeOnly;
    items.push({
      key, name: tax.name, level: tax.level, tax: amount, place: "home", credit: 0,
      ...(elsewhere
        ? {
            group: tax.creditGroup,
            limit: part(tax, tax.creditLimit === "homeNonresidentRate" ? localTaxAmount(tax, input, true) : amount, share),
          }
        : {}),
    });
  }
  for (const key of workSet) {
    const tax = lookup(key);
    if (!tax || homeSet.has(key) || (tax.situs ?? "residence") === "residence") continue;
    items.push({
      key, name: tax.name, level: tax.level, tax: part(tax, localTaxAmount(tax, input, true), share), place: "work", credit: 0,
      ...(tax.creditGroup ? { group: tax.creditGroup } : {}),
    });
  }
  // Credit the home tax for what the work place's tax of the same kind took.
  for (const item of items) {
    if (item.place !== "home" || item.group === undefined) continue;
    const paid = items
      .filter((w) => w.place === "work" && w.group === item.group)
      .reduce((sum, w) => sum + w.tax, 0);
    item.credit = Math.min(paid, item.limit ?? Infinity, item.tax);
    item.tax -= item.credit;
  }
  const out = items.map(({ group: _g, limit: _l, ...rest }) => rest);
  return { items: out, total: out.reduce((a, b) => a + b.tax, 0) };
}

/** One worker's wages for the state programs, and the weeks they worked (52 if not given). */
export interface PayrollWorker {
  fica: number;
  federal: number;
  weeks?: number;
}

/**
 * Employee contributions to state programs such as disability insurance and paid leave.
 * Wage bases and caps apply to each worker, so a couple passes one entry per spouse.
 * A single wages object counts as one worker working `weeks` weeks.
 */
export function statePayrollTaxes(
  state: State,
  wages: PayrollWorker | PayrollWorker[],
  weeks = 52,
): Breakdown["statePayroll"] {
  const workers = (Array.isArray(wages) ? wages : [{ weeks, ...wages }]).filter((w) => w.fica > 0 || w.federal > 0);
  const items = (state.payrollTaxes?.programs ?? []).map((p) => {
    let tax = 0;
    for (const w of workers) {
      const base = Math.min(Math.max(0, w[p.wages]), p.wageBase ?? Infinity);
      let each = base * p.rate;
      if (p.weeklyMax !== undefined) each = Math.min(each, p.weeklyMax * (w.weeks ?? 52));
      if (p.annualMax !== undefined) each = Math.min(each, p.annualMax);
      tax += each;
    }
    return { name: p.name, tax, employerChoice: p.employerChoice };
  });
  return { items, total: items.reduce((a, b) => a + b.tax, 0) };
}
