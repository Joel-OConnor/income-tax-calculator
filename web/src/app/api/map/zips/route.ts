import { getMapZips } from "@/server/sync";

/** Rent, price area, sales tax and local income taxes for every ZIP code, as columns. */
export function GET(request: Request) {
  const zips = getMapZips();
  if (!zips) return Response.json({ error: "No cost-of-living data yet. Sync the data first." }, { status: 404 });
  const version = new URL(request.url).searchParams.get("v");
  return new Response(zips.body, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": version === zips.sha ? "public, max-age=31536000, immutable" : "no-cache",
      ETag: `"${zips.sha}"`,
    },
  });
}
