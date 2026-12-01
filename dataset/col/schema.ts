import { z } from "zod";

/**
 * Raise this whenever a change means older cost-of-living data no longer fits.
 * The app treats stored data from another version as missing.
 */
export const COL_SCHEMA_VERSION = 2;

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
});

/** [state, place name, metro (1) or not (0), rent studio..4br, 0 Small Area FMR or 1 county FMR] */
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
]);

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
}

export function zipPlace(zip: string, row: z.infer<typeof ZipRow>): ZipPlace {
  const [state, name, metro, r0, r1, r2, r3, r4, source] = row;
  return {
    zip,
    state,
    name,
    metro: metro === 1,
    rents: [r0, r1, r2, r3, r4],
    rentSource: source === 0 ? "zip" : "county",
  };
}
