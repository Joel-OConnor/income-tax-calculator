// Validates the source files under src/<year>/ and bundles each year into
// dist/<year>.json, plus dist/manifest.json listing every year with its hash.
// The app syncs from dist/.
//
//   node build.ts                     validate everything and write dist/
//   node build.ts --check <file>...   validate only the given source files, write nothing

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import { z } from "zod";
import { Bundle, Federal, LocalTax, Manifest, SCHEMA_VERSION, State } from "./schema.ts";
import { CostOfLiving, ZipRow, ZipTable } from "./col/schema.ts";
import type { Confidence } from "./schema.ts";

const root = import.meta.dirname;
const srcDir = join(root, "src");
const distDir = join(root, "dist");

const errors: string[] = [];
const fail = (file: string, message: string) =>
  errors.push(`${relative(root, file)}: ${message}`);

function parseFile<T>(schema: z.ZodType<T>, file: string): T | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (e) {
    fail(file, `not readable as JSON (${(e as Error).message})`);
    return undefined;
  }
  const result = schema.safeParse(raw);
  if (!result.success) {
    fail(file, `\n${z.prettifyError(result.error)}`);
    return undefined;
  }
  return result.data;
}

type Group = {
  jurisdiction: string;
  path: string;
  cites: string[];
  confidence: Confidence;
  valuesTaxYear?: number;
};

/** Finds every cited group of values in a parsed file. */
function collectGroups(node: unknown, path: string, jurisdiction: string, out: Group[]): Group[] {
  if (Array.isArray(node)) {
    node.forEach((child, i) => collectGroups(child, `${path}[${i}]`, jurisdiction, out));
  } else if (node !== null && typeof node === "object") {
    const record = node as Record<string, unknown>;
    if (Array.isArray(record.cites) && typeof record.confidence === "string") {
      out.push({
        jurisdiction,
        path,
        cites: record.cites as string[],
        confidence: record.confidence as Confidence,
        valuesTaxYear: record.valuesTaxYear as number | undefined,
      });
    }
    for (const [key, value] of Object.entries(record)) {
      if (key !== "sources") {
        collectGroups(value, path ? `${path}.${key}` : key, jurisdiction, out);
      }
    }
  }
  return out;
}

/**
 * Parses one source file and runs the checks the schema cannot express:
 * file name and folder match the contents, every cite names a source in the
 * file, every source is cited, and no group claims values from a future year.
 */
function loadSource(file: string, taxYear: number) {
  const isFederal = basename(file) === "federal.json";
  const data = isFederal ? parseFile(Federal, file) : parseFile(State, file);
  if (!data) return undefined;

  if (!isFederal && data.jurisdiction !== basename(file, ".json")) {
    fail(file, `jurisdiction "${data.jurisdiction}" does not match the file name`);
  }
  if (data.taxYear !== taxYear) {
    fail(file, `taxYear is ${data.taxYear}, expected ${taxYear} from its folder`);
  }

  const groups = collectGroups(data, "", data.jurisdiction, []);
  const cited = new Set(groups.flatMap((g) => g.cites));
  for (const g of groups) {
    for (const key of g.cites) {
      if (!(key in data.sources)) fail(file, `${g.path} cites unknown source "${key}"`);
    }
    if (g.valuesTaxYear !== undefined && g.valuesTaxYear > taxYear) {
      fail(file, `${g.path} has valuesTaxYear ${g.valuesTaxYear}, later than ${taxYear}`);
    }
  }
  for (const key of Object.keys(data.sources)) {
    if (!cited.has(key)) fail(file, `source "${key}" is never cited`);
  }

  return { data, groups };
}

function printGroups(label: string, taxYear: number, groups: Group[]) {
  const count = (c: Confidence) => groups.filter((g) => g.confidence === c).length;
  console.log(label);
  console.log(
    `  ${groups.length} value groups: ${count("primary")} primary, ` +
      `${count("secondary")} secondary, ${count("unverified")} unverified`,
  );
  for (const g of groups) {
    if (g.valuesTaxYear !== undefined && g.valuesTaxYear !== taxYear) {
      console.log(`  stale: ${g.jurisdiction} ${g.path} uses ${g.valuesTaxYear} values`);
    }
  }
  for (const g of groups) {
    if (g.confidence === "unverified") console.log(`  unverified: ${g.jurisdiction} ${g.path}`);
  }
}

function exitIfErrors() {
  if (errors.length === 0) return;
  console.error(`Dataset has ${errors.length} problem(s):\n`);
  for (const e of errors) console.error(`- ${e}\n`);
  process.exit(1);
}

