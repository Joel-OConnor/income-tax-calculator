import { z } from "zod";

/**
 * Raise this whenever a change means older cost-of-living data no longer fits.
 * The app treats stored data from another version as missing.
 */
export const COL_SCHEMA_VERSION = 5;

const money = z.number().nonnegative();
const StateCode = z.string().regex(/^[A-Z]{2}$/);
const Source = z.strictObject({ name: z.string().min(1), url: z.url() });

/** Citation fields carried by every group of values, as in the tax files. */
const citation = {
  cites: z.array(z.string()).min(1),
  section: z.string().optional(),
  confidence: z.enum(["primary", "secondary", "unverified"]),
  note: z.string().optional(),
};
const group = <S extends z.ZodRawShape>(shape: S) => z.strictObject({ ...citation, ...shape });

/** Studio through four bedrooms. */
const Rents = z.tuple([money, money, money, money, money]);
/** One person through five or more. */
const BySize = z.tuple([money, money, money, money, money]);
/** Infant, toddler, preschool, school age. Null where the survey has no price. */
const ByChildAge = z.tuple([money.nullable(), money.nullable(), money.nullable(), money.nullable()]);

export const FOOD_GROUPS = [
  "child1",
  "child2_3",
  "child4_5",
  "child6_8",
  "child9_11",
  "f12_13",
  "f14_18",
  "f19_50",
  "f51_70",
  "f71",
  "m12_13",
  "m14_18",
  "m19_50",
  "m51_70",
  "m71",
] as const;
export type FoodGroup = (typeof FOOD_GROUPS)[number];
const FoodPlan = z.record(z.enum(FOOD_GROUPS), money);

/** Budget lines built from the Consumer Expenditure Survey. */
export const SPENDING_KEYS = [
  "dining",
  "alcohol",
  "phone",
  "gasoline",
  "vehicleUpkeep",
  "vehicleInsurance",
  "vehiclePurchase",
  "transit",
  "health",
  "household",
  "personal",
  "entertainment",
  "lifeInsurance",
  "utilities",
  "homeUpkeep",
] as const;
export type SpendingKey = (typeof SPENDING_KEYS)[number];
const BySpendingKey = <T extends z.ZodType>(value: T) => z.record(z.enum(SPENDING_KEYS), value);

export const BUDGET_LEVELS = ["basic", "moderate", "comfortable"] as const;
export type BudgetLevel = (typeof BUDGET_LEVELS)[number];

const Rpp = z.strictObject({
  allItems: money,
  goods: money,
  rents: money,
  utilities: money,
  otherServices: money,
});

/** Effective property tax rate in percent and median owner-occupied home value in dollars. */
const PropertyFigures = z.strictObject({
  ratePct: z.number().positive().max(5),
  homeValue: money,
  medianTax: money,
  ownerShare: z.number().min(0).max(100),
});

/** Survey lines that change with where you live: rural areas drive more, big cities ride transit more. */
export const TRANSPORT_KEYS = ["gasoline", "vehicleUpkeep", "vehicleInsurance", "vehiclePurchase", "transit"] as const;
export type TransportKey = (typeof TRANSPORT_KEYS)[number];
const TransportFactors = z.record(z.enum(TRANSPORT_KEYS), z.number().positive());

/** Combined state and local sales tax, percents (8.875 means 8.875%). */
const SalesRates = z.strictObject({ general: z.number().min(0).max(15), grocery: z.number().min(0).max(15) });

const ChildcarePrices = z.strictObject({ year: z.number().int(), monthly: ByChildAge });

