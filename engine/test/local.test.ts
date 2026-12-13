import { describe, expect, it } from "vitest";
import { calculate, localTaxAmount, statePayrollTaxes } from "../src/index.ts";
import type { Bundle } from "../src/index.ts";
import { data, profile, usd } from "./helpers.ts";

type LocalTax = NonNullable<Bundle["localTaxes"]>["values"][string];

const tax = (patch: Partial<LocalTax>): LocalTax =>
  ({ name: "Test", state: "OH", level: "city", base: "wages", source: "s", ...patch }) as LocalTax;

/** The pieces of a breakdown local taxes read. */
const input = (state: Partial<ReturnType<typeof calculate>["state"]> = {}, wages = 80_000, p = profile(80_000)) => ({
  profile: p,
  ficaWages: wages,
  federalWages: wages - 10_000,
  state: { code: "OH", taxableIncome: 70_000, agi: 75_000, tax: 2_000, taxBeforeRefundable: 2_000, ...state } as ReturnType<typeof calculate>["state"],
});

describe("localTaxAmount", () => {
  it("takes a flat rate of wages", () => {
    expect(localTaxAmount(tax({ rate: 0.025 }), input())).toBeCloseTo(2_000, 6);
  });

  it("caps the wage base and takes off exemptions per person", () => {
    const family = profile(80_000, { filingStatus: "mfj", dependents: { children: 2 } });
    // Detroit-style: 2.4% of income less $600 for each of four people.
    expect(localTaxAmount(tax({ rate: 0.024, base: "stateAgi", exemption: 600 }), input({}, 80_000, family))).toBeCloseTo(
      0.024 * (75_000 - 2_400),
      6,
    );
    expect(localTaxAmount(tax({ rate: 0.01, wageCap: 50_000 }), input())).toBeCloseTo(500, 6);
  });

  it("works marginal brackets, and whole-income brackets", () => {
    const brackets = {
      single: [[0, 0.0225], [25_000, 0.0275], [100_000, 0.0296]] as [number, number][],
      mfj: [[0, 0.0225]] as [number, number][],
      hoh: [[0, 0.0225]] as [number, number][],
    };
    expect(localTaxAmount(tax({ brackets, base: "stateTaxableIncome" }), input())).toBeCloseTo(
      25_000 * 0.0225 + 45_000 * 0.0275,
      6,
    );
    // Frederick County, Maryland: the bracket the income falls in applies to all of it.
    expect(localTaxAmount(tax({ brackets, base: "stateTaxableIncome", wholeIncome: true }), input())).toBeCloseTo(
      70_000 * 0.0275,
      6,
    );
  });

  it("taxes only income above a threshold, and a share of state tax", () => {
    const threshold = { single: 125_000, mfj: 200_000, hoh: 200_000 };
    expect(localTaxAmount(tax({ rate: 0.01, base: "stateTaxableIncome", threshold }), input({ taxableIncome: 150_000 }))).toBeCloseTo(250, 6);
    expect(localTaxAmount(tax({ rate: 0.01, base: "stateTaxableIncome", threshold }), input())).toBe(0);
    // Yonkers: 16.75% of New York tax.
    expect(localTaxAmount(tax({ rate: 0.1675, base: "stateTax" }), input())).toBeCloseTo(335, 6);
  });

  it("takes a share of state tax before refundable credits", () => {
    // A refundable credit pushes the state tax below zero, but the surtax base is the tax before it.
    expect(localTaxAmount(tax({ rate: 0.1, base: "stateTax" }), input({ tax: -100, taxBeforeRefundable: 500 }))).toBeCloseTo(50, 6);
  });

  it("taxes federal wages, net of 401(k) deferrals", () => {
    expect(localTaxAmount(tax({ rate: 0.0125, base: "federalWages" }), input())).toBeCloseTo(0.0125 * 70_000, 6);
  });

  it("charges flat fees only above the income floor", () => {
    const flat = { single: 52, mfj: 52, hoh: 52 };
    const minBase = { single: 12_000, mfj: 12_000, hoh: 12_000 };
    expect(localTaxAmount(tax({ flat, minBase }), input())).toBe(52);
    expect(localTaxAmount(tax({ flat, minBase }), input({}, 11_000))).toBe(0);
  });
});