function checkOnly(files: string[]) {
  if (files.length === 0) {
    console.error("Usage: node build.ts --check <source file>...");
    process.exit(1);
  }
  for (const arg of files) {
    const file = resolve(arg);
    const year = /[\\/]src[\\/](\d{4})[\\/]/.exec(file)?.[1];
    if (!year) {
      fail(file, "is not under src/<year>/");
      continue;
    }
    const loaded = loadSource(file, Number(year));
    if (loaded) printGroups(`ok: ${relative(root, file)}`, Number(year), loaded.groups);
  }
  exitIfErrors();
}

/**
 * Validates the cost-of-living files that col/build_col.py generates: their
 * shape, their citations, and that every state the tax data has is covered.
 */
function loadCostOfLiving(taxStates: Set<string>) {
  const colFile = join(root, "col", "generated", "col.json");
  const zipsFile = join(root, "col", "generated", "zips.json");
  if (!existsSync(colFile)) return undefined;
  const data = parseFile(CostOfLiving, colFile);
  const zips = parseFile(ZipTable, zipsFile);
  if (!data || !zips) return undefined;

  const groups = collectGroups(data, "", "col", []);
  const cited = new Set(groups.flatMap((g) => g.cites));
  for (const g of groups) {
    for (const key of g.cites) {
      if (!(key in data.sources)) fail(colFile, `${g.path} cites unknown source "${key}"`);
    }
  }
  for (const key of Object.keys(data.sources)) {
    if (!cited.has(key)) fail(colFile, `source "${key}" is never cited`);
  }

  const covered = {
    "states": data.states,
    "rent.values": data.rent.values,
    "rpp.values": data.rpp.values,
    "autoInsurance.values": data.autoInsurance.values,
    "propertyTax.states": data.propertyTax.states,
  };
  for (const [path, record] of Object.entries(covered)) {
    const missing = [...taxStates].filter((s) => !(s in record));
    if (missing.length > 0) fail(colFile, `${path} is missing ${missing.join(", ")}`);
  }
  const width = ZipRow.def.items.length;
  if (zips.columns.length !== width) {
    fail(zipsFile, `columns lists ${zips.columns.length} names for ${width}-column rows`);
  }
  for (const st of [...Object.keys(data.propertyTax.resetOnSale), ...Object.keys(data.propertyTax.notes)]) {
    if (!(st in data.states)) fail(colFile, `propertyTax names unknown state ${st}`);
  }
  const strays = Object.entries(zips.zips).filter(([, row]) => !(row[0] in data.states));
  if (strays.length > 0) {
    fail(zipsFile, `${strays.length} ZIP codes are in states with no data, e.g. ${strays[0][0]}`);
  }
  return { data, zips, groups };
}

/**
 * Local income taxes from col/generated/localtax.json (built by col/localtax/build_localtax.py),
 * checked against the ZIP table: every key a ZIP lists must exist, and every tax must cite a source.
 */
function loadLocalTaxes(zips: ZipTable | undefined): Bundle["localTaxes"] {
  const file = join(root, "col", "generated", "localtax.json");
  if (!existsSync(file)) return undefined;
  const raw = JSON.parse(readFileSync(file, "utf8")) as {
    effective: string;
    sources: Record<string, { name: string; url: string }>;
    notes: Record<string, string[]>;
    jurisdictions: Record<string, unknown>;
  };
  const parsed = z
    .record(z.string(), LocalTax)
    .safeParse(raw.jurisdictions);
  if (!parsed.success) {
    fail(file, z.prettifyError(parsed.error));
    return undefined;
  }
  for (const [key, tax] of Object.entries(parsed.data)) {
    if (!(tax.source in raw.sources)) fail(file, `${key} cites unknown source "${tax.source}"`);
  }
  if (zips) {
    const unknown = new Set<string>();
    for (const row of Object.values(zips.zips)) {
      for (const key of row[12]) if (!(key in parsed.data)) unknown.add(key);
    }
    if (unknown.size > 0) fail(file, `ZIP codes list unknown local taxes: ${[...unknown].slice(0, 5).join(", ")}`);
  }
  return { effective: raw.effective, sources: raw.sources, notes: raw.notes, values: parsed.data };
}

const NOT_INCLUDED = /\b(not (yet )?(included|modeled|computed)|(aren't|isn't|are not|is not) (included|modeled|computed))\b/i;
const PAYROLL_WORDS =
  /payroll|disability insurance|temporary disability|\b(SDI|TDI|PFL|PFML|DBL)\b|paid (family )?(and medical )?leave|family leave|unemployment|transit tax|WA Cares|child care contribution/i;
const LOCAL_WORDS =
  /local|count(y|ies)|cit(y|ies)|municipal|school district|wage tax|occupational|earnings tax|service fee|surtax|Wilmington|Yonkers|Denver|Philadelphia|Detroit|Louisville|Portland|Metro/i;

