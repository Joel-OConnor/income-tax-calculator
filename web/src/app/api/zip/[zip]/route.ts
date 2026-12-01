import { lookupZip } from "@/server/sync";

export const dynamic = "force-dynamic";

/** Rent and place name for one ZIP code. */
export async function GET(_request: Request, { params }: { params: Promise<{ zip: string }> }) {
  const { zip } = await params;
  if (!/^\d{5}$/.test(zip)) {
    return Response.json({ error: "A ZIP code is five digits" }, { status: 400 });
  }
  const place = lookupZip(zip);
  if (!place) return Response.json({ error: "No rent data for that ZIP code" }, { status: 404 });
  return Response.json(place);
}
