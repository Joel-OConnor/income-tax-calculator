import type {
  BudgetLevel,
  CostOfLiving,
  FoodGroup,
  PropertySource,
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
  "utilities",
  "propertyTax",
  "homeUpkeep",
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
  home: HomeSettings;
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
  groceries: 1,
  dining: 1,
  phoneInternet: 0,
  carCosts: 0, // upkeep is handled on its own below
  carPayment: 0.9, // purchases are taxed; the finance charges in the line are not
  transit: 0,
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
  const groceryCost = withTax(
    sum(people.map((groups) => mean(groups.map((g) => plan[g])))) * sizeFactor * foodFactor,
    1,
    here.grocery,
    typical.grocery,
  );
  const groceries = groceryCost.price;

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
  const ownerUpkeep = general(spent("homeUpkeep") * services, TAXABLE.homeUpkeep);
  const insuranceShare = col.spending.owner.insuranceShare;
  if (owns) {
    const where = place ? `${place.name || place.zip}, ${place.state}` : stateName;
    notes.push(
      `Property tax is what owners ${place ? "around " + where : "in " + stateName} report paying in Census surveys (2020-2024), as a share of what they think their home is worth. Checked against official 2025 rates for New Jersey towns and Wisconsin counties, it ran about 4% low for the typical place, but single places were often off by 10% or more.`,
    );
    const reset = col.propertyTax.resetOnSale[state];
    if (reset) notes.push(`${reset} Over time that leaves a recent buyer in ${stateName} paying more than this average, and a long-time owner less.`);
    notes.push(...(col.propertyTax.notes[state] ?? []));
    if (property.capped && !valueIsYours) {
      notes.push("Census gives the typical home value here only as $2 million or more, so property tax uses $2,000,000. Enter your home's value for a closer figure.");
    }
  }

  const health = spent("health");
  const transit = spent("transit");
  const upkeep = general(spent("vehicleUpkeep") * services, UPKEEP_TAXABLE);
  const taxed: Partial<Record<BudgetLineKey, { price: number; tax: number }>> = {
    groceries: groceryCost,
    dining: general(spent("dining") * services, TAXABLE.dining),
    carPayment: withTax(spent("vehiclePurchase"), TAXABLE.carPayment, here.general, col.salesTax.national.general),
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
            ownerUpkeep.price * (1 - insuranceShare),
            "Repairs and upkeep; insurance is paid through your mortgage. National spending by homeowners, adjusted for local prices",
          ]
        : [ownerUpkeep.price, "National spending by homeowners, adjusted for local prices"],
    groceries: [groceries, `USDA ${PLAN_NAME[FOOD_PLAN[level]]} food plan for ${size} ${size === 1 ? "person" : "people"}`],
    dining: [taxed.dining!.price, "National spending, adjusted for local prices"],
    phoneInternet: [spent("phone") + col.spending.internet, "National spending on phone and internet service"],
    carCosts: [
      spent("gasoline") + upkeep.price + spent("vehicleInsurance") * insuranceFactor,
      "National spending, with the state's average auto insurance",
    ],
    carPayment: carLoan
      ? [0, "Your car loan is below"]
      : [taxed.carPayment!.price, "National spending on buying and financing cars"],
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
    const fixed = owns ? key === "housing" || (escrowed && key === "propertyTax") : OWNER_LINES.has(key);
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
 * come along, since they describe where you live now.
 */
export function livingByState(
  profile: Profile,
  settings: BudgetSettings,
  bundle: Bundle,
  col: CostOfLiving,
): StateLiving[] {
  const portable: BudgetSettings = { ...settings, zip: null, overrides: {}, home: RENTING };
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
        rent: budget.lines.find((l) => l.key === "housing")!.amount,
      };
    });
}

/** What a ZIP code's map entry needs: a ZipPlace without the bits the map never shows. */
export type ZipPrices = Pick<ZipPlace, "zip" | "state" | "priceArea" | "rents" | "sales" | "localTaxes">;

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
    const costKey = `${z.state}|${z.priceArea}|${z.sales.general}|${z.sales.grocery}`;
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
