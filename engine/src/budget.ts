import type {
  BudgetLevel,
  CostOfLiving,
  FoodGroup,
  PropertySource,
  SpendingKey,
  TransportKey,
  ZipPlace,
} from "../../dataset/col/schema.ts";
import { calculate } from "./calculate.ts";
import { compareStates } from "./derive.ts";
import { childAges } from "./state.ts";
import type { Breakdown, Bundle, Profile } from "./types.ts";

export type { BudgetLevel, CostOfLiving, ZipPlace };

export const BUDGET_LINES = [
  "housing",
  "utilities",
  "propertyTax",
  "homeUpkeep",
  "rentersInsurance",
  "groceries",
  "dining",
  "alcohol",
  "phoneInternet",
  "carCosts",
  "carPayment",
  "transit",
  "healthInsurance",
  "health",
  "childcare",
  "household",
  "personal",
  "entertainment",
  "lifeInsurance",
] as const;
export type BudgetLineKey = (typeof BUDGET_LINES)[number];

/** A monthly expense the person adds themselves, like a student loan or a car loan. */
export interface CustomExpense {
  id: string;
  label: string;
  monthly: number;
  /** An estimate this expense stands in for: a car loan replaces the estimate for buying a car. */
  replaces?: "carPayment";
}

/** Whether you own your home, and what you pay for it. */
export interface HomeSettings {
  own: boolean;
  /** What the home is worth, for property tax. Null for the area's median. */
  value: number | null;
  /** Monthly mortgage payment. 0 when paid off, null when not given. */
  payment: number | null;
  /** The payment includes property tax and homeowners insurance. */
  escrow: boolean;
}

export const RENTING: HomeSettings = { own: false, value: null, payment: null, escrow: false };

/**
 * Monthly money already taken out of pay before take-home that pays for
 * something a budget line also counts, so the line can leave it out.
 */
export interface Prepaid {
  /** HSA and health FSA contributions. */
  health: number;
  /** Pre-tax commuter benefits. */
  transit: number;
  /** Health insurance premiums taken from pay, monthly. Missing counts as none. */
  premiums?: number;
  /** Yearly household income for the premium tax credit (federal AGI). Missing means no credit is figured. */
  income?: number;
}

/** What the pay calculation already set aside for health and commuting, monthly, and the income the premium tax credit uses. */
export function prepaidFrom(breakdown: Breakdown): Prepaid {
  const c = breakdown.contributions;
  return {
    health: (c.hsa + c.fsa) / 12,
    transit: c.commuter / 12,
    premiums: c.healthPremiums / 12,
    income: breakdown.federal.agi,
  };
}

/**
 * Where health insurance comes from. "auto" (the default) reads the premiums taken from pay:
 * some means coverage through work, none means a plan bought on the marketplace.
 */
export type HealthCoverage = "auto" | "employer" | "marketplace" | "none";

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
  home: HomeSettings;
  /** Where health insurance comes from. Missing means "auto". */
  coverage?: HealthCoverage;
  /**
   * Whether children under 13 need full-time paid care. Missing means yes, as if every adult in
   * the home works. False when a parent or relative is at home with them.
   */
  childcareNeeded?: boolean;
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
  /** The sales tax inside `amount`, monthly. */
  salesTax: number;
}

/**
 * The share of each line that pays the general sales tax (groceries pay the
 * grocery rate on all of it). Rent, insurance, health care, childcare, fares,
 * gasoline and phone service are left out: they are exempt in most states or
 * carry their own excise taxes instead. The rest are rough splits of the survey
 * items each line holds between taxable goods and untaxed services.
 */
const TAXABLE: Record<BudgetLineKey, number> = {
  housing: 0,
  utilities: 0,
  propertyTax: 0,
  homeUpkeep: 0.1, // mostly insurance and labor; some materials
  rentersInsurance: 0,
  groceries: 1,
  dining: 1,
  alcohol: 1,
  phoneInternet: 0,
  carCosts: 0, // upkeep is handled on its own below
  carPayment: 0.9, // purchases are taxed; the finance charges in the line are not
  transit: 0,
  healthInsurance: 0,
  health: 0,
  childcare: 0,
  household: 0.7,
  personal: 0.7,
  entertainment: 0.5,
  lifeInsurance: 0,
};
/** Parts are taxed, labor often isn't. */
const UPKEEP_TAXABLE = 0.5;

