import { getMapShapes } from "@/server/sync";

/** ZIP and state outlines for the ZIP map. Large, so the browser keeps it until the version changes. */
export function GET(request: Request) {
  const shapes = getMapShapes();
  if (!shapes) return Response.json({ error: "No map outlines yet. Sync the data first." }, { status: 404 });
  const version = new URL(request.url).searchParams.get("v");
  return new Response(shapes.data, {
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": version === shapes.sha256 ? "public, max-age=31536000, immutable" : "no-cache",
      ETag: `"${shapes.sha256}"`,
    },
  });
}
