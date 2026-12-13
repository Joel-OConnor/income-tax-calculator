import { jointSpouse } from "./income.ts";
import type { Amount, Bundle, MatchTier, Profile } from "./types.ts";

type Federal = Bundle["federal"];

const dollars = (n: number) => `$${Math.round(n).toLocaleString("en-US")}`;

const NONE: Amount = { kind: "dollars", value: 0 };

function resolve(amount: Amount, gross: number): number {
  const value = amount.kind === "percent" ? (gross * amount.value) / 100 : amount.value;
  return Math.max(0, value);
}

export interface Retirement401k {
  traditional401k: number;
  roth401k: number;
}

export interface PayrollContributions extends Retirement401k {
  /** The filer's own 401k money, which the employer match is figured on. */
  filer: Retirement401k;
  /** The spouse's 401k money on a joint return with a spouse entered. */
  spouse: Retirement401k | null;
  hsa: number;
  healthPremiums: number;
  fsa: number;
  commuter: number;
  warnings: string[];
}

/**
 * Holds one person's 401k money to their limit, with the catch-up for their age,
 * and makes catch-up money Roth when their Social Security wages are over the
 * threshold. This year's wages stand in for last year's, which the rule uses.
 */
function hold401k(
  traditional: number,
  roth: number,
  age: number,
  ficaWages: number,
  k401: Federal["contributionLimits"]["k401"],
  whose: string,
  warnings: string[],
): Retirement401k {
  const catchUp = age >= 60 && age <= 63 ? k401.catchUp60to63 : age >= 50 ? k401.catchUp50 : 0;
  const limit = k401.employeeDeferral + catchUp;
  if (traditional + roth > limit) {
    const scale = limit / (traditional + roth);
    warnings.push(
      `${whose}401k contributions of ${dollars(traditional + roth)} are over the ${dollars(limit)} limit and were reduced to it.`,
    );
    traditional *= scale;
    roth *= scale;
  }
  if (catchUp > 0 && ficaWages > k401.rothCatchUpWageThreshold && traditional > k401.employeeDeferral) {
    const moved = traditional - k401.employeeDeferral;
    warnings.push(
      `${dollars(moved)} of ${whose.toLowerCase()}traditional 401k catch-up contributions were moved to Roth. Catch-up contributions must be Roth when Social Security wages from the employer were over ${dollars(k401.rothCatchUpWageThreshold)} the year before. This year's pay was used to check.`,
    );
    traditional -= moved;
    roth += moved;
  }
  return { traditional401k: traditional, roth401k: roth };
}

/**
 * Resolves paycheck contributions to yearly dollars and holds them to the legal limits.
 * `gross` is the filer's own pay. A spouse's 401k is resolved against the spouse's wages.
 */
