import { describe, expect, it } from "vitest";
import {
  applyChange,
  calculate,
  compareStates,
  differenceLines,
  marginalRate,
  stateTaxSteps,
  perPeriod,
  taxCurve,
} from "../src/index.ts";
import type { Profile } from "../src/index.ts";
import { data, profile } from "./helpers.ts";

const hourly = (rate: number, overtimeHoursPerWeek = 0): Profile =>
  profile(0, {
    income: { kind: "hourly", rate, hoursPerWeek: 40, weeksPerYear: 52, overtimeHoursPerWeek },
  });

describe("perPeriod", () => {
  it("spreads a salary over each period", () => {
    const p = perPeriod(104_000, profile(104_000));
    expect(p.hourly).toBe(50);
    expect(p.daily).toBe(400);
    expect(p.weekly).toBe(2_000);
    expect(p.biweekly).toBe(4_000);
    expect(p.semimonthly).toBeCloseTo(4_333.33, 2);
    expect(p.monthly).toBeCloseTo(8_666.67, 2);
    expect(p.quarterly).toBe(26_000);
    expect(p.yearly).toBe(104_000);
  });

  it("uses the weeks an hourly worker actually works", () => {
    const worker = profile(0, {
      income: { kind: "hourly", rate: 25, hoursPerWeek: 30, weeksPerYear: 48 },
    });
    const p = perPeriod(36_000, worker);
    expect(p.hourly).toBe(25);
    expect(p.weekly).toBe(750);
    expect(p.daily).toBe(150);
  });
});

describe("applyChange", () => {
  it("raises a salary by percent, dollars a year, or dollars an hour", () => {
    const base = profile(100_000);
    const annual = (p: Profile) => (p.income.kind === "salary" ? p.income.annual : NaN);
    expect(annual(applyChange(base, { amount: 10, unit: "percent", per: "year" }))).toBeCloseTo(110_000, 6);
    expect(annual(applyChange(base, { amount: -5_000, unit: "dollars", per: "year" }))).toBe(95_000);
    expect(annual(applyChange(base, { amount: 1, unit: "dollars", per: "hour" }))).toBe(102_080);
  });

  it("raises an hourly rate, converting a yearly amount to an hourly one", () => {
    const rate = (p: Profile) => (p.income.kind === "hourly" ? p.income.rate : NaN);
    expect(rate(applyChange(hourly(30), { amount: 2, unit: "dollars", per: "hour" }))).toBe(32);
    expect(rate(applyChange(hourly(30), { amount: 10, unit: "percent", per: "year" }))).toBeCloseTo(33, 6);
    expect(rate(applyChange(hourly(30), { amount: 2_080, unit: "dollars", per: "year" }))).toBe(31);
  });

  it("makes a yearly raise add exactly that much gross pay when there is overtime", () => {
    const before = calculate(hourly(30, 5), data).gross.total;
    const raised = applyChange(hourly(30, 5), { amount: 5_000, unit: "dollars", per: "year" });
    expect(calculate(raised, data).gross.total).toBeCloseTo(before + 5_000, 2);
  });

  it("never drops pay below zero", () => {
    const cut = applyChange(profile(10_000), { amount: -50_000, unit: "dollars", per: "year" });
    expect(calculate(cut, data).gross.total).toBe(0);
  });
});

describe("marginalRate", () => {
  it("combines the federal bracket with payroll tax", () => {
    // 22% bracket plus 6.2% Social Security and 1.45% Medicare, in a state with no income tax.
    expect(marginalRate(profile(100_000), data)).toBeCloseTo(0.2965, 4);
  });

  it("includes state tax and state payroll programs", () => {
    // Federal 22% + FICA 7.65%, California's 9.3% bracket and 1.3% SDI.
    expect(marginalRate(profile(100_000, { state: "CA" }), data)).toBeCloseTo(0.2965 + 0.093 + 0.013, 4);
  });

  it("drops when Social Security stops", () => {
    // 24% bracket plus Medicare only.
    expect(marginalRate(profile(190_000), data)).toBeCloseTo(0.2545, 4);
  });
});

describe("compareStates", () => {
  it("covers every state and measures against the home state", () => {
    const rows = compareStates(profile(100_000, { state: "CA" }), data);
    expect(rows).toHaveLength(51);
    const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
    expect(byCode.CA.takeHomeDifference).toBe(0);
    // California's income tax plus 1.3% SDI on $100,000.
    expect(byCode.TX.takeHomeDifference).toBe(4_910.86 + 1_300);
    expect(rows[0].stateTax).toBe(0);
    expect(rows.at(-1)!.takeHome).toBeLessThan(rows[0].takeHome);
  });
});