/** Property tax for the home, whether or not you own it. */
export interface BudgetProperty {
  /** Effective rate in percent of home value. */
  ratePct: number;
  /** The value taxed: yours when given, else the area's median. */
  homeValue: number;
  /** The area's median value of owner-occupied homes, 2025 dollars. */
  typicalValue: number;
  valueIsYours: boolean;
  /** How local the rate is: a ZIP's own down to the state's (always the state's when no ZIP is set). */
  source: PropertySource;
  /** Census reports the area's median value only as $2,000,000 or more. */
  capped: boolean;
  /** Property tax at this rate and value, monthly. */
  monthly: number;
  /** Paid through the mortgage payment rather than on its own line. */
  escrowed: boolean;
}

/** Health insurance in the budget: where it comes from and, for a marketplace plan, what it costs. */
export interface BudgetCoverage {
  kind: "employer" | "marketplace" | "none";
  /** True when the kind was read from the premiums in pay rather than chosen. */
  auto: boolean;
  /** The household's benchmark silver plan before any credit, monthly. 0 unless marketplace. */
  fullPremium: number;
  /** Premium tax credit, monthly. */
  credit: number;
  /** What the household pays, monthly: the budget line's estimate. */
  premium: number;
  /** Household income as a percent of the poverty line, or null when the income isn't known. */
  povertyPct: number | null;
  /** Income low enough for Medicaid in a state that expanded it, so no premium. */
  medicaid: boolean;
}

export interface Budget {
  /** The state whose prices were used. */
  state: string;
  /** Where prices come from: a metro area, a state's area outside metros, or the state. */
  priceArea: { key: string; name: string } | null;
  /** Sales tax used, percents: the ZIP's combined rate, or the state's average. */
  salesRates: { general: number; grocery: number };
  /** Sales tax inside the lines, monthly. */
  salesTax: number;
  /** The ZIP code whose rent was used, when one was given and found. */
  place: ZipPlace | null;
  bedrooms: number;
  householdSize: number;
  lines: BudgetLine[];
  /** Sum of the lines, overrides included. */
  linesTotal: number;
  customTotal: number;
  /** Monthly mortgage payment: 0 when renting or paid off, null when you own and haven't given it. */
  mortgage: number | null;
  property: BudgetProperty;
  coverage: BudgetCoverage;
  /** Everything, monthly. */
  total: number;
  /** Things about this estimate worth saying, such as a gap in the data. */
  notes: string[];
}

const LABELS: Record<BudgetLineKey, string> = {
  housing: "Rent and utilities",
  utilities: "Utilities",
  propertyTax: "Property tax",
  homeUpkeep: "Home insurance and upkeep",
  rentersInsurance: "Renter's insurance",
  groceries: "Groceries",
  dining: "Eating out",
  alcohol: "Alcohol",
  phoneInternet: "Phone and internet",
  carCosts: "Gas, insurance and car upkeep",
  carPayment: "Car payment or saving for one",
  transit: "Transit, rideshare and travel",
  healthInsurance: "Health insurance (not through work)",
  health: "Health care out of pocket",
  childcare: "Childcare",
  household: "Household supplies and furniture",
  personal: "Clothing and personal care",
  entertainment: "Entertainment and pets",
  lifeInsurance: "Life insurance",
};

/** Lines only owners pay on their own; a renter's rent covers them. */
const OWNER_LINES = new Set<BudgetLineKey>(["utilities", "propertyTax", "homeUpkeep"]);