describe("calculate with local taxes", () => {
  const withLocal: Bundle = {
    ...data,
    localTaxes: {
      effective: "2026-10-01",
      sources: { s: { name: "Test", url: "https://example.com" } },
      notes: {},
      values: {
        "OH-test": tax({ rate: 0.025 }),
        "PA-test": tax({ state: "PA", rate: 0.01 }),
        "OH-school": tax({ level: "school", base: "federalWages", rate: 0.0125 }),
      },
    },
  };

  it("adds local tax to the total and takes it out of take-home", () => {
    const p = profile(90_000, { state: "OH" });
    const plain = calculate(p, withLocal);
    const local = calculate(p, withLocal, ["OH-test"]);
    expect(plain.local.total).toBe(0);
    expect(local.local.items).toEqual([{ key: "OH-test", name: "Test", level: "city", tax: 2_250, place: "home", credit: 0 }]);
    expect(local.totals.tax).toBeCloseTo(plain.totals.tax + 2_250, 2);
    expect(local.totals.takeHome).toBeCloseTo(plain.totals.takeHome - 2_250, 2);
  });

  it("ignores another state's local taxes and unknown keys", () => {
    const p = profile(90_000, { state: "OH" });
    expect(calculate(p, withLocal, ["PA-test", "nope"]).local.total).toBe(0);
  });

  it("uses wages less cafeteria-plan deductions but with 401(k) deferrals", () => {
    const p = profile(90_000, {
      state: "OH",
      contributions: { traditional401k: usd(10_000), healthPremiums: usd(3_000) },
    });
    expect(calculate(p, withLocal, ["OH-test"]).local.total).toBeCloseTo(0.025 * 87_000, 2);
  });

  it("passes federal wages for school taxes on earned income", () => {
    // Ohio earned-income school district: $100k with $20k deferred is taxed on $80k.
    const p = profile(100_000, { state: "OH", contributions: { traditional401k: usd(20_000) } });
    expect(calculate(p, withLocal, ["OH-school"]).local.total).toBeCloseTo(1_000, 2);
  });

  it("figures Iowa's school surtax before the refundable earned income credit", () => {
    const p = profile(40_000, { state: "IA", filingStatus: "hoh", dependents: { children: 2 } });
    const b = calculate(p, data, ["IA-sd-0009"]);
    expect(b.state.earnedIncomeCredit).toBeGreaterThan(0);
    expect(b.state.tax).toBeLessThan(b.state.taxBeforeRefundable);
    expect(b.state.taxBeforeRefundable).toBeCloseTo(b.state.tax + b.state.earnedIncomeCredit, 2);
    expect(b.local.total).toBeCloseTo(0.17 * b.state.taxBeforeRefundable, 1);
    // $602.30 of bracket tax less $160 of nonrefundable credits, times 17%.
    expect(b.local.total).toBeCloseTo(75.19, 1);
  });
});