export function payrollContributions(
  profile: Profile,
  gross: number,
  federal: Federal,
): PayrollContributions {
  const { contributions: c, age } = profile;
  const limits = federal.contributionLimits;
  const warnings: string[] = [];

  let hsa = resolve(c.hsa, gross);
  if (c.hsaCoverage === "none") {
    if (hsa > 0 || profile.employer.hsa > 0) {
      warnings.push("HSA contributions need a high-deductible health plan. They were ignored.");
    }
    hsa = 0;
  } else {
    const base = c.hsaCoverage === "family" ? limits.hsa.family : limits.hsa.selfOnly;
    const limitHsa = base + (age >= 55 ? limits.hsa.catchUp55 : 0);
    const room = Math.max(0, limitHsa - profile.employer.hsa);
    if (profile.employer.hsa > limitHsa) {
      warnings.push(
        `The employer HSA contribution of ${dollars(profile.employer.hsa)} is over the ${dollars(limitHsa)} limit.`,
      );
    }
    if (hsa > room) {
      warnings.push(
        `HSA contributions are over the ${dollars(limitHsa)} limit (employer money counts toward it) and were reduced to ${dollars(room)}.`,
      );
      hsa = room;
    }
  }

  let fsa = resolve(c.fsa, gross);
  if (fsa > limits.healthFsa.limit) {
    warnings.push(`FSA contributions were reduced to the ${dollars(limits.healthFsa.limit)} limit.`);
    fsa = limits.healthFsa.limit;
  }

  let commuter = resolve(c.commuter, gross);
  const commuterLimit = 12 * (limits.commuter.monthlyTransit + limits.commuter.monthlyParking);
  if (commuter > commuterLimit) {
    warnings.push(`Commuter benefits were reduced to the ${dollars(commuterLimit)} yearly limit.`);
    commuter = commuterLimit;
  }
  const healthPremiums = resolve(c.healthPremiums, gross);

  // Cafeteria-plan money is not Social Security wages. It all comes out of the filer's pay.
  const filerFicaWages = Math.max(
    0,
    gross - healthPremiums - fsa - commuter - (c.hsaViaPayroll ? hsa : 0),
  );
  const retirementWarnings: string[] = [];
  const filer = hold401k(
    resolve(c.traditional401k, gross),
    resolve(c.roth401k, gross),
    age,
    filerFicaWages,
    limits.k401,
    "",
    retirementWarnings,
  );
  const s = jointSpouse(profile);
  const spouseWages = Math.max(0, s?.wages ?? 0);
  const spouse = s
    ? hold401k(
        resolve(s.traditional401k ?? NONE, spouseWages),
        resolve(s.roth401k ?? NONE, spouseWages),
        s.age,
        spouseWages,
        limits.k401,
        "The spouse's ",
        retirementWarnings,
      )
    : null;

  return {
    traditional401k: filer.traditional401k + (spouse?.traditional401k ?? 0),
    roth401k: filer.roth401k + (spouse?.roth401k ?? 0),
    filer,
    spouse,
    hsa,
    healthPremiums,
    fsa,
    commuter,
    warnings: [...retirementWarnings, ...warnings],
  };
}

/**
 * What remains of `full` across a phase-out range, using the IRS rounding for
 * IRA limits: up to the next $10, and never less than $200 until fully phased out.
 */
function phaseDown(full: number, magi: number, [start, end]: [number, number]): number {
  if (magi <= start) return full;
  if (magi >= end) return 0;
  const raw = (full * (end - magi)) / (end - start);
  return Math.min(full, Math.max(200, Math.ceil(raw / 10) * 10));
}

export interface IraContributions {
  traditionalIra: number;
  rothIra: number;
  /** The part of the traditional contribution that reduces taxable income. */
  deduction: number;
  /** The spouse's part of the figures above, on a joint return with a spouse entered. */
  spouse: { traditionalIra: number; rothIra: number; deduction: number } | null;
  warnings: string[];
}

interface IraPerson {
  traditional: number;
  roth: number;
  age: number;
  /** Pay the contribution cannot exceed. */
  compensation: number;
  covered: boolean;
  /** True on a joint return where the other spouse has a workplace plan. */
  otherCovered: boolean;
  whose: string;
}

