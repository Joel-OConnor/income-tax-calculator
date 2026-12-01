import type {
  BudgetLevel,
  CostOfLiving,
  FoodGroup,
  SpendingKey,
  ZipPlace,
} from "../../dataset/col/schema.ts";
import { calculate } from "./calculate.ts";
import { compareStates } from "./derive.ts";
import { childAges } from "./state.ts";
import type { Breakdown, Bundle, Profile } from "./types.ts";

export type { BudgetLevel, CostOfLiving, ZipPlace };

export const BUDGET_LINES = [
  "housing",
  "groceries",
  "dining",
  "phoneInternet",
  "carCosts",
  "carPayment",
  "transit",
  "health",
  "childcare",
  "household",
  "personal",
  "entertainment",
  "lifeInsurance",
] as const;
export type BudgetLineKey = (typeof BUDGET_LINES)[number];

/** A monthly expense the person adds themselves, like a student loan or a mortgage. */
export interface CustomExpense {
  id: string;
  label: string;
  monthly: number;
  /**
   * An estimate this expense stands in for. A mortgage replaces rent, leaving
   * utilities, and stays where the home is. A car loan replaces the estimate
   * for buying a car, and moves with you.
   */
  replaces?: "housing" | "carPayment";
}

/**
 * Monthly money already taken out of pay before take-home that pays for
 * something a budget line also counts, so the line can leave it out.
 */
export interface Prepaid {
  /** HSA and health FSA contributions. */
  health: number;
  /** Pre-tax commuter benefits. */
  transit: number;
}

/** What the pay calculation already set aside for health and commuting, monthly. */
export function prepaidFrom(breakdown: Breakdown): Prepaid {
  const c = breakdown.contributions;
  return { health: (c.hsa + c.fsa) / 12, transit: c.commuter / 12 };
}

const NONE: Prepaid = { health: 0, transit: 0 };

export interface BudgetSettings {
  level: BudgetLevel;
  /** ZIP code whose rent to use. Null for the state average. */
  zip: string | null;
  /** Bedrooms, 0 (a studio) to 4. Null to pick from the household and level. */
  bedrooms: number | null;
  /** Monthly amounts that replace an estimate. */
  overrides: Partial<Record<BudgetLineKey, number>>;
  custom: CustomExpense[];
}

export interface BudgetLine {
  key: BudgetLineKey;
  label: string;
  /** The estimate for this place, household and level, monthly. */
  estimate: number;
  /** What the budget uses: the override when there is one, else the estimate. */
  amount: number;
  overridden: boolean;
  /** How the estimate was made, in a few words. */
  basis: string;
}

export interface Budget {
  /** The state whose prices were used. */
  state: string;
  /** The ZIP code whose rent was used, when one was given and found. */
  place: ZipPlace | null;
  bedrooms: number;
  householdSize: number;
  lines: BudgetLine[];
  /** Sum of the lines, overrides included. */
  linesTotal: number;
  customTotal: number;
  /** Everything, monthly. */
  total: number;
  /** Things about this estimate worth saying, such as a gap in the data. */
  notes: string[];
}

const LABELS: Record<BudgetLineKey, string> = {
  housing: "Rent and utilities",
  groceries: "Groceries",
  dining: "Eating out",
  phoneInternet: "Phone and internet",
  carCosts: "Gas, insurance and car upkeep",
  carPayment: "Car payment or saving for one",
  transit: "Transit, rideshare and travel",
  health: "Health care out of pocket",
  childcare: "Childcare",
  household: "Household supplies and furniture",
  personal: "Clothing and personal care",
  entertainment: "Entertainment and pets",
  lifeInsurance: "Life insurance",
};

const FOOD_PLAN = { basic: "low", moderate: "moderate", comfortable: "liberal" } as const;
const PLAN_NAME = { low: "low-cost", moderate: "moderate-cost", liberal: "liberal" } as const;
const BEDROOM_NAME = ["studio", "1-bedroom", "2-bedroom", "3-bedroom", "4-bedroom"];
const CHILDCARE_AGE = ["infant", "toddler", "preschool", "school-age"];

/** The household the budget is for: adults, other dependents and each child's age. */
export function household(profile: Profile) {
  const adults = profile.filingStatus === "mfj" ? 2 : 1;
  const others = profile.dependents.other;
  const children = childAges(profile);
  return { adults, others, children, size: adults + others + children.length };
}

/**
 * Bedrooms for the household at a level. A moderate budget gives adults one
 * bedroom and children a second or third. Basic puts a single adult in a
 * studio, and comfortable adds a room.
 */
export function defaultBedrooms(profile: Profile, level: BudgetLevel): number {
  const { adults, others, children } = household(profile);
  const dependents = others + children.length;
  const standard = dependents === 0 ? 1 : dependents <= 2 ? 2 : dependents <= 4 ? 3 : 4;
  if (level === "basic") return adults === 1 && dependents === 0 ? 0 : standard;
  if (level === "comfortable") return Math.min(4, standard + 1);
  return standard;
}