describe("compareStates with a ZIP code", () => {
  it("counts the ZIP's local tax in the home state only", () => {
    const p = profile(120_000, { state: "NY" });
    const rows = compareStates(p, data, ["NY-nyc"]);
    const byCode = Object.fromEntries(rows.map((r) => [r.code, r]));
    const own = calculate(p, data, ["NY-nyc"]);
    expect(byCode.NY.includesLocal).toBe(true);
    expect(byCode.NY.localTax).toBeGreaterThan(0);
    expect(byCode.NY.totalTax).toBeCloseTo(own.totals.tax, 2);
    expect(byCode.NY.takeHome).toBeCloseTo(own.totals.takeHome, 2);
    expect(byCode.NJ.includesLocal).toBe(false);
    expect(byCode.NJ.localTax).toBe(0);
    expect(byCode.NJ.takeHomeDifference).toBeCloseTo(byCode.NJ.takeHome - own.totals.takeHome, 2);
  });

  it("uses the work ZIP's taxes at home only", () => {
    // Lives outside Philadelphia, works in the city: the non-resident wage tax applies in PA.
    const p = profile(80_000, { state: "PA", workLocalTaxes: ["PA-philadelphia-wage"] });
    const byCode = Object.fromEntries(compareStates(p, data).map((r) => [r.code, r]));
    expect(byCode.PA.includesLocal).toBe(true);
    expect(byCode.PA.localTax).toBeCloseTo(80_000 * 0.034275, 0);
    expect(byCode.OH.localTax).toBe(0);
  });

  it("gives gross pay with the spouse's wages", () => {
    const p = profile(70_000, { filingStatus: "mfj", spouse: { age: 35, wages: 50_000 } });
    const rows = compareStates(p, data);
    expect(rows.every((r) => r.grossTotal === 120_000)).toBe(true);
  });
});

describe("taxCurve", () => {
  it("samples tax from zero to the maximum income", () => {
    const curve = taxCurve(profile(100_000), data, 300_000, 60);
    expect(curve).toHaveLength(61);
    expect(curve[0].gross).toBe(0);
    expect(curve.at(-1)!.gross).toBe(300_000);
    expect(curve[20]).toMatchObject({ gross: 100_000, federal: 13_170, fica: 7_650, state: 0 });
    for (let i = 1; i < curve.length; i++) {
      expect(curve[i].totalTax).toBeGreaterThanOrEqual(curve[i - 1].totalTax);
    }
  });
});

describe("marginal rate with a spouse", () => {
  it("charges Social Security on the filer's next dollars when only the spouse is past the wage base", () => {
    const spouse = { age: 40, wages: 250_000 };
    // 24% federal, 6.2% Social Security, 1.45% Medicare and 0.9% additional Medicare.
    expect(marginalRate(profile(100_000, { filingStatus: "mfj", spouse }), data)).toBeCloseTo(0.3255, 4);
    // As one earner on $350,000 there is no Social Security left to pay.
    expect(marginalRate(profile(350_000, { filingStatus: "mfj" }), data)).toBeCloseTo(0.2635, 4);
  });
});

describe("explaining a state comparison", () => {
  const rows = compareStates(profile(183_500, { state: "CO" }), data);
  const at = (code: string) => rows.find((r) => r.code === code)!;

  it("lists differences that add up to the difference in take-home", () => {
    const lines = differenceLines(at("CO").breakdown, at("CA").breakdown);
    const sum = lines.reduce((a, l) => a + l.effect, 0);
    expect(sum).toBeCloseTo(at("CA").takeHome - at("CO").takeHome, 6);
    // Colorado's paid leave premium goes away and California's SDI comes in.
    expect(lines.find((l) => l.key === "payroll:FAMLI")!.other).toBe(0);
    expect(lines.some((l) => l.kind === "statePayroll" && l.other > 0 && l.base === 0)).toBe(true);
  });

  it("reconciles for every state, local taxes included", () => {
    const withZip = compareStates(profile(90_000, { state: "CO", filingStatus: "mfj", dependents: { children: 2 } }), data, [], {
      NY: ["NY-nyc"],
    });
    const home = withZip.find((r) => r.code === "CO")!;
    for (const row of withZip) {
      const sum = differenceLines(home.breakdown, row.breakdown).reduce((a, l) => a + l.effect, 0);
      // Take-home is rounded to the cent, the lines are not.
      expect(sum).toBeCloseTo(row.takeHome - home.takeHome, 1);
    }
  });

  it("walks a state's tax from its starting income to the tax owed", () => {
    for (const row of rows) {
      const steps = stateTaxSteps(row.breakdown, data);
      if (!row.breakdown.state.hasIncomeTax) {
        expect(steps).toEqual([]);
        continue;
      }
      const taxable = steps.findIndex((s) => s.key === "taxable");
      const income = steps.slice(0, taxable).reduce((a, s) => a + (s.op === "minus" ? -s.amount : s.amount), 0);
      expect(income).toBeCloseTo(row.breakdown.state.taxableIncome, 0);
      const tax = steps.slice(taxable + 1, -1).reduce((a, s) => a + (s.op === "minus" ? -s.amount : s.amount), 0);
      expect(tax).toBeCloseTo(row.breakdown.state.tax, 0);
    }
  });
});