function holdIra(person: IraPerson, magi: number, federal: Federal, profile: Profile, warnings: string[]) {
  const ira = federal.contributionLimits.ira;
  const { filingStatus } = profile;
  // "IRA contributions..." for the filer, "The spouse's IRA contributions..." for the spouse.
  const lead = person.whose;
  const own = person.whose ? person.whose.toLowerCase() : "the ";

  const limit = Math.max(
    0,
    Math.min(ira.limit + (person.age >= 50 ? ira.catchUp50 : 0), person.compensation),
  );
  let traditionalIra = person.traditional;
  let rothIra = person.roth;
  if (traditionalIra + rothIra > limit) {
    const scale = limit > 0 ? limit / (traditionalIra + rothIra) : 0;
    warnings.push(
      `${lead}IRA contributions of ${dollars(traditionalIra + rothIra)} are over the ${dollars(limit)} limit and were reduced to it.`,
    );
    traditionalIra *= scale;
    rothIra *= scale;
  }

  const rothAllowed = phaseDown(limit, magi, ira.rothPhaseOut[filingStatus]);
  if (rothIra > rothAllowed) {
    warnings.push(
      rothAllowed === 0
        ? `Income is too high to contribute to a Roth IRA directly. ${own[0].toUpperCase()}${own.slice(1)}Roth IRA contribution was ignored.`
        : `Income limits reduce ${own}Roth IRA contribution to ${dollars(rothAllowed)}.`,
    );
    rothIra = rothAllowed;
  }

  const phaseOut = ira.traditionalDeductionPhaseOut;
  const deductible = person.covered
    ? phaseDown(limit, magi, phaseOut.coveredByWorkplacePlan[filingStatus])
    : person.otherCovered && filingStatus === "mfj"
      ? phaseDown(limit, magi, phaseOut.spouseCoveredOnly.mfj)
      : limit;
  const deduction = Math.min(traditionalIra, deductible);
  if (traditionalIra > deduction) {
    warnings.push(
      `Only ${dollars(deduction)} of ${own}traditional IRA contribution is deductible at this income with a workplace plan.`,
    );
  }
  return { traditionalIra, rothIra, deduction };
}

/**
 * Applies the IRA limit, Roth income limits and the deduction phase-out, for the
 * filer and, on a joint return, the spouse. `gross` is the filer's own pay.
 * `magi` is approximated as AGI before the IRA deduction.
 */
export function iraContributions(
  profile: Profile,
  gross: number,
  magi: number,
  federal: Federal,
): IraContributions {
  const { contributions: c } = profile;
  const warnings: string[] = [];
  const s = jointSpouse(profile);
  const spouseWages = Math.max(0, s?.wages ?? 0);
  const spouseCovered = s
    ? (s.coveredByWorkplacePlan ??
      resolve(s.traditional401k ?? NONE, spouseWages) + resolve(s.roth401k ?? NONE, spouseWages) > 0)
    : false;

  // On a joint return either spouse can contribute on the couple's combined pay.
  const household = gross + spouseWages;
  const filer = holdIra(
    {
      traditional: resolve(c.traditionalIra, gross),
      roth: resolve(c.rothIra, gross),
      age: profile.age,
      compensation: household,
      covered: profile.coveredByWorkplacePlan,
      otherCovered: spouseCovered,
      whose: "",
    },
    magi,
    federal,
    profile,
    warnings,
  );
  const spouse = s
    ? holdIra(
        {
          traditional: resolve(s.traditionalIra ?? NONE, spouseWages),
          roth: resolve(s.rothIra ?? NONE, spouseWages),
          age: s.age,
          compensation: household - filer.traditionalIra - filer.rothIra,
          covered: spouseCovered,
          otherCovered: profile.coveredByWorkplacePlan,
          whose: "The spouse's ",
        },
        magi,
        federal,
        profile,
        warnings,
      )
    : null;

  return {
    traditionalIra: filer.traditionalIra + (spouse?.traditionalIra ?? 0),
    rothIra: filer.rothIra + (spouse?.rothIra ?? 0),
    deduction: filer.deduction + (spouse?.deduction ?? 0),
    spouse,
    warnings,
  };
}

/** Employer match in dollars for an employee contributing `contributed` out of `gross`. */
export function employerMatch(tiers: MatchTier[], contributed: number, gross: number): number {
  if (gross <= 0) return 0;
  const percent = (contributed / gross) * 100;
  let previous = 0;
  let matchedPercent = 0;
  for (const tier of [...tiers].sort((a, b) => a.upToPercent - b.upToPercent)) {
    matchedPercent += tier.rate * Math.max(0, Math.min(percent, tier.upToPercent) - previous);
    previous = tier.upToPercent;
  }
  return (matchedPercent / 100) * gross;
}