function adultFood(age: number): [FoodGroup, FoodGroup] {
  if (age <= 13) return ["f12_13", "m12_13"];
  if (age <= 18) return ["f14_18", "m14_18"];
  if (age <= 50) return ["f19_50", "m19_50"];
  if (age <= 70) return ["f51_70", "m51_70"];
  return ["f71", "m71"];
}

function childFood(age: number): FoodGroup[] {
  if (age <= 1) return ["child1"];
  if (age <= 3) return ["child2_3"];
  if (age <= 5) return ["child4_5"];
  if (age <= 8) return ["child6_8"];
  if (age <= 11) return ["child9_11"];
  return adultFood(age);
}

/** Which childcare price applies at an age, or null at 13 and over. */
function childcareAge(age: number): number | null {
  if (age < 2) return 0;
  if (age < 3) return 1;
  if (age < 5) return 2;
  if (age < 13) return 3;
  return null;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: number[]) => sum(values) / values.length;
const cents = (n: number) => Math.round(n * 100) / 100;
const dollars = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

/**
 * Monthly living costs for the profile's household, at the given ZIP code or
 * the state average.
 *
 * Rent comes from HUD's fair market rents, groceries from USDA's food plans
 * and childcare from DOL's survey of childcare prices. Everything else starts
 * from what households of the same size spent nationally (BLS Consumer
 * Expenditure Survey), scaled to the level and, for things whose prices differ
 * by state, by BEA's regional price parities. Health insurance and retirement
 * saving are left out because take-home pay already has them taken out.
 */