/** State and national figures. Small enough to send to the browser. */
export const CostOfLiving = z.strictObject({
  schemaVersion: z.literal(COL_SCHEMA_VERSION),
  /** The month every dollar figure is expressed in, as YYYY-MM. Rents are HUD's fiscal year. */
  priceMonth: z.string().regex(/^\d{4}-\d{2}$/),
  sources: z.record(z.string(), Source),
  states: z.record(StateCode, z.string()),
  rent: group({ fiscalYear: z.number().int(), values: z.record(StateCode, Rents) }),
  food: group({
    month: z.string(),
    plans: z.strictObject({ thrifty: FoodPlan, low: FoodPlan, moderate: FoodPlan, liberal: FoodPlan }),
    /** Factor for household size, for the first entry whose `upTo` covers it. */
    sizeAdjustment: z.array(z.strictObject({ upTo: z.number().int().positive(), factor: z.number().positive() })),
    referenceFamily: z.record(z.string(), money),
    /** Used in place of the goods price parity where USDA publishes its own prices. */
    stateFactor: z.record(StateCode, z.number().positive()),
  }),
  spending: group({
    year: z.number().int(),
    people: BySize,
    /** Monthly dollars by household size. */
    bySize: BySpendingKey(BySize),
    /** Monthly dollars, the same for every household. */
    internet: money,
    /** Multiplier on `bySize` for each budget level. */
    levelRatio: z.strictObject({
      basic: BySpendingKey(z.number().positive()),
      moderate: BySpendingKey(z.number().positive()),
      comfortable: BySpendingKey(z.number().positive()),
    }),
    /** Owners' adjustments: `homeUpkeep` is per owner, and `utilities` is an all-household mean. */
    owner: z.strictObject({
      /** What owners spend on utilities for their home over the all-household `utilities` line. */
      utilitiesFactor: z.number().positive(),
      /** Homeowners insurance's share of `homeUpkeep`, the part a mortgage escrow pays. */
      insuranceShare: z.number().min(0).max(1),
    }),
  }),
  childcare: group({
    values: z.record(
      StateCode,
      z.strictObject({ center: ChildcarePrices.optional(), family: ChildcarePrices.optional() }),
    ),
    nationalMedian: z.strictObject({ center: ByChildAge, family: ByChildAge }),
  }),
  rpp: group({ year: z.number().int(), unitedStates: Rpp, values: z.record(StateCode, Rpp) }),
  autoInsurance: group({ year: z.number().int(), countrywide: money, values: z.record(StateCode, money) }),
  /** The share of calories eaten away from home, which groceries leave out when the budget has eating out. */
  foodAway: group({ calorieShare: z.number().min(0).max(1), years: z.string() }),
  /**
   * Spending on getting around outside urban areas and in urban areas by size (under 100,000 up to
   * 5 million or more, six classes), over the national average.
   */
  transport: group({ year: z.number().int(), rural: TransportFactors, urban: z.array(TransportFactors).length(6) }),
  /** Each state's gasoline price over the U.S. average. */
  gasoline: group({ year: z.number().int(), values: z.record(StateCode, z.number().positive()) }),
  /** NAIC average premiums: owners (HO-3) yearly, used as a ratio, and renters (HO-4) monthly in priceMonth dollars. */
  homeInsurance: group({
    year: z.number().int(),
    countrywide: z.strictObject({ owners: money, renters: money }),
    owners: z.record(StateCode, money),
    rentersMonthly: z.record(StateCode, money),
  }),
  /** What coverage bought outside work costs, and the premium tax credit that lowers it. */
  healthInsurance: z.strictObject({
    /** Monthly benchmark (second-lowest silver) premium for a 40-year-old. */
    benchmark: group({ year: z.number().int(), unitedStates: money, values: z.record(StateCode, money) }),
    ageCurve: group({
      /** Premium ratio by age, index 0 to 64 (64 and older). */
      default: z.array(z.number().positive()).length(65),
      /** States that do not rate by age. */
      communityRated: z.array(StateCode),
    }),
    credit: group({
      year: z.number().int(),
      /** [from %, to % of the poverty line, initial %, final % of income]. */
      bands: z.array(z.tuple([z.number(), z.number(), z.number(), z.number()])).min(1),
    }),
    /** [one person, each additional person], yearly. */
    povertyLine: group({
      year: z.number().int(),
      contiguous: z.tuple([money, money]),
      AK: z.tuple([money, money]),
      HI: z.tuple([money, money]),
    }),
    medicaid: group({ limitPct: z.number().positive(), notExpanded: z.array(StateCode) }),
    /** Average yearly worker contribution to employer coverage. */
    employer: group({ year: z.number().int(), single: money, family: money }),
  }),
  /**
   * Price levels by metro area (CBSA code) and for each state's nonmetro part ("NM-OH").
   * A ZIP's `priceArea` is one of these keys.
   */
  prices: group({
    year: z.number().int(),
    unitedStates: Rpp,
    areas: z.record(z.string(), Rpp.extend({ name: z.string() })),
  }),
  /** Population-weighted average sales tax for the nation, each state and each price area. */
  salesTax: group({
    effective: z.string(),
    national: SalesRates,
    states: z.record(StateCode, SalesRates),
    areas: z.record(z.string(), SalesRates),
  }),
  /** Property tax for owners. Each ZIP's own rate and home value are in the ZIP table. */
  propertyTax: group({
    rateYears: z.string(),
    valueYear: z.number().int(),
    national: PropertyFigures,
    states: z.record(StateCode, PropertyFigures),
    /** States whose assessment limits end on sale, with a sentence saying how. */
    resetOnSale: z.record(StateCode, z.string().min(1)),
    /** Relief paid apart from the bill and recent law changes, by state. */
    notes: z.record(StateCode, z.array(z.string().min(1))),
  }),
});

