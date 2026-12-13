import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Bundle, Manifest } from "@dataset/schema.ts";
import { COL_SCHEMA_VERSION, CostOfLiving, ZipRow, ZipTable, zipPlace } from "@dataset/col/schema.ts";
import type { ZipPlace } from "@dataset/col/schema.ts";
import { db } from "./db";

export interface SyncStatus {
  /** Where tax data is pulled from: a URL, or a folder on this machine. */
  source: string;
  sourceKind: "remote" | "local";
  lastAttempt: {
    at: string;
    trigger: string;
    status: "updated" | "unchanged" | "error";
    updatedYears: number[];
    error: string | null;
  } | null;
  /** When data was last pulled without error, whether or not anything changed. */
  lastSuccessAt: string | null;
  years: { taxYear: number; version: string; updatedAt: string }[];
  /** Cost-of-living data in store: the month its prices are from, and when it was stored. */
  costOfLiving: {
    priceMonth: string;
    version: string;
    updatedAt: string;
    /** Full hashes, used to version the ZIP map's downloads. */
    zipsSha: string;
    shapesSha: string | null;
  } | null;
}

/**
 * Tax data comes from TAX_DATA_URL when set (the folder holding manifest.json),
 * otherwise from the dataset built in this repository.
 */
function dataSource(): { location: string; kind: "remote" | "local" } {
  const url = process.env.TAX_DATA_URL;
  if (url) return { location: url.endsWith("/") ? url : `${url}/`, kind: "remote" };
  return {
    location: path.resolve(/* turbopackIgnore: true */ process.cwd(), "..", "dataset", "dist"),
    kind: "local",
  };
}