/**
 * The engine computes every state's payrollTaxes and every local tax in localtax.json, so a
 * user-facing note that says those are not included is stale. Fails on any such note.
 */
function checkStateNotes(bundle: Bundle, local: Bundle["localTaxes"]) {
  const withLocal = new Set(Object.values(local?.values ?? {}).map((t) => t.state));
  for (const [code, state] of Object.entries(bundle.states)) {
    const file = join(srcDir, String(bundle.taxYear), "states", `${code}.json`);
    for (const note of state.rules.notes) {
      if (!NOT_INCLUDED.test(note)) continue;
      if (state.payrollTaxes && PAYROLL_WORDS.test(note)) {
        fail(file, `rules.notes says a payroll program is not included, but payrollTaxes computes it: "${note}"`);
      }
      if (withLocal.has(code) && LOCAL_WORDS.test(note)) {
        fail(file, `rules.notes says local taxes are not included, but localtax.json has them: "${note}"`);
      }
    }
  }
}

function buildAll() {
  const years = readdirSync(srcDir)
    .filter((name) => /^\d{4}$/.test(name))
    .map(Number)
    .sort();

  const built: { bundle: Bundle; groups: Group[] }[] = [];
  for (const taxYear of years) {
    const yearDir = join(srcDir, String(taxYear));
    const groups: Group[] = [];

    const federal = loadSource(join(yearDir, "federal.json"), taxYear);
    if (federal) groups.push(...federal.groups);

    const states: Record<string, State> = {};
    const statesDir = join(yearDir, "states");
    const stateFiles = existsSync(statesDir)
      ? readdirSync(statesDir).filter((f) => f.endsWith(".json")).sort()
      : [];
    for (const name of stateFiles) {
      const state = loadSource(join(statesDir, name), taxYear);
      if (!state) continue;
      states[state.data.jurisdiction] = state.data as State;
      groups.push(...state.groups);
    }

    if (federal) {
      built.push({
        bundle: { schemaVersion: SCHEMA_VERSION, taxYear, federal: federal.data as Federal, states },
        groups,
      });
    }
  }
  const col = loadCostOfLiving(new Set(built.flatMap((b) => Object.keys(b.bundle.states))));
  const local = loadLocalTaxes(col?.zips);
  for (const { bundle } of built) checkStateNotes(bundle, local);
  // Local income tax rates are for the latest tax year.
  const latest = built.at(-1);
  if (local && latest) latest.bundle.localTaxes = local;
  const shapesFile = join(root, "col", "generated", "zip-shapes.json");
  exitIfErrors();

  mkdirSync(distDir, { recursive: true });
  const manifest: Manifest = { schemaVersion: SCHEMA_VERSION, years: [] };
  for (const { bundle, groups } of built) {
    const file = `${bundle.taxYear}.json`;
    const content = JSON.stringify(Bundle.parse(bundle)) + "\n";
    writeFileSync(join(distDir, file), content);
    const states = Object.keys(bundle.states);
    manifest.years.push({
      taxYear: bundle.taxYear,
      file,
      sha256: createHash("sha256").update(content).digest("hex"),
      states,
    });
    printGroups(`\n${bundle.taxYear}: federal + ${states.length} states (${states.join(", ")})`, bundle.taxYear, groups);
  }
  if (col) {
    const colContent = JSON.stringify(col.data) + "\n";
    const zipsContent = JSON.stringify(col.zips) + "\n";
    writeFileSync(join(distDir, "col.json"), colContent);
    writeFileSync(join(distDir, "col-zips.json"), zipsContent);
    manifest.costOfLiving = {
      file: "col.json",
      sha256: createHash("sha256").update(colContent).digest("hex"),
      zipsFile: "col-zips.json",
      zipsSha256: createHash("sha256").update(zipsContent).digest("hex"),
      priceMonth: col.data.priceMonth,
    };
    if (existsSync(shapesFile)) {
      const shapes = readFileSync(shapesFile, "utf8");
      writeFileSync(join(distDir, "zip-shapes.json"), shapes);
      manifest.costOfLiving.shapesFile = "zip-shapes.json";
      manifest.costOfLiving.shapesSha256 = createHash("sha256").update(shapes).digest("hex");
    }
    printGroups(
      `\nCost of living: ${Object.keys(col.data.states).length} states, ` +
        `${Object.keys(col.zips.zips).length} ZIP codes, prices as of ${col.data.priceMonth}`,
      0,
      col.groups,
    );
  }
  writeFileSync(
    join(distDir, "manifest.json"),
    JSON.stringify(Manifest.parse(manifest), null, 2) + "\n",
  );
  console.log(`\nWrote ${manifest.years.length} year(s) to ${relative(process.cwd(), distDir) || "."}`);
}

const args = process.argv.slice(2);
if (args[0] === "--check") checkOnly(args.slice(1));
else buildAll();
