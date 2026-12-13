import { employerMatch, iraContributions, payrollContributions } from "./contributions.ts";
import { earnedIncomeCredit, federalTax, ficaTax } from "./federal.ts";
import { grossPay, weeksPerYear } from "./income.ts";
import { localTaxes, statePayrollTaxes } from "./local.ts";
import { stateTax } from "./state.ts";
import type { Breakdown, Bundle, Profile } from "./types.ts";

/** Fields that hold a rate, not money, and must not be rounded to cents. */
const RATE_KEYS = new Set(["rate", "marginalRate", "effectiveRate"]);

function roundMoney<T>(value: T, key = ""): T {
  if (typeof value === "number") {
    return (RATE_KEYS.has(key) ? value : Math.round(value * 100) / 100) as T;
  }
  if (Array.isArray(value)) return value.map((v) => roundMoney(v, key)) as T;
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, roundMoney(v, k)]),
    ) as T;
  }
  return value;
}

/**
 * The full yearly picture for one profile: gross pay, contributions, federal
 * income tax, Social Security and Medicare, state income tax, state payroll
 * taxes, local income taxes, and take-home.
 * `local` lists the bundle's local tax keys for where the person lives (a ZIP
 * code's `localTaxes`); none are charged when it is empty. `profile.workLocalTaxes`
 * holds the work ZIP's keys; left out, the person is taken to work where they live.
 * Pure: the same profile and data always give the same answer.
 */
