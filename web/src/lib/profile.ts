import { z } from "zod";
import { BUDGET_LINES, RENTING } from "@engine";
import type { BudgetSettings, CustomExpense, HomeSettings, PayChange, Profile } from "@engine";

const amount = z.strictObject({
  kind: z.enum(["dollars", "percent"]),
  value: z.number().finite().nonnegative(),
});
const count = z.number().int().min(0).max(20);
const money = z.number().finite().nonnegative();

/** Validates a profile read back from storage, so a bad save cannot break the page. */
export const ProfileSchema = z.strictObject({
  state: z.string().regex(/^[A-Z]{2}$/),
  filingStatus: z.enum(["single", "mfj", "hoh"]),
  age: z.number().int().min(14).max(110),
  dependents: z.strictObject({
    children: count,
    other: count,
    childAges: z.array(z.number().int().min(0).max(16)).max(20).optional(),
  }),
  income: z.discriminatedUnion("kind", [
    z.strictObject({
      kind: z.literal("salary"),
      annual: money,
      hoursPerWeek: z.number().positive().max(168).optional(),
      weeksPerYear: z.number().positive().max(52).optional(),
    }),
    z.strictObject({
      kind: z.literal("hourly"),
      rate: money,
      hoursPerWeek: z.number().positive().max(168),
      weeksPerYear: z.number().positive().max(52),
      overtimeHoursPerWeek: z.number().nonnegative().max(128).optional(),
      overtimeMultiplier: z.number().min(1).max(5).optional(),
    }),
  ]),
  bonus: money,
  /** Missing from profiles saved before tips were an input. */
  tips: money.optional(),
  /** Missing for one earner, and from profiles saved before the spouse was an input. */
  spouse: z
    .strictObject({
      age: z.number().int().min(14).max(110),
      wages: money.optional(),
      traditional401k: amount.optional(),
      roth401k: amount.optional(),
      traditionalIra: amount.optional(),
      rothIra: amount.optional(),
      coveredByWorkplacePlan: z.boolean().optional(),
    })
    .optional(),
  /** Set on the way into the engine from the work ZIP; not normally saved. */
  workLocalTaxes: z.array(z.string().max(60)).max(40).optional(),
  contributions: z.strictObject({
    traditional401k: amount,
    roth401k: amount,
    traditionalIra: amount,
    rothIra: amount,
    hsa: amount,
    hsaCoverage: z.enum(["none", "self", "family"]),
    hsaViaPayroll: z.boolean(),
    healthPremiums: amount,
    fsa: amount,
    commuter: amount,
  }),
  coveredByWorkplacePlan: z.boolean(),
  employer: z.strictObject({
    match: z.array(z.strictObject({ rate: money, upToPercent: z.number().min(0).max(100) })).max(4),
    hsa: money,
    other: money,
  }),
}) satisfies z.ZodType<Profile>;

export const ChangeSchema = z.strictObject({
  amount: z.number().finite(),
  unit: z.enum(["dollars", "percent"]),
  per: z.enum(["year", "hour"]),
}) satisfies z.ZodType<PayChange>;

const HomeSchema = z.strictObject({
  own: z.boolean(),
  value: money.nullable(),
  payment: money.nullable(),
  escrow: z.boolean(),
}) satisfies z.ZodType<HomeSettings>;

export const BudgetSchema = z
  .strictObject({
    level: z.enum(["basic", "moderate", "comfortable"]),
    zip: z.string().regex(/^\d{5}$/).nullable(),
    bedrooms: z.number().int().min(0).max(4).nullable(),
    overrides: z.partialRecord(z.enum(BUDGET_LINES), money),
    custom: z
      .array(
        z.strictObject({
          id: z.string().min(1).max(40),
          label: z.string().max(60),
          monthly: money,
          /** "housing" is from before owning was its own setting: a mortgage that stood in for rent. */
          replaces: z.enum(["housing", "carPayment"]).optional(),
        }),
      )
      .max(40),
    /** Missing from budgets saved before owning was its own setting. */
    home: HomeSchema.optional(),
    /** Missing means "auto". */
    coverage: z.enum(["auto", "employer", "marketplace", "none"]).optional(),
    /** Missing means paid care is needed. */
    childcareNeeded: z.boolean().optional(),
  })
  .transform(({ home, custom, ...rest }): BudgetSettings => {
    // An old mortgage row becomes the home's payment. Its preset was named
    // "Mortgage, property tax and insurance", so the payment is taken as escrowed.
    const payments = custom.filter((c) => c.replaces === "housing");
    const kept = custom.filter((c): c is CustomExpense => c.replaces !== "housing");
    if (home || payments.length === 0) return { ...rest, custom: kept, home: home ?? RENTING };
    // While a mortgage row stood in for rent, the housing line was utilities, so its override moves.
    const { housing, ...overrides } = rest.overrides;
    return {
      ...rest,
      overrides: housing === undefined || overrides.utilities !== undefined ? overrides : { ...overrides, utilities: housing },
      custom: kept,
      home: { own: true, value: null, payment: payments.reduce((a, c) => a + c.monthly, 0), escrow: true },
    };
  }) satisfies z.ZodType<BudgetSettings>;

/** Everything the page remembers between visits. */
export const SavedStateSchema = z.strictObject({
  profile: ProfileSchema,
  change: ChangeSchema,
  pinnedStates: z.array(z.string().regex(/^[A-Z]{2}$/)).max(3),
  /** Missing from inputs saved before the cost-of-living section existed. */
  budget: BudgetSchema.optional(),
  /** Where you work, when it isn't your home ZIP. Its local taxes are looked up on load. */
  workZip: z.string().regex(/^\d{5}$/).nullable().optional(),
  /** A ZIP code chosen for each pinned state, so the comparison counts its local taxes. */
  pinnedZips: z.record(z.string().regex(/^[A-Z]{2}$/), z.string().regex(/^\d{5}$/)).optional(),
});
export type SavedState = z.infer<typeof SavedStateSchema>;

const none = { kind: "dollars", value: 0 } as const;

export const defaultBudget: BudgetSettings = {
  level: "moderate",
  zip: null,
  bedrooms: null,
  overrides: {},
  custom: [],
  home: RENTING,
};

export const defaultState: SavedState = {
  profile: {
    state: "CA",
    filingStatus: "single",
    age: 35,
    dependents: { children: 0, other: 0 },
    income: { kind: "salary", annual: 85_000 },
    bonus: 0,
    contributions: {
      traditional401k: { kind: "percent", value: 6 },
      roth401k: none,
      traditionalIra: none,
      rothIra: none,
      hsa: none,
      hsaCoverage: "none",
      hsaViaPayroll: true,
      // The average worker's share of single coverage (KFF 2025). The page swaps in the
      // household's tier from the cost-of-living data, see suggestedPremium.
      healthPremiums: { kind: "dollars", value: 1_440 },
      fsa: none,
      commuter: none,
    },
    coveredByWorkplacePlan: true,
    employer: { match: [{ rate: 0.5, upToPercent: 6 }], hsa: 0, other: 0 },
  },
  change: { amount: 10, unit: "percent", per: "year" },
  pinnedStates: [],
  budget: defaultBudget,
};
