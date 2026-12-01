import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { calculate, defaultBedrooms, estimateBudget, livingByState, prepaidFrom } from "../src/index.ts";
import type { BudgetSettings, CostOfLiving, ZipPlace } from "../src/index.ts";
import { data, profile, usd } from "./helpers.ts";

const col: CostOfLiving = JSON.parse(
  readFileSync(new URL("../../dataset/dist/col.json", import.meta.url), "utf8"),
);

const settings = (patch: Partial<BudgetSettings> = {}): BudgetSettings => ({
  level: "moderate",
  zip: null,
  bedrooms: null,
  overrides: {},
  custom: [],
  ...patch,
});

const line = (budget: ReturnType<typeof estimateBudget>, key: string) =>
  budget.lines.find((l) => l.key === key)!;

describe("defaultBedrooms", () => {
  it("sizes the home to the household and level", () => {
    const single = profile(80_000);
    expect(defaultBedrooms(single, "basic")).toBe(0);
    expect(defaultBedrooms(single, "moderate")).toBe(1);
    expect(defaultBedrooms(single, "comfortable")).toBe(2);

    const family = profile(80_000, { filingStatus: "mfj", dependents: { children: 2 } });
    expect(defaultBedrooms(family, "basic")).toBe(2);
    expect(defaultBedrooms(family, "moderate")).toBe(2);
    expect(defaultBedrooms(family, "comfortable")).toBe(3);

    const big = profile(80_000, { filingStatus: "mfj", dependents: { children: 5 } });
    expect(defaultBedrooms(big, "comfortable")).toBe(4);
  });
});

describe("estimateBudget", () => {
  it("uses the state's average rent for the bedroom count", () => {
    const b = estimateBudget(profile(80_000, { state: "MS" }), settings(), col);
    expect(b.bedrooms).toBe(1);
    expect(line(b, "housing").amount).toBe(col.rent.values.MS[1]);
  });

  it("uses a ZIP code's rent when given one", () => {
    const sf: ZipPlace = {
      zip: "94110",
      state: "CA",
      name: "San Francisco",
      metro: true,
      rents: [2350, 2740, 3370, 4400, 4960],
      rentSource: "zip",
    };
    const b = estimateBudget(profile(80_000, { state: "CA" }), settings(), col, sf);
    expect(line(b, "housing").amount).toBe(2740);
    expect(line(b, "housing").basis).toContain("94110");
  });

  it("prices groceries from the USDA plan, worked by hand", () => {
    // One adult aged 35 on the moderate plan in Texas:
    // (female 19-50 $337.00 + male 19-50 $398.90) / 2 = $367.95,
    // plus 20% for living alone, times Texas goods prices over the U.S.
    const b = estimateBudget(profile(80_000), settings(), col);
    const expected = 367.95 * 1.2 * (col.rpp.values.TX.goods / col.rpp.unitedStates.goods);
    expect(line(b, "groceries").amount).toBeCloseTo(expected, 2);
  });

  it("prices a family's groceries with each child's age and the household-size factor", () => {
    // Couple aged 35 plus children 4 and 9, liberal plan, four people: no size adjustment.
    const p = profile(150_000, {
      filingStatus: "mfj",
      dependents: { children: 2, childAges: [4, 9] },
    });
    const b = estimateBudget(p, settings({ level: "comfortable" }), col);
    const adults = 2 * ((430.2 + 486.8) / 2);
    const expected = (adults + 268.8 + 409.8) * (col.rpp.values.TX.goods / col.rpp.unitedStates.goods);
    expect(line(b, "groceries").amount).toBeCloseTo(expected, 2);
  });

  it("uses USDA's own Alaska and Hawaii prices for groceries", () => {
    const b = estimateBudget(profile(80_000, { state: "HI" }), settings(), col);
    expect(line(b, "groceries").amount).toBeCloseTo(367.95 * 1.2 * (1582.8 / 1024.6), 1);
  });

  it("adds childcare for children under 13 only", () => {
    const p = profile(90_000, { filingStatus: "hoh", dependents: { children: 3, childAges: [1, 7, 14] } });
    const b = estimateBudget({ ...p, state: "MA" }, settings(), col);
    const center = col.childcare.values.MA.center!.monthly;
    expect(line(b, "childcare").amount).toBeCloseTo(center[0]! + center[3]!, 2);

    const basic = estimateBudget({ ...p, state: "MA" }, settings({ level: "basic" }), col);
    const family = col.childcare.values.MA.family!.monthly;
    expect(line(basic, "childcare").amount).toBeCloseTo(family[0]! + family[3]!, 2);
  });

  it("falls back to the national median where a state has no childcare data", () => {
    const p = profile(90_000, { state: "IN", dependents: { children: 1, childAges: [3] } });
    const b = estimateBudget(p, settings(), col);
    expect(line(b, "childcare").amount).toBe(col.childcare.nationalMedian.center[2]);
    expect(b.notes.join(" ")).toMatch(/national median/);
  });

  it("borrows the state's other kind of childcare before the national median", () => {
    // Mississippi has center prices but no home daycare prices since 2018.
    expect(col.childcare.values.MS.family).toBeUndefined();
    const p = profile(60_000, { state: "MS", dependents: { children: 1, childAges: [4] } });
    const b = estimateBudget(p, settings({ level: "basic" }), col);
    const { center, family } = col.childcare.nationalMedian;
    expect(line(b, "childcare").amount).toBeCloseTo(
      col.childcare.values.MS.center!.monthly[2]! * (family[2]! / center[2]!),
      2,
    );
    const moderate = estimateBudget(p, settings(), col);
    expect(line(b, "childcare").amount).toBeLessThanOrEqual(line(moderate, "childcare").amount);
  });

  it("scales national spending by household size and level", () => {
    const b = estimateBudget(profile(80_000), settings({ level: "comfortable" }), col);
    expect(line(b, "carPayment").amount).toBeCloseTo(
      col.spending.bySize.vehiclePurchase[0] * col.spending.levelRatio.comfortable.vehiclePurchase,
      2,
    );
  });

  it("costs more at each level up", () => {
    const p = profile(80_000, { state: "IL" });
    const [basic, moderate, comfortable] = (["basic", "moderate", "comfortable"] as const).map(
      (level) => estimateBudget(p, settings({ level }), col).total,
    );
    expect(basic).toBeLessThan(moderate);
    expect(moderate).toBeLessThan(comfortable);
  });

  it("applies overrides and custom expenses", () => {
    const b = estimateBudget(
      profile(80_000),
      settings({
        overrides: { housing: 1_850, carPayment: 0 },
        custom: [
          { id: "a", label: "Student loan", monthly: 320 },
          { id: "b", label: "Gym", monthly: 45 },
        ],
      }),
      col,
    );
    expect(line(b, "housing")).toMatchObject({ amount: 1_850, overridden: true });
    expect(line(b, "carPayment").amount).toBe(0);
    expect(line(b, "housing").estimate).toBe(col.rent.values.TX[1]);
    expect(b.customTotal).toBe(365);
    expect(b.total).toBeCloseTo(b.linesTotal + 365, 2);
  });

  it("leaves out health and commuter money already set aside from pay", () => {
    const p = profile(80_000, {
      contributions: { fsa: usd(1_200), hsa: usd(600), hsaCoverage: "self", commuter: usd(600) },
    });
    const prepaid = prepaidFrom(calculate(p, data));
    expect(prepaid).toEqual({ health: 150, transit: 50 });
    const plain = estimateBudget(p, settings(), col);
    const b = estimateBudget(p, settings(), col, null, prepaid);
    expect(line(b, "health").amount).toBeCloseTo(Math.max(0, line(plain, "health").amount - 150), 2);
    expect(line(b, "transit").amount).toBeCloseTo(Math.max(0, line(plain, "transit").amount - 50), 2);
    expect(line(b, "health").basis).toMatch(/set aside from pay/);
  });

  it("swaps rent for utilities when a home payment is entered, and the car estimate for a car loan", () => {
    const p = profile(80_000, { state: "CA" });
    const b = estimateBudget(
      p,
      settings({
        custom: [
          { id: "m", label: "Mortgage", monthly: 2_500, replaces: "housing" },
          { id: "c", label: "Car loan", monthly: 400, replaces: "carPayment" },
        ],
      }),
      col,
    );
    const utilities =
      col.spending.bySize.utilities[0] *
      col.spending.levelRatio.moderate.utilities *
      (col.rpp.values.CA.utilities / col.rpp.unitedStates.utilities);
    expect(line(b, "housing")).toMatchObject({ label: "Utilities" });
    expect(line(b, "housing").amount).toBeCloseTo(utilities, 2);
    expect(line(b, "carPayment").amount).toBe(0);
    expect(b.customTotal).toBe(2_900);
  });

  it("prices every state", () => {
    for (const code of Object.keys(data.states)) {
      const b = estimateBudget(profile(80_000, { state: code }), settings(), col);
      expect(b.total, code).toBeGreaterThan(2_000);
      expect(b.total, code).toBeLessThan(8_000);
      for (const l of b.lines) expect(Number.isFinite(l.amount), `${code} ${l.key}`).toBe(true);
    }
  });
});