const PROPERTY_WHERE: Record<BudgetProperty["source"], string> = {
  zip: "what owners in this ZIP report paying",
  blend: "what owners in this ZIP and its county report paying",
  county: "what owners in this county report paying",
  area: "what owners in nearby ZIPs report paying",
  state: "what owners in the state report paying",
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

/** "a big city", "a small town" and so on, for a ZIP's mix of urban and rural people. */
function areaName(urban: { share: number; size: number }): string {
  if (urban.share < 0.5) return "a mostly rural area";
  return ["a small urban area", "a city of 100,000 to 250,000", "a metro of 250,000 to 1 million", "a metro of 1 to 2.5 million", "a metro of 2.5 to 5 million", "a metro of 5 million or more"][urban.size] ?? "an urban area";
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);
const mean = (values: number[]) => sum(values) / values.length;
const cents = (n: number) => Math.round(n * 100) / 100;
const dollars = (n: number) => "$" + Math.round(n).toLocaleString("en-US");

/**
 * A typical yearly premium for coverage through work: the average worker's
 * contribution for single coverage when the household is one person, family
 * coverage otherwise (KFF Employer Health Benefits Survey). A starting point
 * for the premiums input, not an estimate of anyone's plan.
 */
export function suggestedPremium(profile: Profile, col: CostOfLiving): { annual: number; tier: "single" | "family"; year: number } {
  const e = col.healthInsurance.employer;
  const tier = household(profile).size === 1 ? "single" : "family";
  return { annual: tier === "single" ? e.single : e.family, tier, year: e.year };
}

/**
 * The household's benchmark (second-lowest silver) marketplace premium and premium tax
 * credit, monthly. The 40-year-old benchmark is scaled by each person's age rating; only
 * the three oldest children under 21 are charged. The credit caps what the household pays
 * at the 2026 applicable percentage of income between 100% and 400% of the poverty line.
 */
function marketplace(
  profile: Profile,
  state: string,
  col: CostOfLiving,
  income: number | undefined,
): Omit<BudgetCoverage, "kind" | "auto"> {
  const hi = col.healthInsurance;
  const { adults, others, children, size } = household(profile);
  const curve = hi.ageCurve.default;
  const at = (age: number) => curve[Math.max(0, Math.min(64, Math.round(age)))] / curve[40];
  const community = hi.ageCurve.communityRated.includes(state);
  const adultAges = [profile.age, ...(adults === 2 ? [profile.spouse?.age ?? profile.age] : []), ...Array(others).fill(35)];
  const kids = children.filter((a) => a < 21).sort((a, b) => b - a).slice(0, 3);
  const ratio = sum(adultAges.map((a) => (community ? 1 : at(a)))) + sum(kids.map(at));
  const fullPremium = (hi.benchmark.values[state] ?? hi.benchmark.unitedStates) * ratio;

  if (income === undefined) return { fullPremium, credit: 0, premium: fullPremium, povertyPct: null, medicaid: false };
  const [first, each] = state === "AK" || state === "HI" ? hi.povertyLine[state] : hi.povertyLine.contiguous;
  const povertyPct = (100 * income) / (first + each * (size - 1));
  if (povertyPct <= hi.medicaid.limitPct && !hi.medicaid.notExpanded.includes(state)) {
    return { fullPremium, credit: 0, premium: 0, povertyPct, medicaid: true };
  }
  const band = povertyPct >= 100 ? hi.credit.bands.find(([from, to]) => povertyPct >= from && povertyPct <= to) : undefined;
  if (!band) return { fullPremium, credit: 0, premium: fullPremium, povertyPct, medicaid: false };
  const [from, to, initial, final] = band;
  const pct = initial + ((final - initial) * (Math.max(povertyPct, from) - from)) / (to - from);
  const premium = Math.min(fullPremium, (income * pct) / 100 / 12);
  return { fullPremium, credit: fullPremium - premium, premium, povertyPct, medicaid: false };
}

/**
 * Monthly living costs for the profile's household, at the given ZIP code or
 * the state average.
 *
 * Rent comes from HUD's fair market rents, groceries from USDA's food plans
 * and childcare from DOL's survey of childcare prices. Everything else starts
 * from what households of the same size spent nationally (BLS Consumer
 * Expenditure Survey), scaled to the level and, for things whose prices differ
 * by state, by BEA's regional price parities. Premiums paid through work and
 * retirement saving are left out because take-home pay already has them taken
 * out; with no premiums from pay, a marketplace plan is added (settings.coverage).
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

  // Prices: the ZIP's metro area (or its state's area outside metros), else the state.
  const area = place ? col.prices.areas[place.priceArea] : undefined;
  const rpp = area ?? col.rpp.values[state];
  const us = area ? col.prices.unitedStates : col.rpp.unitedStates;
  const goods = rpp ? rpp.goods / us.goods : 1;
  const services = rpp ? rpp.otherServices / us.otherServices : 1;
  const utilityPrices = rpp ? rpp.utilities / us.utilities : 1;

  // Sales tax. Price levels already hold the area's typical sales tax, so a ZIP's
  // own rate replaces that typical one: price x (1 + rate here) / (1 + typical rate).
  // Lines left at national dollars (no local price level) hold the national
  // typical rate instead, so they divide by that.
  const stateRates = col.salesTax.states[state] ?? col.salesTax.national;
  const typical = (place && col.salesTax.areas[place.priceArea]) || stateRates;
  const here = place?.sales ?? stateRates;
  const withTax = (amount: number, share: number, rateHere: number, rateTypical: number) => {
    const price = (amount * (1 + (share * rateHere) / 100)) / (1 + (share * rateTypical) / 100);
    return { price, tax: price - price / (1 + (share * rateHere) / 100) };
  };
  const general = (amount: number, share: number) => withTax(amount, share, here.general, typical.general);
  const owns = settings.home.own;
  const payment = owns ? settings.home.payment : 0;
  const escrowed = owns && settings.home.escrow && payment !== null && payment > 0;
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
  const allAtHome = sum(people.map((groups) => mean(groups.map((g) => plan[g])))) * sizeFactor * foodFactor;

  // Lines from national spending by household size.
  const sizeIndex = Math.min(size, 5) - 1;
  const spent = (key: SpendingKey) =>
    col.spending.bySize[key][sizeIndex] * col.spending.levelRatio[level][key];
  // Lines driven by the adults: drivers, phone lines, drinkers. They start from households with as
  // many adults and grow with children only as much as children grow a two-adult household's
  // spending, so a single parent doesn't get a couple's two cars.
  const kidsAndOthers = size - adults;
  const perAdult = (key: SpendingKey, withChildren = true) => {
    const b = col.spending.bySize[key];
    const grow = withChildren && kidsAndOthers > 0 ? b[Math.min(2 + kidsAndOthers, 5) - 1] / b[1] : 1;
    return b[adults - 1] * grow * col.spending.levelRatio[level][key];
  };
  const insurance = col.autoInsurance.values[state];
  const insuranceFactor = insurance ? insurance / col.autoInsurance.countrywide : 1;
  // Rural households drive more, big-city ones ride transit more: the ZIP's mix of urban and rural
  // people, by the size of its urban area. National (1) without a ZIP.
  const urban = place?.urban;
  const areaFactor = (key: TransportKey) =>
    urban
      ? urban.share * col.transport.urban[Math.min(5, Math.max(0, urban.size))][key] + (1 - urban.share) * col.transport.rural[key]
      : 1;
  const gasFactor = col.gasoline.values[state] ?? 1;

  // Childcare for each child under 13, at a center, or at a home daycare on a basic budget.
  const kind = level === "basic" ? "family" : "center";
  const other = kind === "family" ? "center" : "family";
  const national = col.childcare.nationalMedian;
  let childcare = 0;
  let borrowed = false;
  let filled = false;
  const paidCare = settings.childcareNeeded !== false;
  for (const age of paidCare ? children : []) {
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

  // Property tax: the ZIP's effective rate (or the state's) on your home's value (or the area's median).
  const stateProperty = col.propertyTax.states[state] ?? col.propertyTax.national;
  const ratePct = place?.property.ratePct ?? stateProperty.ratePct;
  const typicalValue = place?.property.homeValue ?? stateProperty.homeValue;
  const valueIsYours = settings.home.value !== null && settings.home.value > 0;
  const homeValue = valueIsYours ? settings.home.value! : typicalValue;
  const property: BudgetProperty = {
    ratePct,
    homeValue,
    typicalValue,
    valueIsYours,
    source: place?.property.source ?? "state",
    capped: place?.property.capped ?? false,
    monthly: cents((homeValue * ratePct) / 100 / 12),
    escrowed,
  };
  // Homeowners' upkeep: the repairs part at local service prices, the insurance part at the state's
  // average homeowners premium over the countrywide one.
  const insuranceShare = col.spending.owner.insuranceShare;
  const homeIns = col.homeInsurance;
  const homeInsFactor = homeIns.owners[state] ? homeIns.owners[state] / homeIns.countrywide.owners : services;
  const ownerRepairs = spent("homeUpkeep") * (1 - insuranceShare) * services;
  const ownerInsurance = spent("homeUpkeep") * insuranceShare * homeInsFactor;
  const ownerUpkeep = general(ownerRepairs + ownerInsurance, TAXABLE.homeUpkeep);
  const repairsPart = ownerRepairs / (ownerRepairs + ownerInsurance || 1);
  if (owns) {
    const where = place ? `${place.name || place.zip}, ${place.state}` : stateName;
    notes.push(
      `Property tax is what owners ${place ? "around " + where : "in " + stateName} report paying in Census surveys (2020-2024), as a share of what they think their home is worth. Checked against official 2025 rates for New Jersey towns and Wisconsin counties, it ran about 4% low at the median (0.96 for both), but single places were often off by 10% or more.`,
    );
    const reset = col.propertyTax.resetOnSale[state];
    if (reset) notes.push(`${reset} Over time that leaves a recent buyer in ${stateName} paying more than this average, and a long-time owner less.`);
    notes.push(...(col.propertyTax.notes[state] ?? []));
    if (property.capped && !valueIsYours) {
      notes.push("Census gives the typical home value here only as $2 million or more, so property tax uses $2,000,000. Enter your home's value for a closer figure.");
    }
  }

  const health = spent("health");
  const transit = perAdult("transit") * areaFactor("transit");
  const upkeep = general(perAdult("vehicleUpkeep") * services * areaFactor("vehicleUpkeep"), UPKEEP_TAXABLE);
  const gasoline = perAdult("gasoline") * gasFactor * areaFactor("gasoline");
  const carInsurance = perAdult("vehicleInsurance") * insuranceFactor * areaFactor("vehicleInsurance");

  // Groceries: USDA's plans price every meal at home, so the share of food eaten out comes off
  // when the budget also has eating out. A lower eating-out amount gives back its share.
  const dining = general(spent("dining") * services, TAXABLE.dining);
  const diningAmount = settings.overrides.dining ?? dining.price;
  const awayShare = col.foodAway.calorieShare * (dining.price > 0 ? Math.min(1, diningAmount / dining.price) : 0);
  const groceryCost = withTax(allAtHome * (1 - awayShare), 1, here.grocery, typical.grocery);
  const groceries = groceryCost.price;

  // Health insurance outside work.
  const choice = settings.coverage ?? "auto";
  const coverageKind: BudgetCoverage["kind"] =
    choice === "auto" ? ((prepaid.premiums ?? 0) > 0 ? "employer" : "marketplace") : choice;
  const market = coverageKind === "marketplace" ? marketplace(profile, state, col, prepaid.income) : null;
  const coverage: BudgetCoverage = {
    kind: coverageKind,
    auto: choice === "auto",
    fullPremium: cents(market?.fullPremium ?? 0),
    credit: cents(market?.credit ?? 0),
    premium: cents(market?.premium ?? 0),
    povertyPct: market?.povertyPct ?? null,
    medicaid: market?.medicaid ?? false,
  };
  if (coverageKind === "marketplace" && choice === "auto") {
    const typicalPremium = suggestedPremium(profile, col);
    notes.push(
      `No health premiums come out of your pay, so the budget adds a marketplace plan. If you're covered through work, enter your premiums (the average worker paid ${dollars(typicalPremium.annual)} a year for ${typicalPremium.tier} coverage in ${typicalPremium.year}) or switch coverage to through work.`,
    );
  }
  if (market?.medicaid) {
    notes.push(`At this income your household is likely eligible for Medicaid in ${stateName}, so the health insurance line is $0.`);
  } else if (market && market.povertyPct !== null && market.povertyPct < 100) {
    notes.push(`${stateName} has not expanded Medicaid, and marketplace credits start at the poverty line, so this income gets no help with the premium.`);
  }

  const taxed: Partial<Record<BudgetLineKey, { price: number; tax: number }>> = {
    groceries: groceryCost,
    dining,
    alcohol: general(perAdult("alcohol", false) * goods, TAXABLE.alcohol),
    carPayment: withTax(
      perAdult("vehiclePurchase") * areaFactor("vehiclePurchase"),
      TAXABLE.carPayment,
      here.general,
      col.salesTax.national.general,
    ),
    household: general(spent("household") * goods, TAXABLE.household),
    personal: general(spent("personal") * goods, TAXABLE.personal),
    entertainment: general(spent("entertainment") * services, TAXABLE.entertainment),
  };
  const fromPay = (n: number) => `, less ${dollars(n)} a month set aside from pay`;

  const estimates: Record<BudgetLineKey, [number, string]> = {
    housing: owns
      ? [0, "Your mortgage takes the place of rent"]
      : [housing, `HUD fair market rent, ${BEDROOM_NAME[bedrooms]}, ${rentWhere}`],
    utilities: owns
      ? [
          spent("utilities") * col.spending.owner.utilitiesFactor * utilityPrices,
          "What homeowners spend on energy, water and trash nationally, adjusted for local prices",
        ]
      : [0, "Included in rent"],
    propertyTax: !owns
      ? [0, "Included in rent"]
      : escrowed
        ? [0, `Paid through your mortgage, about ${dollars(property.monthly * 12)} a year`]
        : [
            property.monthly,
            `${ratePct.toFixed(2)}% of ${valueIsYours ? "your" : "the typical"} ${dollars(homeValue)}${property.capped && !valueIsYours ? "+" : ""} home, ${PROPERTY_WHERE[property.source]}`,
          ],
    homeUpkeep: !owns
      ? [0, "Included in rent"]
      : escrowed
        ? [
            ownerUpkeep.price * repairsPart,
            "Repairs and upkeep; insurance is paid through your mortgage. National spending by homeowners, adjusted for local prices",
          ]
        : [ownerUpkeep.price, "National spending by homeowners, adjusted for local prices, with the state's average homeowners insurance"],
    rentersInsurance: owns
      ? [0, "Part of home insurance and upkeep"]
      : [homeIns.rentersMonthly[state] ?? 0, `Average renter's insurance premium in ${stateName}`],
    groceries: [
      groceries,
      `USDA ${PLAN_NAME[FOOD_PLAN[level]]} food plan for ${size} ${size === 1 ? "person" : "people"}` +
        (awayShare > 0 ? `, less the ${Math.round(awayShare * 100)}% of food eaten out` : ""),
    ],
    dining: [taxed.dining!.price, "National spending, adjusted for local prices"],
    alcohol: [taxed.alcohol!.price, `National spending by households with ${adults === 1 ? "one adult" : "two adults"}, adjusted for local prices`],
    phoneInternet: [
      perAdult("phone") + col.spending.internet,
      `National spending on phone service by households with ${adults === 1 ? "one adult" : "two adults"}, and internet`,
    ],
    carCosts: [
      gasoline + upkeep.price + carInsurance,
      `National spending for ${adults === 1 ? "one driver" : "two drivers"}, with the state's gas prices and average auto insurance` +
        (urban ? `, adjusted for ${areaName(urban)}` : ""),
    ],
    carPayment: carLoan
      ? [0, "Your car loan is below"]
      : [taxed.carPayment!.price, "National spending on buying and financing cars" + (urban ? `, adjusted for ${areaName(urban)}` : "")],
    transit: [
      Math.max(0, transit - prepaid.transit),
      "National spending on fares, including air travel" +
        (urban ? `, adjusted for ${areaName(urban)}` : "") +
        (prepaid.transit > 0 ? fromPay(Math.min(transit, prepaid.transit)) : ""),
    ],
    healthInsurance:
      coverage.kind === "employer"
        ? [0, choice === "auto" ? "Premiums come out of your pay before take-home" : "Through work, premiums out of pay"]
        : coverage.kind === "none"
          ? [0, "Not included: covered another way"]
          : coverage.medicaid
            ? [0, `Likely Medicaid at this income in ${stateName}`]
            : [
                coverage.premium,
                `Benchmark silver marketplace plan in ${stateName}, ${dollars(coverage.fullPremium)} a month` +
                  (coverage.credit > 0
                    ? ` less a ${dollars(coverage.credit)} premium tax credit`
                    : coverage.povertyPct === null
                      ? ", before any premium tax credit"
                      : ", no premium tax credit at this income"),
              ],
    health: [
      Math.max(0, health - prepaid.health),
      "National spending on care and drugs, not premiums" +
        (prepaid.health > 0 ? fromPay(Math.min(health, prepaid.health)) : ""),
    ],
    childcare: [
      childcare,
      !children.some((a) => a < 13)
        ? "No children under 13"
        : !paidCare
          ? "No paid childcare: someone at home looks after the children"
          : `DOL median ${kind === "center" ? "center" : "home daycare"} price, ${children
              .map(childcareAge)
              .filter((i): i is number => i !== null)
              .map((i) => CHILDCARE_AGE[i])
              .join(", ")}. Full-time paid care for each child under 13, as if every adult works`,
    ],
    household: [taxed.household!.price, "National spending, adjusted for local prices"],
    personal: [taxed.personal!.price, "National spending, adjusted for local prices"],
    entertainment: [taxed.entertainment!.price, "National spending, adjusted for local prices"],
    lifeInsurance: [spent("lifeInsurance"), "National spending"],
  };

  const lines = BUDGET_LINES.map((key): BudgetLine => {
    const [estimate, basis] = estimates[key];
    // Each line means one thing: rent is only for renters, and utilities, property tax and upkeep
    // only for owners (a renter's rent covers them), so an override waits unused while the other
    // applies. Escrowed property tax is in the mortgage payment.
    const fixed = owns
      ? key === "housing" || key === "rentersInsurance" || (escrowed && key === "propertyTax")
      : OWNER_LINES.has(key);
    const override = fixed ? undefined : settings.overrides[key];
    const overridden = override !== undefined;
    const amount = overridden ? override : estimate;
    // Tax inside the line, at the line's share of the estimate. An override is taken to include tax too.
    let tax =
      key === "carCosts"
        ? upkeep.tax
        : key === "carPayment" && carLoan
          ? 0
          : key === "homeUpkeep" && owns
            ? ownerUpkeep.tax * (estimate / ownerUpkeep.price || 0)
            : (taxed[key]?.tax ?? 0);
    if (overridden && estimate > 0) tax *= amount / estimate;
    else if (overridden) tax = 0;
    return {
      key,
      label: key === "homeUpkeep" && escrowed ? "Home upkeep" : LABELS[key],
      estimate: cents(estimate),
      amount: cents(amount),
      overridden,
      basis,
      salesTax: cents(tax),
    };
  });

  const linesTotal = cents(sum(lines.map((l) => l.amount)));
  const customTotal = cents(sum(settings.custom.map((c) => c.monthly)));
  const mortgage = payment === null ? null : cents(payment);
  return {
    state,
    priceArea: area && place ? { key: place.priceArea, name: area.name } : null,
    salesRates: { general: here.general, grocery: here.grocery },
    salesTax: cents(sum(lines.map((l) => l.salesTax))),
    place,
    bedrooms,
    householdSize: size,
    lines,
    linesTotal,
    customTotal,
    mortgage,
    property,
    coverage,
    total: cents(linesTotal + customTotal + (mortgage ?? 0)),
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
 * expenses come along, since debts move with you, but a home you own stays
 * behind: every state is priced as renting. Overrides of the estimates do not
 * come along, since they describe where you live now. Local income tax counts
 * only in the profile's own state, from `local` and the work ZIP.
 */
export function livingByState(
  profile: Profile,
  settings: BudgetSettings,
  bundle: Bundle,
  col: CostOfLiving,
  /** The home ZIP's local tax keys, counted in the profile's own state only (see compareStates). */
  local: string[] = [],
): StateLiving[] {
  const portable: BudgetSettings = { ...settings, zip: null, overrides: {}, home: RENTING };
  // Contributions do not depend on the state, so one calculation covers them.
  const prepaid = prepaidFrom(calculate(profile, bundle));
  return compareStates(profile, bundle, local)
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
        rent: budget.lines.find((l) => l.key === "housing")!.amount,
      };
    });
}