export function calculate(profile: Profile, data: Bundle, local: string[] = []): Breakdown {
  const state = data.states[profile.state];
  if (!state) throw new Error(`No tax data for state "${profile.state}"`);
  const { federal, taxYear } = data;

  const gross = grossPay(profile);
  // The filer's own pay. Percent contributions and the employer match are figured on it.
  const filerGross = gross.total - gross.spouse;
  const payroll = payrollContributions(profile, filerGross, federal);
  const employerHsa = profile.contributions.hsaCoverage === "none" ? 0 : profile.employer.hsa;

  const hsaPayroll = profile.contributions.hsaViaPayroll ? payroll.hsa : 0;
  const hsaDirect = payroll.hsa - hsaPayroll;

  // Cafeteria-plan deductions come out before every tax. A traditional 401k
  // comes out before income tax only, so Social Security and Medicare still apply to it.
  const cafeteria = payroll.healthPremiums + payroll.fsa + payroll.commuter + hsaPayroll;
  const filerFicaWages = Math.max(0, filerGross - cafeteria);
  const ficaWages = filerFicaWages + gross.spouse;
  const federalWages = Math.max(0, ficaWages - payroll.traditional401k);

  const incomeBeforeIra = Math.max(0, federalWages - hsaDirect);
  const ira = iraContributions(profile, filerGross, incomeBeforeIra, federal);
  const agi = Math.max(0, incomeBeforeIra - ira.deduction);

  const fica = ficaTax(filerFicaWages, profile, federal.fica, gross.spouse);
  const eic = federal.credits.earnedIncomeCredit;
  const federalFor = (stateIncomeTax: number) =>
    federalTax({
      profile,
      federal,
      taxYear,
      wages: federalWages,
      agi,
      iraDeduction: ira.deduction,
      overtimePremium: gross.overtimePremium,
      tips: gross.tips,
      earnedIncome: federalWages,
      stateIncomeTax,
    });
  // States that start from federal taxable income make itemizers add their
  // state tax deduction back, which lands on the standard deduction figure.
  const standardFederal = federalFor(0);
  const stateFor = (f: Breakdown["federal"]) =>
    stateTax({
      profile,
      state,
      federalWages,
      federalAgi: agi,
      federalTaxableIncome: standardFederal.taxableIncome,
      traditional401k: payroll.traditional401k,
      hsaPayroll,
      hsaDirect,
      employerHsa,
      healthPremiums: payroll.healthPremiums,
      fsa: payroll.fsa,
      commuter: payroll.commuter,
      iraDeduction: ira.deduction,
      federalIncomeTax: Math.max(0, f.taxBeforeCredits - (f.dependentCredits - f.refundableCredit)),
      federalChildCredit: f.childTaxCredit,
      federalEarnedIncomeCredit: earnedIncomeCredit(eic, profile, federalWages, agi),
      federalChildlessAges: { min: eic.childlessMinAge, max: eic.childlessMaxAge },
      federalChildlessMaximum: eic.byChildren[0].maxCredit,
      payrollTax: fica.total,
      federalOvertimeDeduction: f.overtimeDeduction,
      federalTipsDeduction: f.tipsDeduction,
    });

  // Local income taxes build on the state's figures and, like state tax, can be itemized.
  // Work-location taxes come from profile.workLocalTaxes; without it, work is home.
  // The spouse is taken to work where they live, so only the filer's pay is earned at the work place.
  const workShare = ficaWages > 0 ? filerFicaWages / ficaWages : 1;
  const localFor = (s: Breakdown["state"]) =>
    localTaxes(local, data, { profile, ficaWages, federalWages, state: s, workShare }, profile.workLocalTaxes ?? local);

  // Wage bases and caps apply to each spouse on their own pay. Weekly caps count only the
  // weeks the filer actually worked; the spouse's yearly wages are taken as a full year.
  const spouse401k = payroll.spouse?.traditional401k ?? 0;
  const statePayroll = statePayrollTaxes(state, [
    {
      fica: filerFicaWages,
      federal: Math.max(0, filerFicaWages - payroll.filer.traditional401k),
      weeks: weeksPerYear(profile.income),
    },
    { fica: gross.spouse, federal: Math.max(0, gross.spouse - spouse401k), weeks: 52 },
  ]);

  // Federal tax can depend on state tax (itemizing) and state tax on federal
  // tax (states that deduct it), so the two are solved together. A few passes
  // settle to the cent. The IRS treats mandatory employee contributions to state
  // disability, paid leave and unemployment funds as state income taxes, so
  // they count toward the itemized state tax too.
  let federalResult = standardFederal;
  let stateResult = stateFor(federalResult);
  let localResult = localFor(stateResult);
  for (let pass = 0; pass < 10; pass++) {
    const nextFederal = federalFor(stateResult.tax + localResult.total + statePayroll.total);
    const nextState = stateFor(nextFederal);
    localResult = localFor(nextState);
    const settled =
      Math.abs(nextFederal.tax - federalResult.tax) < 0.005 &&
      Math.abs(nextState.tax - stateResult.tax) < 0.005;
    federalResult = nextFederal;
    stateResult = nextState;
    if (settled) break;
  }

  const match = employerMatch(
    profile.employer.match,
    payroll.filer.traditional401k + payroll.filer.roth401k,
    filerGross,
  );
  const employeeTotal =
    payroll.traditional401k +
    payroll.roth401k +
    ira.traditionalIra +
    ira.rothIra +
    payroll.hsa +
    payroll.healthPremiums +
    payroll.fsa +
    payroll.commuter;
  const totalTax = federalResult.tax + fica.total + stateResult.tax + localResult.total + statePayroll.total;

  return roundMoney<Breakdown>({
    taxYear,
    gross,
    contributions: {
      traditional401k: payroll.traditional401k,
      roth401k: payroll.roth401k,
      traditionalIra: ira.traditionalIra,
      rothIra: ira.rothIra,
      hsa: payroll.hsa,
      healthPremiums: payroll.healthPremiums,
      fsa: payroll.fsa,
      commuter: payroll.commuter,
      employeeTotal,
      employerMatch: match,
      employerHsa,
      employerOther: Math.max(0, profile.employer.other),
      ...(payroll.spouse && ira.spouse
        ? {
            spouse: {
              traditional401k: payroll.spouse.traditional401k,
              roth401k: payroll.spouse.roth401k,
              traditionalIra: ira.spouse.traditionalIra,
              rothIra: ira.spouse.rothIra,
            },
          }
        : {}),
    },
    federal: federalResult,
    fica,
    state: stateResult,
    local: localResult,
    statePayroll,
    totals: {
      tax: totalTax,
      employeeContributions: employeeTotal,
      takeHome: gross.total - totalTax - employeeTotal,
      effectiveRate: gross.total > 0 ? totalTax / gross.total : 0,
      totalCompensation: gross.total + match + employerHsa + Math.max(0, profile.employer.other),
    },
    warnings: [...payroll.warnings, ...ira.warnings],
  });
}