describe("work location", () => {
  const group = (rate: number, nonresidentRate: number, creditGroup: string, patch: Partial<LocalTax> = {}) =>
    tax({ rate, nonresidentRate, situs: "both", creditGroup, ...patch });
  const bundle: Bundle = {
    ...data,
    localTaxes: {
      effective: "2026-10-01",
      sources: { s: { name: "Test", url: "https://example.com" } },
      notes: {},
      values: {
        "OH-home": group(0.025, 0.025, "OH-muni"),
        "OH-work": group(0.02, 0.02, "OH-muni"),
        "OH-low": group(0.015, 0.015, "OH-muni"),
        "OH-school": tax({ level: "school", rate: 0.01 }),
        "OH-work-school": tax({ level: "school", rate: 0.0175 }),
        "OH-fee": tax({ situs: "work", flat: { single: 69, mfj: 69, hoh: 69 } }),
        "OH-fee2": tax({ situs: "work", rate: 0.0225, nonresidentRate: 0.0145 }),
        "MI-detroit": group(0.024, 0.012, "MI-city", { state: "MI", creditLimit: "homeNonresidentRate" }),
        "MI-gr": group(0.015, 0.0075, "MI-city", { state: "MI", creditLimit: "homeNonresidentRate" }),
        "PA-twp": group(0.01, 0, "PA-eit", { state: "PA" }),
        "PA-city": group(0.03, 0.01, "PA-eit", { state: "PA" }),
        "PA-boro": group(0.012, 0.015, "PA-eit", { state: "PA" }),
        "PA-phila": group(0.037375, 0.034275, "PA-eit", { state: "PA" }),
      },
    },
  };
  const run = (state: string, home: string[], work?: string[], annual = 100_000) =>
    calculate(profile(annual, { state, ...(work ? { workLocalTaxes: work } : {}) }), bundle, home).local;

  it("treats work as home when no work location is given", () => {
    expect(run("OH", ["OH-home", "OH-fee"]).total).toBeCloseTo(2_500 + 69, 2);
    expect(run("OH", ["OH-home", "OH-fee"], ["OH-home", "OH-fee"]).total).toBeCloseTo(2_500 + 69, 2);
  });

  it("charges an Ohio work city and credits it against the home city, up to the home rate", () => {
    const lower = run("OH", ["OH-home", "OH-school"], ["OH-work", "OH-work-school"]);
    // 2% to the work city, 0.5% left for the home city, and the home school district only.
    expect(lower.items.map((i) => [i.key, i.place, Math.round(i.tax), Math.round(i.credit)])).toEqual([
      ["OH-home", "home", 500, 2_000],
      ["OH-school", "home", 1_000, 0],
      ["OH-work", "work", 2_000, 0],
    ]);
    // Working in a 2.5% city from a 1.5% one: the home city's credit wipes out its tax.
    expect(run("OH", ["OH-low"], ["OH-home"]).total).toBeCloseTo(2_500, 2);
  });

  it("charges taxes owed where you work only at the work place, at the non-resident rate", () => {
    expect(run("OH", ["OH-fee2"], ["OH-home"]).items.map((i) => i.key)).toEqual(["OH-home"]);
    expect(run("OH", ["OH-home"], ["OH-home", "OH-fee2"]).total).toBeCloseTo(2_500 + 1_450, 2);
    expect(run("OH", ["OH-fee2"]).total).toBeCloseTo(2_250, 2);
  });

  it("pays the higher of the Pennsylvania resident rate and the work place's non-resident rate", () => {
    expect(run("PA", ["PA-twp"], ["PA-phila"]).total).toBeCloseTo(3_427.5, 2);
    expect(run("PA", ["PA-city"], ["PA-twp"]).total).toBeCloseTo(3_000, 2);
    expect(run("PA", ["PA-twp"], ["PA-boro"]).total).toBeCloseTo(1_500, 2);
    expect(run("PA", ["PA-phila"], ["PA-city"]).total).toBeCloseTo(3_737.5, 2);
  });

  it("limits a Michigan home city's credit to its own non-resident rate", () => {
    const base = 100_000;
    expect(run("MI", ["MI-detroit"], ["MI-gr"]).total).toBeCloseTo(0.024 * base, 2);
    // Grand Rapids resident working in Detroit: 1.2% to Detroit, 1.5% less a 0.75% credit at home.
    expect(run("MI", ["MI-gr"], ["MI-detroit"]).total).toBeCloseTo((0.012 + 0.0075) * base, 2);
  });

  it("ignores work keys from another state", () => {
    expect(run("OH", ["OH-home"], ["PA-phila"]).total).toBeCloseTo(2_500, 2);
  });

  it("uses the real data: Louisville, Philadelphia and Detroit", () => {
    const at = (state: string, home: string[], work: string[], annual = 60_000) =>
      calculate(profile(annual, { state, workLocalTaxes: work }), data, home).local;
    // Lexington resident working in Louisville pays only the non-resident 1.45%.
    expect(at("KY", ["KY-fayette"], ["KY-jefferson"]).total).toBeCloseTo(0.0145 * 60_000, 2);
    // Louisville resident working in Lexington owes Louisville nothing.
    expect(at("KY", ["KY-jefferson"], ["KY-fayette"]).items.map((i) => i.key)).toEqual(["KY-fayette"]);
    // A 1% township resident working in Philadelphia pays the 3.4275% non-resident wage tax.
    const pa = data.localTaxes!.values;
    const township = Object.keys(pa).find((k) => pa[k].creditGroup === "PA-eit" && pa[k].rate === 0.01)!;
    expect(at("PA", [township], ["PA-philadelphia-wage"]).total).toBeCloseTo(0.034275 * 60_000, 2);
    // A couple where only the filer works in Philadelphia: the spouse's pay stays with the township.
    const couple = calculate(
      profile(60_000, { state: "PA", filingStatus: "mfj", spouse: { age: 35, wages: 60_000 }, workLocalTaxes: ["PA-philadelphia-wage"] }),
      data,
      [township],
    ).local;
    const philly = couple.items.find((i) => i.place === "work")!;
    expect(philly.tax).toBeCloseTo(0.034275 * 60_000, 0);
    expect(at("MI", ["MI-lansing"], ["MI-detroit"]).total).toBeCloseTo((0.012 + 0.005) * (60_000 - 600), 2);
  });
});

