import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { zipPlace, ZipTable } from "../../dataset/col/schema.ts";
import {
  calculate,
  defaultBedrooms,
  estimateBudget,
  livingByState,
  livingByZip,
  prepaidFrom,
  RENTING,
} from "../src/index.ts";
import type { BudgetSettings, CostOfLiving, HomeSettings, ZipPlace } from "../src/index.ts";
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
  home: RENTING,
  ...patch,
});
const owning = (patch: Partial<HomeSettings> = {}): HomeSettings => ({
  own: true,
  value: null,
  payment: null,
  escrow: false,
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
      priceArea: "41860",
      sales: { general: 8.625, grocery: 0 },
      localTaxes: [],
      population: 74_000,
      property: { ratePct: 0.715, homeValue: 1_521_500, source: "blend", capped: false },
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
    // Texas sales tax replaces the national rate held in the national car dollars.
    const b = estimateBudget(profile(80_000), settings({ level: "comfortable" }), col);
    const tx = col.salesTax.states.TX.general;
    const us = col.salesTax.national.general;
    expect(line(b, "carPayment").amount).toBeCloseTo(
      (col.spending.bySize.vehiclePurchase[0] * col.spending.levelRatio.comfortable.vehiclePurchase *
        (1 + (0.9 * tx) / 100)) / (1 + (0.9 * us) / 100),
      2,
    );
  });

  it("prices the car payment by the sales tax where you live", () => {
    const nh = estimateBudget(profile(80_000, { state: "NH" }), settings(), col);
    const tn = estimateBudget(profile(80_000, { state: "TN" }), settings(), col);
    const base = col.spending.bySize.vehiclePurchase[0] * col.spending.levelRatio.moderate.vehiclePurchase;
    expect(line(nh, "carPayment").amount).toBeLessThan(base);
    expect(line(nh, "carPayment").salesTax).toBe(0);
    expect(line(tn, "carPayment").amount).toBeGreaterThan(base);
    expect(line(tn, "carPayment").amount - line(nh, "carPayment").amount).toBeCloseTo(line(tn, "carPayment").salesTax, 1);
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

  it("swaps rent for owners' utilities and adds the mortgage, and the car estimate for a car loan", () => {
    const p = profile(80_000, { state: "CA" });
    const b = estimateBudget(
      p,
      settings({
        home: owning({ payment: 2_500 }),
        custom: [{ id: "c", label: "Car loan", monthly: 400, replaces: "carPayment" }],
      }),
      col,
    );
    const utilities =
      col.spending.bySize.utilities[0] *
      col.spending.levelRatio.moderate.utilities *
      col.spending.owner.utilitiesFactor *
      (col.rpp.values.CA.utilities / col.rpp.unitedStates.utilities);
    expect(line(b, "utilities")).toMatchObject({ label: "Utilities" });
    expect(line(b, "utilities").amount).toBeCloseTo(utilities, 2);
    expect(line(b, "housing")).toMatchObject({ amount: 0, estimate: 0 });
    expect(line(b, "carPayment").amount).toBe(0);
    expect(b.customTotal).toBe(400);
    expect(b.mortgage).toBe(2_500);
    expect(b.total).toBeCloseTo(b.linesTotal + 400 + 2_500, 2);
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

describe("owning a home", () => {
  const p = profile(120_000, { state: "NJ" });
  const place: ZipPlace = {
    zip: "07001", state: "NJ", name: "Avenel", metro: true, rents: [1500, 1700, 2000, 2500, 2800],
    rentSource: "zip", priceArea: "35620", sales: { general: 6.625, grocery: 0 }, localTaxes: [], population: 18_000,
    property: { ratePct: 1.25, homeValue: 400_000, source: "zip", capped: false },
  };

  it("taxes the area's typical home at the ZIP's rate, worked by hand", () => {
    // $400,000 x 1.25% / 12 = $416.67 a month.
    const b = estimateBudget(p, settings({ home: owning() }), col, place);
    expect(line(b, "propertyTax").amount).toBeCloseTo(416.67, 2);
    expect(line(b, "propertyTax").basis).toMatch(/1\.25% of the typical \$400,000 home/);
    expect(b.property).toMatchObject({ ratePct: 1.25, homeValue: 400_000, valueIsYours: false, source: "zip" });
    expect(b.mortgage).toBeNull();
    expect(b.total).toBeCloseTo(b.linesTotal, 2);
  });

  it("taxes your own home value when you give one", () => {
    // $600,000 x 1.25% / 12 = $625.
    const b = estimateBudget(p, settings({ home: owning({ value: 600_000 }) }), col, place);
    expect(line(b, "propertyTax").amount).toBeCloseTo(625, 2);
    expect(b.property.valueIsYours).toBe(true);
    expect(b.property.typicalValue).toBe(400_000);
  });

  it("uses the state's rate and median value without a ZIP", () => {
    const tx = profile(120_000);
    const b = estimateBudget(tx, settings({ home: owning() }), col);
    const s = col.propertyTax.states.TX;
    expect(line(b, "propertyTax").amount).toBeCloseTo((s.homeValue * s.ratePct) / 100 / 12, 2);
    expect(b.property.source).toBe("state");
    expect(b.notes.join(" ")).toMatch(/\$140,000 in 2025/);
    expect(b.notes.join(" ")).toMatch(/recent buyer in Texas paying more/);
  });

  it("adds homeowners' insurance and upkeep, less the insurance an escrow pays", () => {
    const own = estimateBudget(p, settings({ home: owning({ payment: 3_000 }) }), col, place);
    const escrow = estimateBudget(p, settings({ home: owning({ payment: 3_000, escrow: true }) }), col, place);
    expect(line(own, "homeUpkeep").amount).toBeGreaterThan(100);
    expect(line(escrow, "homeUpkeep").amount).toBeCloseTo(
      line(own, "homeUpkeep").amount * (1 - col.spending.owner.insuranceShare),
      1,
    );
    expect(line(escrow, "propertyTax").amount).toBe(0);
    expect(line(escrow, "propertyTax").basis).toMatch(/Paid through your mortgage, about \$5,000 a year/);
    expect(escrow.property.escrowed).toBe(true);
    expect(line(escrow, "homeUpkeep").label).toBe("Home upkeep");
    expect(escrow.total).toBeCloseTo(escrow.linesTotal + 3_000, 2);
  });

  it("does not escrow a paid-off home", () => {
    const b = estimateBudget(p, settings({ home: owning({ payment: 0, escrow: true }) }), col, place);
    expect(line(b, "propertyTax").amount).toBeCloseTo(416.67, 2);
    expect(b.mortgage).toBe(0);
  });

  it("lets an owner override the tax, but ignores a renter's leftover override", () => {
    const overrides = { propertyTax: 300, homeUpkeep: 50 };
    const owner = estimateBudget(p, settings({ home: owning(), overrides }), col, place);
    expect(line(owner, "propertyTax")).toMatchObject({ amount: 300, overridden: true });
    const renter = estimateBudget(p, settings({ overrides }), col, place);
    for (const key of ["utilities", "propertyTax", "homeUpkeep"]) {
      expect(line(renter, key)).toMatchObject({ amount: 0, estimate: 0, overridden: false, basis: "Included in rent" });
    }
    expect(line(renter, "housing").amount).toBe(1700);
  });

  it("keeps a rent override and a utilities override apart when switching between renting and owning", () => {
    const overrides = { housing: 1_800, utilities: 240 };
    const renter = estimateBudget(p, settings({ overrides }), col, place);
    expect(line(renter, "housing")).toMatchObject({ amount: 1_800, overridden: true });
    expect(line(renter, "utilities").amount).toBe(0);

    const owner = estimateBudget(p, settings({ overrides, home: owning({ payment: 2_200 }) }), col, place);
    expect(line(owner, "housing")).toMatchObject({ amount: 0, overridden: false });
    expect(line(owner, "utilities")).toMatchObject({ amount: 240, overridden: true });
    expect(owner.total).toBeCloseTo(owner.linesTotal + 2_200, 2);
    expect(owner.linesTotal).toBeLessThan(renter.linesTotal);
  });

  it("notes a reset-on-sale state and a top-coded home value", () => {
    const ca = { ...place, state: "CA", property: { ratePct: 0.61, homeValue: 2_000_000, source: "zip" as const, capped: true } };
    const b = estimateBudget(profile(300_000, { state: "CA" }), settings({ home: owning() }), col, ca);
    const notes = b.notes.join(" ");
    expect(notes).toMatch(/Proposition 13/);
    expect(notes).toMatch(/off by 10% or more/);
    expect(notes).toMatch(/\$2 million or more/);
    expect(line(b, "propertyTax").basis).toContain("$2,000,000+");
  });

  it("taxes owners in every state", () => {
    for (const code of Object.keys(data.states)) {
      const b = estimateBudget(profile(80_000, { state: code }), settings({ home: owning() }), col);
      const tax = line(b, "propertyTax").amount;
      expect(tax, code).toBeGreaterThan(50);
      expect(tax, code).toBeLessThan(1_500);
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

  it("prices every state as renting, even for an owner, but keeps a car loan", () => {
    const p = profile(95_000);
    const car = [{ id: "c", label: "Car loan", monthly: 400, replaces: "carPayment" as const }];
    const owner = livingByState(p, settings({ home: owning({ payment: 2_500 }), custom: car }), data, col);
    const renter = livingByState(p, settings({ custom: car }), data, col);
    expect(owner).toEqual(renter);
    const tx = owner.find((r) => r.code === "TX")!;
    expect(tx.rent).toBe(col.rent.values.TX[1]);
    expect(tx.expenses).toBeCloseTo(estimateBudget(p, settings({ custom: car }), col).total, 2);
  });
});

const zipTable = JSON.parse(
  readFileSync(new URL("../../dataset/dist/col-zips.json", import.meta.url), "utf8"),
) as ZipTable;

const placeFor = (zip: string): ZipPlace => zipPlace(zip, zipTable.zips[zip]);

describe("ZIP property tax data", () => {
  it("gives every ZIP a rate and home value in range", () => {
    const rows = Object.values(zipTable.zips);
    expect(rows.length).toBeGreaterThan(38_000);
    for (const [zip, row] of Object.entries(zipTable.zips)) {
      const { property } = zipPlace(zip, row);
      expect(property.ratePct, zip).toBeGreaterThan(0);
      expect(property.ratePct, zip).toBeLessThan(5);
      expect(property.homeValue, zip).toBeGreaterThan(10_000);
      expect(property.homeValue, zip).toBeLessThanOrEqual(2_000_000 * 1.2);
      if (property.capped) expect(property.homeValue, zip).toBe(2_000_000);
    }
  });

  it("puts New Jersey above Hawaii and close to the state figures", () => {
    expect(placeFor("08540").property.ratePct).toBeGreaterThan(1.5);
    expect(col.propertyTax.states.NJ.ratePct).toBeGreaterThan(col.propertyTax.states.HI.ratePct * 4);
    for (const st of Object.keys(col.propertyTax.resetOnSale)) expect(col.states).toHaveProperty(st);
  });
});

describe("ZIP prices and sales tax", () => {
  it("uses the metro area's prices and the ZIP's own sales tax", () => {
    const chicago = placeFor("60614");
    expect(chicago.priceArea).toBe("16980");
    expect(chicago.sales.general).toBeGreaterThan(10);
    const b = estimateBudget(profile(90_000, { state: "IL" }), settings(), col, chicago);
    expect(b.priceArea?.key).toBe("16980");
    const area = col.prices.areas["16980"];
    const typical = col.salesTax.areas["16980"];
    const raw = col.spending.bySize.dining[0] * col.spending.levelRatio.moderate.dining *
      (area.otherServices / col.prices.unitedStates.otherServices);
    expect(line(b, "dining").amount).toBeCloseTo(raw * (1 + chicago.sales.general / 100) / (1 + typical.general / 100), 1);
    expect(b.salesTax).toBeGreaterThan(0);
  });

  it("costs more where the sales tax is higher, all else equal", () => {
    const chicago = placeFor("60614");
    const p = profile(90_000, { state: "IL" });
    const low = estimateBudget(p, settings(), col, { ...chicago, sales: { general: 6.25, grocery: 0 } });
    const high = estimateBudget(p, settings(), col, chicago);
    expect(high.total).toBeGreaterThan(low.total);
    expect(high.salesTax).toBeGreaterThan(low.salesTax);
  });
});

describe("livingByZip", () => {
  it("prices an owner as renting in every ZIP", () => {
    const p = profile(120_000, { state: "NJ" });
    const zips = ["08540", "07030", "10001"].map(placeFor);
    const owner = livingByZip(p, settings({ home: owning({ payment: 3_000, value: 900_000 }) }), data, col, zips);
    const renter = livingByZip(p, settings(), data, col, zips);
    expect(Array.from(owner.expenses)).toEqual(Array.from(renter.expenses));
  });

  it("matches the full calculation for a ZIP, local tax included", () => {
    const p = profile(120_000, { state: "PA" });
    const zips = ["19103", "15222", "17101"].map(placeFor);
    const table = livingByZip(p, settings(), data, col, zips);
    zips.forEach((z, i) => {
      const pay = calculate(p, data, z.localTaxes);
      expect(z.localTaxes.length).toBeGreaterThan(0);
      expect(table.takeHome[i]).toBeCloseTo(pay.totals.takeHome / 12, 6);
      const budget = estimateBudget(p, settings(), col, z, prepaidFrom(pay));
      expect(table.expenses[i]).toBeCloseTo(budget.total, 1);
      expect(table.leftOver[i]).toBeCloseTo(table.takeHome[i] - table.expenses[i], 6);
    });
    // Philadelphia's wage tax is about 3.7%; Pittsburgh's earned income tax is 3%, plus the $52 local services tax.
    expect(table.localTax[0] * 12).toBeCloseTo(0.037375 * 120_000, 1);
    expect(table.localTax[1] * 12).toBeCloseTo(0.03 * 120_000 + 52, 1);
  });
});
