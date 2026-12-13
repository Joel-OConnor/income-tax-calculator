import { bracketTax } from "./brackets.ts";
import { jointSpouse } from "./income.ts";
import type { Breakdown, Bundle, Profile } from "./types.ts";

export interface FederalInput {
  profile: Profile;
  federal: Bundle["federal"];
  taxYear: number;
  /** Wages subject to income tax. */
  wages: number;
  agi: number;
  iraDeduction: number;
  overtimePremium: number;
  /** Qualified tips. */
  tips: number;
  /**
   * Earned income for the refundable child tax credit: wages subject to income
   * tax (W-2 box 1), after 401k deferrals and cafeteria-plan money.
   */
  earnedIncome: number;
  /** State income tax that could be itemized. Zero to force the standard deduction. */
  stateIncomeTax: number;
}

/**
 * The earned income credit before any age test: a share of earned income up to
 * a maximum, less a share of income over a threshold. Income for the phase-out
 * is AGI, or earned income when that is greater.
 */
export function earnedIncomeCredit(
  rule: Bundle["federal"]["credits"]["earnedIncomeCredit"],
  profile: Profile,
  earnedIncome: number,
  agi: number,
): number {
  const row = rule.byChildren[Math.min(profile.dependents.children, 3)];
  const start = row.phaseOutStart[profile.filingStatus === "mfj" ? "mfj" : "other"];
  const full = Math.min(row.maxCredit, row.phaseInRate * Math.max(0, earnedIncome));
  const lost = row.phaseOutRate * Math.max(0, Math.max(agi, earnedIncome) - start);
  return Math.max(0, Math.min(full, row.maxCredit - lost));
}

/** Whether a filer with no qualifying child is within the ages the credit allows. */
export function meetsChildlessAge(profile: Profile, minAge: number, maxAge: number | null): boolean {
  return (
    profile.dependents.children > 0 ||
    (profile.age >= minAge && (maxAge === null || profile.age <= maxAge))
  );
}