describe("statePayrollTaxes", () => {
  it("charges California SDI on every dollar of wages", () => {
    const b = calculate(profile(180_000, { state: "CA" }), data);
    expect(b.statePayroll.total).toBeCloseTo(0.013 * 180_000, 2);
    expect(b.totals.tax).toBeCloseTo(b.federal.tax + b.fica.total + b.state.tax + b.statePayroll.total, 2);
  });

  it("caps New York's programs by year and by week", () => {
    const ny = data.states.NY;
    const result = statePayrollTaxes(ny, { fica: 200_000, federal: 190_000 });
    const pfl = result.items.find((i) => /Family/.test(i.name))!;
    const dbl = result.items.find((i) => /Disability/.test(i.name))!;
    expect(pfl.tax).toBeCloseTo(411.91, 2);
    expect(dbl.tax).toBeCloseTo(0.6 * 52, 2);
  });

  it("caps weekly programs by the weeks actually worked", () => {
    // Hawaii TDI: 0.5% of wages, at most $7.50 for each week worked.
    const hourly = profile(0, { state: "HI", income: { kind: "hourly", rate: 75, hoursPerWeek: 40, weeksPerYear: 20 } });
    expect(calculate(hourly, data).statePayroll.total).toBeCloseTo(20 * 7.5, 2);
    const fullYear = profile(0, { state: "HI", income: { kind: "hourly", rate: 25, hoursPerWeek: 40, weeksPerYear: 52 } });
    expect(calculate(fullYear, data).statePayroll.total).toBeCloseTo(0.005 * 52_000, 2);
  });

  it("counts toward the itemized state tax", () => {
    const b = calculate(profile(250_000, { state: "NY" }), data, ["NY-nyc"]);
    expect(b.federal.itemizes).toBe(true);
    expect(b.statePayroll.total).toBeGreaterThan(0);
    expect(b.federal.deduction).toBeCloseTo(b.state.tax + b.local.total + b.statePayroll.total, 1);
  });

  it("stops at the wage base", () => {
    const nj = statePayrollTaxes(data.states.NJ, { fica: 300_000, federal: 300_000 });
    expect(nj.total).toBeCloseTo(44_800 * (0.003825 + 0.000425) + 171_100 * (0.0019 + 0.0023), 2);
  });

  it("applies each program's wage base to each spouse on their own pay", () => {
    // New Jersey's disability and family leave stop at $171,100 of each worker's wages.
    const couple = profile(150_000, { state: "NJ", filingStatus: "mfj", spouse: { age: 35, wages: 150_000 } });
    const b = calculate(couple, data);
    const one = statePayrollTaxes(data.states.NJ, { fica: 150_000, federal: 150_000 }).total;
    expect(b.statePayroll.total).toBeCloseTo(2 * one, 2);
    // Treated as one earner, the same $300,000 would hit the cap.
    const single = calculate(profile(300_000, { state: "NJ", filingStatus: "mfj" }), data);
    expect(single.statePayroll.total).toBeLessThan(b.statePayroll.total);
  });

  it("caps New York paid family leave for each spouse", () => {
    const couple = profile(200_000, { state: "NY", filingStatus: "mfj", spouse: { age: 40, wages: 200_000 } });
    const pfl = calculate(couple, data).statePayroll.items.find((i) => /Family/.test(i.name))!;
    expect(pfl.tax).toBeCloseTo(2 * 411.91, 2);
  });

  it("charges nothing for a spouse with no wages", () => {
    const withSpouse = calculate(profile(90_000, { state: "CA", filingStatus: "mfj", spouse: { age: 35 } }), data);
    expect(withSpouse.statePayroll.total).toBeCloseTo(0.013 * 90_000, 2);
  });

  it("is nothing in a state without programs", () => {
    expect(calculate(profile(80_000), data).statePayroll.total).toBe(0);
  });
});