describe("livingByState", () => {
  it("subtracts each state's costs from that state's take-home pay", () => {
    const p = profile(95_000);
    const s = settings({ custom: [{ id: "a", label: "Loan", monthly: 400 }], overrides: { housing: 10 } });
    const rows = livingByState(p, s, data, col);
    expect(rows).toHaveLength(51);
    const ca = rows.find((r) => r.code === "CA")!;
    const takeHome = calculate({ ...p, state: "CA" }, data).totals.takeHome / 12;
    expect(ca.takeHome).toBeCloseTo(takeHome, 2);
    // Overrides describe where you live now, so they do not carry over. Custom expenses do.
    expect(ca.rent).toBe(col.rent.values.CA[1]);
    const budget = estimateBudget({ ...p, state: "CA" }, { ...s, overrides: {} }, col);
    expect(ca.expenses).toBeCloseTo(budget.total, 2);
    expect(ca.leftOver).toBeCloseTo(takeHome - budget.total, 2);
  });

  it("gives every state its own rent in place of a home payment, but keeps a car loan", () => {
    const p = profile(95_000);
    const s = settings({
      custom: [
        { id: "m", label: "Mortgage", monthly: 2_500, replaces: "housing" },
        { id: "c", label: "Car loan", monthly: 400, replaces: "carPayment" },
      ],
    });
    const tx = livingByState(p, s, data, col).find((r) => r.code === "TX")!;
    expect(tx.rent).toBe(col.rent.values.TX[1]);
    const expected = estimateBudget(p, { ...s, custom: [s.custom[1]] }, col);
    expect(tx.expenses).toBeCloseTo(expected.total, 2);
  });
});