export function estimateBudget(
  profile: Profile,
  settings: BudgetSettings,
  col: CostOfLiving,
  place: ZipPlace | null = null,
  prepaid: Prepaid = NONE,
): Budget {
  const state = place?.state ?? profile.state;
  const { adults, others, children, size } = household(profile);
  const level = settings.level;
  const notes: string[] = [];

  const rpp = col.rpp.values[state];
  const us = col.rpp.unitedStates;
  const goods = rpp ? rpp.goods / us.goods : 1;
  const services = rpp ? rpp.otherServices / us.otherServices : 1;
  const utilityPrices = rpp ? rpp.utilities / us.utilities : 1;
  const owns = settings.custom.some((c) => c.replaces === "housing");
  const carLoan = settings.custom.some((c) => c.replaces === "carPayment");

  // Housing.
  const bedrooms = Math.min(4, Math.max(0, settings.bedrooms ?? defaultBedrooms(profile, level)));
  const rents = place?.rents ?? col.rent.values[state];
  const housing = rents?.[bedrooms] ?? 0;
  const rentWhere = place
    ? `${place.name || place.zip}, ${place.state} ${place.rentSource === "zip" ? place.zip : "county"}`
    : `${col.states[state] ?? state} average`;

  // Groceries: each person's cost in the USDA plan, adjusted for household size and local prices.
  const plan = col.food.plans[FOOD_PLAN[level]];
  const people = [
    ...Array.from({ length: adults }, () => adultFood(profile.age)),
    ...Array.from({ length: others }, () => adultFood(35)),
    ...children.map(childFood),
  ];
  const sizeFactor = col.food.sizeAdjustment.find((s) => size <= s.upTo)?.factor ?? 1;
  const foodFactor = col.food.stateFactor[state] ?? goods;
  const groceries = sum(people.map((groups) => mean(groups.map((g) => plan[g])))) * sizeFactor * foodFactor;

  // Lines from national spending by household size.
  const sizeIndex = Math.min(size, 5) - 1;
  const spent = (key: SpendingKey) =>
    col.spending.bySize[key][sizeIndex] * col.spending.levelRatio[level][key];
  const insurance = col.autoInsurance.values[state];
  const insuranceFactor = insurance ? insurance / col.autoInsurance.countrywide : 1;

  // Childcare for each child under 13, at a center, or at a home daycare on a basic budget.
  const kind = level === "basic" ? "family" : "center";
  const other = kind === "family" ? "center" : "family";
  const national = col.childcare.nationalMedian;
  let childcare = 0;
  let borrowed = false;
  let filled = false;
  for (const age of children) {
    const i = childcareAge(age);
    if (i === null) continue;
    const prices = col.childcare.values[state];
    const own = prices?.[kind]?.monthly[i];
    const alt = prices?.[other]?.monthly[i];
    if (own != null) {
      childcare += own;
    } else if (alt != null && national[kind][i] != null && national[other][i] != null) {
      // The state's price for the other kind of care, scaled by how the two compare nationally.
      childcare += alt * (national[kind][i]! / national[other][i]!);
      borrowed = true;
    } else {
      childcare += national[kind][i] ?? 0;
      filled = true;
    }
  }
  const stateName = col.states[state] ?? state;
  const kindName = kind === "center" ? "center" : "home daycare";
  if (borrowed) {
    notes.push(
      `${stateName} has no recent ${kindName} price for some ages, so those use its ${other === "center" ? "center" : "home daycare"} price scaled by the national difference.`,
    );
  }
  if (filled) {
    notes.push(`Childcare uses the national median where ${stateName} has no survey price for that age.`);
  }

  const health = spent("health");
  const transit = spent("transit");
  const fromPay = (n: number) => `, less ${dollars(n)} a month set aside from pay`;

  const estimates: Record<BudgetLineKey, [number, string]> = {
    housing: owns
      ? [
          spent("utilities") * utilityPrices,
          "Energy and water only, since your home payment is below. National spending, adjusted for local prices",
        ]
      : [housing, `HUD fair market rent, ${BEDROOM_NAME[bedrooms]}, ${rentWhere}`],
    groceries: [groceries, `USDA ${PLAN_NAME[FOOD_PLAN[level]]} food plan for ${size} ${size === 1 ? "person" : "people"}`],
    dining: [spent("dining") * services, "National spending, adjusted for local prices"],
    phoneInternet: [spent("phone") + col.spending.internet, "National spending on phone and internet service"],
    carCosts: [
      spent("gasoline") + spent("vehicleUpkeep") * services + spent("vehicleInsurance") * insuranceFactor,
      "National spending, with the state's average auto insurance",
    ],
    carPayment: carLoan
      ? [0, "Your car loan is below"]
      : [spent("vehiclePurchase"), "National spending on buying and financing cars"],
    transit: [
      Math.max(0, transit - prepaid.transit),
      "National spending on fares, including air travel" +
        (prepaid.transit > 0 ? fromPay(Math.min(transit, prepaid.transit)) : ""),
    ],
    health: [
      Math.max(0, health - prepaid.health),
      "National spending on care and drugs, not premiums" +
        (prepaid.health > 0 ? fromPay(Math.min(health, prepaid.health)) : ""),
    ],
    childcare: [
      childcare,
      children.some((a) => a < 13)
        ? `DOL median ${kind === "center" ? "center" : "home daycare"} price, ${children
            .map(childcareAge)
            .filter((i): i is number => i !== null)
            .map((i) => CHILDCARE_AGE[i])
            .join(", ")}`
        : "No children under 13",
    ],
    household: [spent("household") * goods, "National spending, adjusted for local prices"],
    personal: [spent("personal") * goods, "National spending, adjusted for local prices"],
    entertainment: [spent("entertainment") * services, "National spending, adjusted for local prices"],
    lifeInsurance: [spent("lifeInsurance"), "National spending"],
  };

  const lines = BUDGET_LINES.map((key): BudgetLine => {
    const [estimate, basis] = estimates[key];
    const override = settings.overrides[key];
    const overridden = override !== undefined;
    return {
      key,
      label: key === "housing" && owns ? "Utilities" : LABELS[key],
      estimate: cents(estimate),
      amount: cents(overridden ? override : estimate),
      overridden,
      basis,
    };
  });

  const linesTotal = cents(sum(lines.map((l) => l.amount)));
  const customTotal = cents(sum(settings.custom.map((c) => c.monthly)));
  return {
    state,
    place,
    bedrooms,
    householdSize: size,
    lines,
    linesTotal,
    customTotal,
    total: cents(linesTotal + customTotal),
    notes,
  };
}

export interface StateLiving {
  code: string;
  name: string;
  /** Monthly take-home pay with this state's income tax. */
  takeHome: number;
  /** Monthly living costs at the state's average prices, plus your own expenses. */
  expenses: number;
  /** What is left each month. Negative when costs are higher than pay. */
  leftOver: number;
  rent: number;
}

/**
 * Take-home pay, living costs and what is left over, in every state.
 * Each state uses its average rent and prices at the chosen level. Your own
 * expenses come along, since debts move with you, except a home payment, which
 * stays with the home: every state gets its own rent instead. Overrides of the
 * estimates do not come along, since they describe where you live now.
 */
export function livingByState(
  profile: Profile,
  settings: BudgetSettings,
  bundle: Bundle,
  col: CostOfLiving,
): StateLiving[] {
  const portable: BudgetSettings = {
    ...settings,
    zip: null,
    overrides: {},
    custom: settings.custom.filter((c) => c.replaces !== "housing"),
  };
  // Contributions do not depend on the state, so one calculation covers them.
  const prepaid = prepaidFrom(calculate(profile, bundle));
  return compareStates(profile, bundle)
    .filter((s) => s.code in col.states)
    .map((s) => {
      const budget = estimateBudget({ ...profile, state: s.code }, portable, col, null, prepaid);
      const takeHome = s.takeHome / 12;
      return {
        code: s.code,
        name: s.name,
        takeHome: cents(takeHome),
        expenses: budget.total,
        leftOver: cents(takeHome - budget.total),
        rent: budget.lines[0].amount,
      };
    });
}