/**
 * [state, place name, metro (1) or not (0), rent studio..4br, 0 Small Area FMR or 1 county FMR,
 *  price area, sales tax % on general goods, sales tax % on groceries, local income tax keys, population,
 *  property tax rate %, median home value, property source 0-4, home value capped (1) or not (0),
 *  percent of people in an urban area, size class 0-5 of the main urban area]
 */
export const ZipRow = z.tuple([
  StateCode,
  z.string(),
  z.union([z.literal(0), z.literal(1)]),
  money,
  money,
  money,
  money,
  money,
  z.union([z.literal(0), z.literal(1)]),
  z.string(),
  z.number().min(0).max(15),
  z.number().min(0).max(15),
  z.array(z.string()),
  z.number().int().nonnegative(),
  z.number().positive().max(5),
  money,
  z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3), z.literal(4)]),
  z.union([z.literal(0), z.literal(1)]),
  z.number().int().min(0).max(100),
  z.number().int().min(0).max(5),
]);

/** How much of a ZIP's property tax rate is its own, from most to least. */
export const PROPERTY_SOURCES = ["zip", "blend", "county", "area", "state"] as const;
export type PropertySource = (typeof PROPERTY_SOURCES)[number];

/** A place's property tax for owners. */
export interface PlaceProperty {
  /** Effective rate in percent of home value (0.94 means 0.94%). */
  ratePct: number;
  /** Median value of owner-occupied homes, 2025 dollars. */
  homeValue: number;
  /**
   * "zip" mostly its own rate, "blend" with its county, "county" mostly its county, "area" the
   * average of nearby ZIPs (a ZIP with no ZCTA), "state" the state's.
   */
  source: PropertySource;
  /** True where Census reports the median only as $2,000,000 or more. */
  capped: boolean;
}

/** Rent and place name by ZIP code. Kept on the server and looked up one ZIP at a time. */
export const ZipTable = z.strictObject({
  schemaVersion: z.literal(COL_SCHEMA_VERSION),
  fiscalYear: z.number().int(),
  sources: z.record(z.string(), Source),
  columns: z.array(z.string()),
  note: z.string(),
  zips: z.record(z.string().regex(/^\d{5}$/), ZipRow),
});

export type CostOfLiving = z.infer<typeof CostOfLiving>;
export type ZipTable = z.infer<typeof ZipTable>;

/** One ZIP code, as the app's lookup returns it. */
export interface ZipPlace {
  zip: string;
  state: string;
  name: string;
  metro: boolean;
  /** Studio through four bedrooms, monthly. */
  rents: [number, number, number, number, number];
  rentSource: "zip" | "county";
  /** Key of CostOfLiving `prices.areas`. */
  priceArea: string;
  /** Combined state and local sales tax, percents. */
  sales: { general: number; grocery: number };
  /** Keys of the tax bundle's `localTaxes` that residents pay. */
  localTaxes: string[];
  /** ACS 2020-2024 population of the ZIP's ZCTA; 0 for a ZIP with no ZCTA. */
  population: number;
  property: PlaceProperty;
  /**
   * Share of the ZIP's people in an urban area (0 to 1) and the size class (0 to 5) of the main one.
   * Missing on places built before schema 5, which then use national transportation spending.
   */
  urban?: { share: number; size: number };
}

export function zipPlace(zip: string, row: z.infer<typeof ZipRow>): ZipPlace {
  const [state, name, metro, r0, r1, r2, r3, r4, source, priceArea, general, grocery, localTaxes, population] = row;
  const [ratePct, homeValue, propertySource, capped, urbanPct, urbanSize] = [row[14], row[15], row[16], row[17], row[18], row[19]];
  return {
    zip,
    state,
    name,
    metro: metro === 1,
    rents: [r0, r1, r2, r3, r4],
    rentSource: source === 0 ? "zip" : "county",
    priceArea,
    sales: { general, grocery },
    localTaxes,
    population,
    property: { ratePct, homeValue, source: PROPERTY_SOURCES[propertySource], capped: capped === 1 },
    urban: { share: urbanPct / 100, size: urbanSize },
  };
}
