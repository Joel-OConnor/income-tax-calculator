#!/bin/sh
# Builds the ZIP and state outlines for the ZIP map, and each ZIP's interior point.
#
# Reads the Census cartographic boundary files in raw/ (fetch_tax.sh downloads them) and writes
#   generated/zip-shapes.json  TopoJSON, Albers USA with Alaska and Hawaii moved in,
#                              layers "zips" (property z = ZCTA) and "states" (property s = postal code)
#   generated/zip-points.csv   ZCTA, longitude, latitude of a point inside each ZCTA
#
# Run from any directory: sh dataset/col/build_geo.sh
set -eu

here=$(cd "$(dirname "$0")" && pwd)
# npx -w dataset only finds the workspace from the repository root. Every other path is absolute.
cd "$here/../.."
raw="$here/raw"
out="$here/generated"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

unzip -oq "$raw/cb_2020_us_zcta520_500k.zip" -d "$work/zcta"
unzip -oq "$raw/cb_2024_us_state_5m.zip" -d "$work/state"

# Puerto Rico, the Virgin Islands, Guam, the Northern Marianas and American Samoa
# have no state income tax data, so their ZCTAs are left out.
territories='/^(00[6-9]|969|96799)/'
states='"AS,GU,MP,PR,VI".split(",").indexOf(STUSPS) === -1'

mapshaper="npx --no-install -w dataset mapshaper"

$mapshaper -i "$work/zcta/cb_2020_us_zcta520_500k.shp" \
  -filter "!$territories.test(GEOID20)" \
  -points inner \
  -each 'lon = Math.round(this.x * 1e5) / 1e5, lat = Math.round(this.y * 1e5) / 1e5' \
  -filter-fields GEOID20,lon,lat \
  -rename-fields zcta=GEOID20 \
  -o "$out/zip-points.csv"

$mapshaper -i "$work/zcta/cb_2020_us_zcta520_500k.shp" "$work/state/cb_2024_us_state_5m.shp" combine-files \
  -filter "!$territories.test(GEOID20)" target=cb_2020_us_zcta520_500k \
  -filter-fields GEOID20 target=cb_2020_us_zcta520_500k \
  -rename-fields z=GEOID20 target=cb_2020_us_zcta520_500k \
  -rename-layers zips target=cb_2020_us_zcta520_500k \
  -filter "$states" target=cb_2024_us_state_5m \
  -filter-fields STUSPS target=cb_2024_us_state_5m \
  -rename-fields s=STUSPS target=cb_2024_us_state_5m \
  -rename-layers states target=cb_2024_us_state_5m \
  -proj albersusa target='*' \
  -simplify 6% weighted keep-shapes target='*' \
  -o "$out/zip-shapes.json" format=topojson quantization=100000 target='*' combine-layers

echo "wrote $out/zip-shapes.json and $out/zip-points.csv"