export function federalTax(input: FederalInput): Breakdown["federal"] {
  const { profile, federal, agi } = input;
  const status = profile.filingStatus;
  const { incomeTax, credits, deductions } = federal;

  // Filers 65 or older, counting a spouse on a joint return when one was entered.
  const spouse = jointSpouse(profile);
  const seniors = (profile.age >= 65 ? 1 : 0) + (spouse && spouse.age >= 65 ? 1 : 0);

  const extra = incomeTax.additionalStandardDeduction;
  const standardDeduction =
    incomeTax.standardDeduction[status] +
    seniors * (status === "mfj" ? extra.married : extra.unmarried);

  const inYears = (d: { firstTaxYear: number; lastTaxYear: number }) =>
    input.taxYear >= d.firstTaxYear && input.taxYear <= d.lastTaxYear;

  // Deductions for the premium part of overtime pay and for tips. Each shrinks
  // by a fixed amount for each full $1,000 of income over the threshold.
  let overtimeDeduction = 0;
  const ot = deductions.overtime;
  if (inYears(ot)) {
    const base = Math.min(input.overtimePremium, ot.max[status]);
    const over = Math.max(0, agi - ot.phaseOutStart[status]);
    overtimeDeduction = Math.max(0, base - Math.floor(over / 1000) * ot.reductionPer1000);
  }
  let tipsDeduction = 0;
  const tp = deductions.tips;
  if (inYears(tp)) {
    const base = Math.min(input.tips, tp.max);
    const over = Math.max(0, agi - tp.phaseOutStart[status]);
    tipsDeduction = Math.max(0, base - Math.floor(over / 1000) * tp.reductionPer1000);
  }

  // The senior deduction: the same reduced amount for each person old enough.
  let seniorDeduction = 0;
  const sr = deductions.senior;
  if (inYears(sr)) {
    const count = (profile.age >= sr.minAge ? 1 : 0) + (spouse && spouse.age >= sr.minAge ? 1 : 0);
    const each = Math.max(0, sr.perPerson - sr.phaseOutRate * Math.max(0, agi - sr.phaseOutStart[status]));
    seniorDeduction = count * each;
  }

  // Itemizing is limited to state income tax, which is capped. The cap shrinks
  // at high incomes but never below a floor.
  const salt = federal.itemized.stateAndLocalTax;
  const saltCap = Math.max(
    Math.min(salt.cap[status], salt.floor),
    salt.cap[status] - salt.phaseOutRate * Math.max(0, agi - salt.phaseOutStart[status]),
  );
  const itemized = Math.min(input.stateIncomeTax, saltCap);
  const itemizes = itemized > standardDeduction;
  const deduction = itemizes ? itemized : standardDeduction;

  // Schedule 1-A deductions come after the standard or itemized deduction.
  const taxableIncome = Math.max(
    0,
    agi - deduction - overtimeDeduction - tipsDeduction - seniorDeduction,
  );
  const { tax: taxBeforeCredits, slices, marginalRate } = bracketTax(
    incomeTax.brackets[status],
    taxableIncome,
  );

  // Child tax credit and the credit for other dependents share one phase-out:
  // a fixed amount lost for each $1,000, or part of $1,000, over the threshold.
  const { children, other } = profile.dependents;
  const childCredit = credits.childTaxCredit.perChild * children;
  const fullCredit = childCredit + credits.otherDependentCredit.perDependent * other;
  const phaseOut = credits.dependentCreditPhaseOut;
  const lost =
    Math.ceil(Math.max(0, agi - phaseOut.start[status]) / 1000) * phaseOut.reductionPer1000;
  const credit = Math.max(0, fullCredit - lost);

  // The credit first offsets tax. Part of what is left over from the child
  // credit can be refunded, limited by earned income and a per-child cap.
  const nonrefundable = Math.min(taxBeforeCredits, credit);
  const refundRule = credits.refundableChildTaxCredit;
  const refundableCredit = Math.min(
    credit - nonrefundable,
    Math.min(credit, childCredit),
    credits.childTaxCredit.refundableMax * children,
    refundRule.rate * Math.max(0, input.earnedIncome - refundRule.earnedIncomeOver),
  );

  const eic = credits.earnedIncomeCredit;
  const earnedIncomeCreditAmount = meetsChildlessAge(profile, eic.childlessMinAge, eic.childlessMaxAge)
    ? earnedIncomeCredit(eic, profile, input.wages, agi)
    : 0;

  return {
    wages: input.wages,
    agi,
    iraDeduction: input.iraDeduction,
    standardDeduction,
    deduction,
    itemizes,
    overtimeDeduction,
    tipsDeduction,
    seniorDeduction,
    taxableIncome,
    slices,
    taxBeforeCredits,
    dependentCredits: nonrefundable + refundableCredit,
    // The form does not split the nonrefundable credit between children and
    // other dependents, so it is shared out in proportion.
    childTaxCredit:
      (fullCredit > 0 ? (nonrefundable * childCredit) / fullCredit : 0) + refundableCredit,
    refundableCredit,
    earnedIncomeCredit: earnedIncomeCreditAmount,
    tax: taxBeforeCredits - nonrefundable - refundableCredit - earnedIncomeCreditAmount,
    marginalRate,
  };
}

/**
 * Social Security and Medicare. `wages` is the filer's and `spouseWages` the
 * spouse's: the Social Security wage base applies to each person, while the
 * additional Medicare tax threshold applies to the couple's wages together.
 */
export function ficaTax(
  wages: number,
  profile: Profile,
  fica: Bundle["federal"]["fica"],
  spouseWages = 0,
): Breakdown["fica"] {
  const base = fica.socialSecurity.wageBase;
  const total = wages + spouseWages;
  const socialSecurity =
    fica.socialSecurity.rate * (Math.min(wages, base) + Math.min(spouseWages, base));
  const medicare = fica.medicare.rate * total;
  const additionalMedicare =
    fica.additionalMedicare.rate *
    Math.max(0, total - fica.additionalMedicare.threshold[profile.filingStatus]);
  return {
    wages: total,
    socialSecurity,
    medicare,
    additionalMedicare,
    total: socialSecurity + medicare + additionalMedicare,
  };
}