async function readSource(file: string): Promise<string> {
  const { location, kind } = dataSource();
  // The folder is chosen at run time, so the bundler is told not to trace it.
  if (kind === "local") {
    return readFile(path.join(/* turbopackIgnore: true */ location, file), "utf8");
  }
  const response = await fetch(new URL(file, location), {
    cache: "no-store",
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  return response.text();
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");

interface ColDownload {
  sha: string;
  zipsSha: string;
  data: string;
  zips: [string, string][];
}

/** Downloads and validates the cost-of-living files when their hashes differ from what is stored. */
async function pullCostOfLiving(entry: Manifest["costOfLiving"]): Promise<ColDownload | null> {
  if (!entry) return null;
  const stored = db().prepare("SELECT sha256, zips_sha256 FROM col_bundle WHERE id = 1").get() as
    | { sha256: string; zips_sha256: string }
    | undefined;
  if (stored?.sha256 === entry.sha256 && stored.zips_sha256 === entry.zipsSha256) return null;

  const text = await readSource(entry.file);
  if (sha256(text) !== entry.sha256) throw new Error(`${entry.file} does not match the hash in the manifest`);
  const zipsText = await readSource(entry.zipsFile);
  if (sha256(zipsText) !== entry.zipsSha256) {
    throw new Error(`${entry.zipsFile} does not match the hash in the manifest`);
  }
  const col = CostOfLiving.parse(JSON.parse(text));
  const table = ZipTable.parse(JSON.parse(zipsText));
  return {
    sha: entry.sha256,
    zipsSha: entry.zipsSha256,
    data: JSON.stringify(col),
    zips: Object.entries(table.zips).map(([zip, row]) => [zip, JSON.stringify(row)]),
  };
}

/** Downloads the ZIP map outlines when their hash differs from what is stored. */
async function pullShapes(entry: Manifest["costOfLiving"]): Promise<{ sha: string; data: string } | null> {
  if (!entry?.shapesFile || !entry.shapesSha256) return null;
  const stored = db().prepare("SELECT sha256 FROM map_shapes WHERE id = 1").get() as { sha256: string } | undefined;
  if (stored?.sha256 === entry.shapesSha256) return null;
  const text = await readSource(entry.shapesFile);
  if (sha256(text) !== entry.shapesSha256) throw new Error(`${entry.shapesFile} does not match the hash in the manifest`);
  const parsed = JSON.parse(text) as { type?: string; objects?: Record<string, unknown> };
  if (parsed.type !== "Topology" || !parsed.objects?.zips || !parsed.objects?.states) {
    throw new Error(`${entry.shapesFile} is not the expected TopoJSON`);
  }
  return { sha: entry.shapesSha256, data: text };
}

async function pull(): Promise<{ years: number[]; costOfLiving: boolean }> {
  const manifest = Manifest.parse(JSON.parse(await readSource("manifest.json")));
  const stored = new Map(
    (db().prepare("SELECT tax_year, sha256 FROM tax_bundle").all() as {
      tax_year: number;
      sha256: string;
    }[]).map((row) => [row.tax_year, row.sha256]),
  );

  // Download and validate everything first. Nothing is written unless every
  // changed year is intact and matches the schema.
  const changed: { taxYear: number; sha: string; data: string; schemaVersion: number }[] = [];
  for (const year of manifest.years) {
    if (stored.get(year.taxYear) === year.sha256) continue;
    const text = await readSource(year.file);
    if (sha256(text) !== year.sha256) {
      throw new Error(`${year.file} does not match the hash in the manifest`);
    }
    const bundle = Bundle.parse(JSON.parse(text));
    if (bundle.taxYear !== year.taxYear) {
      throw new Error(`${year.file} holds tax year ${bundle.taxYear}, expected ${year.taxYear}`);
    }
    changed.push({
      taxYear: year.taxYear,
      sha: year.sha256,
      data: JSON.stringify(bundle),
      schemaVersion: bundle.schemaVersion,
    });
  }

  // A problem with the cost-of-living files or the map outlines must not hold
  // back tax data or each other, so each is tried on its own and reported after
  // whatever did download is stored.
  const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
  let col: ColDownload | null = null;
  let shapes: { sha: string; data: string } | null = null;
  let colError: string | null = null;
  let shapesError: string | null = null;
  try {
    col = await pullCostOfLiving(manifest.costOfLiving);
  } catch (e) {
    colError = message(e);
  }
  try {
    shapes = await pullShapes(manifest.costOfLiving);
  } catch (e) {
    shapesError = message(e);
  }

  if (changed.length > 0 || col || shapes) {
    const database = db();
    const upsert = database.prepare(
      `INSERT INTO tax_bundle (tax_year, schema_version, sha256, data, source, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (tax_year) DO UPDATE SET
         schema_version = excluded.schema_version, sha256 = excluded.sha256,
         data = excluded.data, source = excluded.source, updated_at = excluded.updated_at`,
    );
    const now = new Date().toISOString();
    database.exec("BEGIN");
    try {
      for (const c of changed) {
        upsert.run(c.taxYear, c.schemaVersion, c.sha, c.data, dataSource().location, now);
      }
      if (col) {
        database
          .prepare(
            `INSERT INTO col_bundle (id, schema_version, sha256, zips_sha256, data, updated_at)
             VALUES (1, ?, ?, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET
               schema_version = excluded.schema_version, sha256 = excluded.sha256,
               zips_sha256 = excluded.zips_sha256, data = excluded.data, updated_at = excluded.updated_at`,
          )
          .run(COL_SCHEMA_VERSION, col.sha, col.zipsSha, col.data, now);
        database.exec("DELETE FROM col_zip");
        const insert = database.prepare("INSERT INTO col_zip (zip, data) VALUES (?, ?)");
        for (const [zip, row] of col.zips) insert.run(zip, row);
      }
      if (shapes) {
        database
          .prepare(
            `INSERT INTO map_shapes (id, sha256, data, updated_at) VALUES (1, ?, ?, ?)
             ON CONFLICT (id) DO UPDATE SET sha256 = excluded.sha256, data = excluded.data, updated_at = excluded.updated_at`,
          )
          .run(shapes.sha, shapes.data, now);
      }
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      throw error;
    }
  }
  if (colError || shapesError) {
    const done: string[] = [];
    if (changed.length > 0) done.push(`tax data for ${changed.map((c) => c.taxYear).join(", ")}`);
    if (col) done.push("cost-of-living data");
    if (shapes) done.push("ZIP map outlines");
    const failed: string[] = [];
    if (colError) failed.push(`Cost-of-living data did not sync: ${colError}`);
    if (shapesError) failed.push(`ZIP map outlines did not sync: ${shapesError}`);
    const stored = done.length > 0 ? ` (${done.join(" and ")} ${done.length > 1 ? "were" : "was"} updated)` : "";
    throw new Error(`${failed.join(". ")}${stored}`);
  }
  return { years: changed.map((c) => c.taxYear), costOfLiving: col !== null || shapes !== null };
}

async function runSync(trigger: "startup" | "manual"): Promise<SyncStatus> {
  const startedAt = new Date().toISOString();
  let status: "updated" | "unchanged" | "error";
  let updated: number[] = [];
  let error: string | null = null;
  try {
    const result = await pull();
    updated = result.years;
    status = updated.length > 0 || result.costOfLiving ? "updated" : "unchanged";
  } catch (e) {
    status = "error";
    error = e instanceof Error ? e.message : String(e);
  }
  db()
    .prepare(
      `INSERT INTO sync_log (started_at, finished_at, trigger, source, status, updated, error)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      startedAt,
      new Date().toISOString(),
      trigger,
      dataSource().location,
      status,
      JSON.stringify(updated),
      error,
    );
  return getSyncStatus();
}

const holder = globalThis as unknown as {
  taxSyncInFlight?: Promise<SyncStatus> | null;
  taxSyncFirst?: Promise<SyncStatus>;
};

/** Pulls tax data. Calls made while a sync is running share that run. */
export function syncTaxData(trigger: "startup" | "manual"): Promise<SyncStatus> {
  holder.taxSyncInFlight ??= runSync(trigger).finally(() => {
    holder.taxSyncInFlight = null;
  });
  return holder.taxSyncInFlight;
}

/** Resolves once the first sync of this server process has finished. */
export function firstSync(): Promise<SyncStatus> {
  holder.taxSyncFirst ??= syncTaxData("startup");
  return holder.taxSyncFirst;
}

export function getSyncStatus(): SyncStatus {
  const database = db();
  const last = database
    .prepare("SELECT * FROM sync_log ORDER BY id DESC LIMIT 1")
    .get() as
    | { finished_at: string; trigger: string; status: string; updated: string; error: string | null }
    | undefined;
  const lastSuccess = database
    .prepare("SELECT finished_at FROM sync_log WHERE status != 'error' ORDER BY id DESC LIMIT 1")
    .get() as { finished_at: string } | undefined;
  const years = database
    .prepare("SELECT tax_year, sha256, updated_at FROM tax_bundle ORDER BY tax_year DESC")
    .all() as { tax_year: number; sha256: string; updated_at: string }[];
  const colRow = database
    .prepare("SELECT sha256, zips_sha256, updated_at, data FROM col_bundle WHERE id = 1")
    .get() as { sha256: string; zips_sha256: string; updated_at: string; data: string } | undefined;
  const shapesRow = database.prepare("SELECT sha256 FROM map_shapes WHERE id = 1").get() as
    | { sha256: string }
    | undefined;
  const col = colRow
    ? {
        sha256: colRow.sha256,
        zipsSha: colRow.zips_sha256,
        updated_at: colRow.updated_at,
        priceMonth: (JSON.parse(colRow.data) as { priceMonth?: string }).priceMonth ?? "",
      }
    : null;
  const { location, kind } = dataSource();
  return {
    source: location,
    sourceKind: kind,
    lastAttempt: last
      ? {
          at: last.finished_at,
          trigger: last.trigger,
          status: last.status as "updated" | "unchanged" | "error",
          updatedYears: JSON.parse(last.updated) as number[],
          error: last.error,
        }
      : null,
    lastSuccessAt: lastSuccess?.finished_at ?? null,
    years: years.map((y) => ({
      taxYear: y.tax_year,
      version: y.sha256.slice(0, 8),
      updatedAt: y.updated_at,
    })),
    costOfLiving: col
      ? {
          priceMonth: col.priceMonth,
          version: col.sha256.slice(0, 8),
          updatedAt: col.updated_at,
          zipsSha: col.zipsSha,
          shapesSha: shapesRow?.sha256 ?? null,
        }
      : null,
  };
}

/** The stored cost-of-living data, or null when there is none or it does not fit the schema. */
export function getCostOfLiving(): CostOfLiving | null {
  const row = db().prepare("SELECT data FROM col_bundle WHERE id = 1").get() as
    | { data: string }
    | undefined;
  if (!row) return null;
  const parsed = CostOfLiving.safeParse(JSON.parse(row.data));
  return parsed.success ? parsed.data : null;
}

/** Rent and place name for a ZIP code, or null when it is not in the data. */
export function lookupZip(zip: string): ZipPlace | null {
  if (!/^\d{5}$/.test(zip)) return null;
  const row = db().prepare("SELECT data FROM col_zip WHERE zip = ?").get(zip) as
    | { data: string }
    | undefined;
  if (!row) return null;
  const parsed = ZipRow.safeParse(JSON.parse(row.data));
  return parsed.success ? zipPlace(zip, parsed.data) : null;
}

/**
 * The stored bundle for a tax year, or for the latest year when none is given.
 * Null when there is none or it does not fit the current schema.
 */
export function getBundle(taxYear?: number): Bundle | null {
  const row = (
    taxYear === undefined
      ? db().prepare("SELECT data FROM tax_bundle ORDER BY tax_year DESC LIMIT 1").get()
      : db().prepare("SELECT data FROM tax_bundle WHERE tax_year = ?").get(taxYear)
  ) as { data: string } | undefined;
  if (!row) return null;
  // Data stored by an older version of the app may not fit today's schema.
  // Treat it as missing so the page asks for a sync rather than failing.
  const parsed = Bundle.safeParse(JSON.parse(row.data));
  return parsed.success ? parsed.data : null;
}

/** The ZIP map outlines as stored (TopoJSON text) with their hash, or null before the first sync. */
export function getMapShapes(): { sha256: string; data: string } | null {
  const row = db().prepare("SELECT sha256, data FROM map_shapes WHERE id = 1").get() as
    | { sha256: string; data: string }
    | undefined;
  return row ?? null;
}

const mapZipsHolder = globalThis as unknown as { mapZips?: { sha: string; body: string } };

/**
 * Every ZIP code with an outline on the map, as columns the browser can price in one pass:
 * { sha, zips, state, name, priceArea, rents (5 per ZIP), general, grocery, localTaxes, population,
 * propertyTaxRate, homeValue, homeValueCapped, urban }.
 * Built from the stored ZIP table once per version of it.
 */
export function getMapZips(): { sha: string; body: string } | null {
  const bundle = db().prepare("SELECT zips_sha256 FROM col_bundle WHERE id = 1").get() as
    | { zips_sha256: string }
    | undefined;
  if (!bundle) return null;
  if (mapZipsHolder.mapZips?.sha === bundle.zips_sha256) return mapZipsHolder.mapZips;
  const rows = db().prepare("SELECT zip, data FROM col_zip ORDER BY zip").all() as { zip: string; data: string }[];
  const columns = {
    zips: [] as string[],
    state: [] as string[],
    name: [] as string[],
    priceArea: [] as string[],
    rents: [] as number[],
    general: [] as number[],
    grocery: [] as number[],
    localTaxes: [] as string[][],
    population: [] as number[],
    propertyTaxRate: [] as number[],
    homeValue: [] as number[],
    homeValueCapped: [] as number[],
    /** Urban share and area size for the transport split, null where unknown. */
    urban: [] as ({ share: number; size: number } | null)[],
  };
  for (const { zip, data } of rows) {
    const parsed = ZipRow.safeParse(JSON.parse(data));
    if (!parsed.success) continue;
    const p = zipPlace(zip, parsed.data);
    columns.zips.push(zip);
    columns.state.push(p.state);
    columns.name.push(p.name);
    columns.priceArea.push(p.priceArea);
    columns.rents.push(...p.rents);
    columns.general.push(p.sales.general);
    columns.grocery.push(p.sales.grocery);
    columns.localTaxes.push(p.localTaxes);
    columns.population.push(p.population);
    columns.propertyTaxRate.push(p.property.ratePct);
    columns.homeValue.push(p.property.homeValue);
    columns.homeValueCapped.push(p.property.capped ? 1 : 0);
    columns.urban.push(p.urban ?? null);
  }
  mapZipsHolder.mapZips = { sha: bundle.zips_sha256, body: JSON.stringify({ sha: bundle.zips_sha256, ...columns }) };
  return mapZipsHolder.mapZips;
}