/** What a ZIP code's map entry needs: a ZipPlace without the bits the map never shows. */
export type ZipPrices = Pick<ZipPlace, "zip" | "state" | "priceArea" | "rents" | "sales" | "localTaxes" | "urban">;

export interface ZipLivingTable {
  zips: string[];
  /** Monthly, aligned with `zips`. */
  takeHome: Float64Array;
  expenses: Float64Array;
  leftOver: Float64Array;
  rent: Float64Array;
  salesTax: Float64Array;
  /** State and local income tax plus state payroll taxes, monthly. */
  stateLocalTax: Float64Array;
  localTax: Float64Array;
}

/**
 * Take-home pay, living costs and what is left over for every ZIP code given.
 * Each ZIP uses its own rent, its metro area's prices, its combined sales tax
 * rate and its state and local income taxes. Your own expenses come along,
 * and every ZIP is priced as renting with overrides of the estimates left
 * behind, as in livingByState.
 *
 * Fast enough for every ZIP in the country: the full tax calculation runs once
 * per state and set of local taxes (a few thousand), and living costs once per
 * price area and sales tax rate.
 */
export function livingByZip(
  profile: Profile,
  settings: BudgetSettings,
  bundle: Bundle,
  col: CostOfLiving,
  zips: ZipPrices[],
): ZipLivingTable {
  const portable: BudgetSettings = { ...settings, zip: null, overrides: {}, home: RENTING };
  const byPlace = new Map<string, Breakdown | null>();
  const pay = (state: string, local: string[]) => {
    const key = `${state}|${local.join(",")}`;
    if (!byPlace.has(key)) {
      byPlace.set(key, bundle.states[state] ? calculate({ ...profile, state }, bundle, local) : null);
    }
    return byPlace.get(key)!;
  };
  const first = zips.find((z) => pay(z.state, []));
  const prepaid = first ? prepaidFrom(pay(first.state, [])!) : NONE;

  const costCache = new Map<string, Budget>();
  // Every ZIP is priced as renting, so property tax never enters; the place only needs a value here.
  const NO_PROPERTY: ZipPlace["property"] = { ratePct: 0, homeValue: 0, source: "area", capped: false };
  const zeroRent: [number, number, number, number, number] = [0, 0, 0, 0, 0];

  const n = zips.length;
  const out: ZipLivingTable = {
    zips: zips.map((z) => z.zip),
    takeHome: new Float64Array(n),
    expenses: new Float64Array(n),
    leftOver: new Float64Array(n),
    rent: new Float64Array(n),
    salesTax: new Float64Array(n),
    stateLocalTax: new Float64Array(n),
    localTax: new Float64Array(n),
  };
  for (let i = 0; i < n; i++) {
    const z = zips[i];
    const base = pay(z.state, z.localTaxes);
    if (!base) {
      out.takeHome[i] = out.expenses[i] = out.leftOver[i] = NaN;
      continue;
    }
    const costKey = `${z.state}|${z.priceArea}|${z.sales.general}|${z.sales.grocery}|${z.urban?.share}|${z.urban?.size}`;
    let budget = costCache.get(costKey);
    if (!budget) {
      budget = estimateBudget(
        { ...profile, state: z.state },
        portable,
        col,
        { ...z, name: "", metro: true, rents: zeroRent, rentSource: "zip", population: 0, property: NO_PROPERTY },
        prepaid,
      );
      costCache.set(costKey, budget);
    }
    // A home you own never travels, so every ZIP is priced as renting.
    const rent = z.rents[budget.bedrooms] ?? 0;
    const takeHome = base.totals.takeHome / 12;
    const expenses = budget.total + rent;
    out.takeHome[i] = takeHome;
    out.expenses[i] = expenses;
    out.leftOver[i] = takeHome - expenses;
    out.rent[i] = rent;
    out.salesTax[i] = budget.salesTax;
    out.localTax[i] = base.local.total / 12;
    out.stateLocalTax[i] = (base.state.tax + base.statePayroll.total + base.local.total) / 12;
  }
  return out;
}
