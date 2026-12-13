#!/bin/sh
# Downloads the official sales tax and local income tax tables the ZIP map is built from,
# plus the Census and BEA geography and price files, into raw/ (not committed).
# Run from anywhere: sh dataset/col/fetch_tax.sh
# A file that is already there is kept. Delete it to fetch it again.
set -u

raw="$(cd "$(dirname "$0")" && pwd)/raw"
mkdir -p "$raw/tax" "$raw/geo"
failed=""

get() { # get <dest relative to raw/> <url>
  dest="$raw/$1"
  if [ -s "$dest" ]; then return; fi
  if curl -sSfL --max-time 300 -o "$dest.part" "$2"; then
    mv "$dest.part" "$dest"
    echo "ok   $1"
  else
    rm -f "$dest.part"
    echo "FAIL $1  $2"
    failed="$failed $1"
  fi
  sleep 1
}

SST=https://www.streamlinedsalestax.org/ratesandboundry/Rates

# ---- Sales tax, by state ----
get tax/AL_taxrates.csv https://www.revenue.alabama.gov/wp-content/uploads/2024/03/taxrates.csv
get tax/AK_rates_by_zip.xlsx https://arsstc.org/wp-content/uploads/2026/10/ARRSTC-Sales-Tax-Rate-Sheet-with-Zip-Codes-10-1-2026.xlsx
get tax/AK_rates.xlsx https://arsstc.org/wp-content/uploads/2026/10/ARSSTC-Sales-Tax-Rate-Sheet-10-1-26.xlsx
get tax/AZ_TPT_RATETABLE_ALL_10012026.csv https://azdor.gov/sites/default/files/document/TPT_RATETABLE_ALL_10012026.csv
get tax/AR_SST_rates_2026Q4.csv $SST/ARR2026Q4AUG28.csv
get tax/CA_SalesTaxRates10-1-26.xlsx https://www.cdtfa.ca.gov/taxes-and-fees/SalesTaxRates10-1-26.xlsx
get tax/CO_jurisdiction_rates_2026H2.xlsx https://tax.colorado.gov/sites/default/files/2026-10/Colorado_Jurisdiction_Codes_Rates_July-Dec2026.xlsx
get tax/FL_2026LDSSrates.xlsx https://edr.state.fl.us/content/local-government/data/county-municipal/2026LDSSrates.xlsx
get tax/FL_dr15dss_26.pdf https://floridarevenue.com/Forms_library/current/dr15dss_26.pdf
get tax/GA_general_rate_chart_2026-10.pdf "https://dor.georgia.gov/document/document/httpsdorgeorgiagovdocumentdocumentgeneral-rate-chart-effective-october-1-2026/download"
get tax/IL_ordmache-prior.txt https://tax.illinois.gov/content/dam/soi/en/web/tax/research/taxrates/documents/salestaxrates/ordmache-prior.txt
get tax/IL_ordmacha-prior.txt https://tax.illinois.gov/content/dam/soi/en/web/tax/research/taxrates/documents/salestaxrates/ordmacha-prior.txt
get tax/IL_grocerymache-current.txt https://tax.illinois.gov/content/dam/soi/en/web/tax/research/taxrates/documents/salestaxrates/grocerymache-current.txt
get tax/IA_status_all_jurisdictions.xlsx "https://revenue.iowa.gov/media/195/download?inline"
get tax/KS_pub1700_2026-10.xlsx https://ksrevenue.gov/pdf/pub17001026.xlsx
get tax/MN_zip_code_search_2026q4.xlsx https://www.revenue.state.mn.us/sites/default/files/2026-08/mn-zip-code-search-2026q4.xlsx
get tax/MO_jurisdiction_total_rate_q4_2026.xlsx https://dor.mo.gov/taxation/business/tax-types/sales-use/documents/dor-jurisdiction-total-rate-q4-2026.xlsx
get tax/MO_rate_database_q4_2026.xlsx https://dor.mo.gov/taxation/business/tax-types/sales-use/documents/dor-rate-database-q4-2026.xlsx
get tax/NE_TaxData_2026Q4.zip https://revenue.nebraska.gov/sites/default/files/doc/NETaxData_2026Q4.zip
get tax/NE_rates_2026-07-01.pdf https://revenue.nebraska.gov/sites/default/files/doc/tax-forms/2026/salestax/slstax_rates_07-01-2026.pdf
get tax/NM_GRT_2026-07_2027-06.zip "https://gstore.unm.edu/apps/rgis/datasets/9c374cf7-70a3-434d-af2a-a7f84547315b/New_Mexico_gross_receipts_tax_July_2026_June_2027.original.zip"
get tax/NY_pub718.pdf https://www.tax.ny.gov/pdf/publications/sales/pub718.pdf
get tax/NC_rates_2026-07-01.csv "https://files.nc.gov/dor/2026-07/Total%20Current%20S%26U%20Tax%20Rates%20Effective%207-1-2026.csv?VersionId=ElqhJ0.mOvx4XuJtmdTrZPSRs4.e4adM"
get tax/ND_q4-2026-rate-file.csv "https://www.tax.nd.gov/sites/default/files/documents/Sales%20and%20Use/q4-2026-rate-file.csv"
get tax/ND_fips-codes-10-2026.pdf https://www.tax.nd.gov/sites/default/files/documents/forms/business/sales-use/local-jurisdiction-rates/2026-jurisdiction/fips-codes-10-2026.pdf
get tax/OH_SST_rates_2026Q4.csv $SST/OHR2026Q4SEP17.csv
get tax/OK_Currentcsv.csv https://oklahoma.gov/content/dam/ok/en/tax/documents/resources/publications/businesses/csv-excel-rates/Currentcsv.csv
get tax/SC_ST575.pdf https://dor.sc.gov/sites/dor/files/forms/ST575.pdf
get tax/SD_municipal_tax_schedule_2026-07.xlsx https://dor.sd.gov/media/jrmivhcu/municipal-sj-tax-schedule-2026-07.xlsx
get tax/TN_SST_rates_2026Q4.csv https://www.tn.gov/content/dam/tn/revenue/documents/taxes/sales/streamlined/TNR2026Q4AUG21.csv
get tax/TX_city-rates.xlsx https://comptroller.texas.gov/taxes/sales/docs/city-rates.xlsx
get tax/TX_county-rates.html https://comptroller.texas.gov/taxes/sales/county.php
get tax/TX_spd-rates.html https://comptroller.texas.gov/taxes/sales/spd.php
get tax/UT_26q4combined.xlsx https://files.tax.utah.gov/tax/salestax/rate/26q4combined.xlsx
get tax/VT_SST_rates_2027Q1.zip $SST/VTR2027Q1NOV20.zip
get tax/VA_rates_by_locality_by_date.xlsx https://www.tax.virginia.gov/sites/default/files/inline-files/sales-and-use-tax-rates-by-locality-by-date.xlsx
get tax/WA_LOCCODE_PUBLIC_26Q4.zip https://dor.wa.gov/sites/default/files/2026-08/LOCCODE_PUBLIC_26Q4.zip
get tax/WA_Rates_26Q4.zip https://dor.wa.gov/sites/default/files/2026-08/Rates_26Q4.zip
get tax/WV_SST_rates_2027Q1.csv $SST/WVR2027Q1SEP11.csv
get tax/WV_municipalities.pdf https://tax.wv.gov/Documents/SUT/MunicipalitiesImposingSalesAndUseTaxes.pdf
get tax/WI_SST_rates_2027Q1.csv $SST/WIR2027Q1NOV20.csv
get tax/WY_SST_rates_2027Q1.csv $SST/WYR2027Q1NOV10.csv

# ---- Local income taxes ----
get tax/MD_2026_withholding.pdf https://www.marylandcomptroller.gov/content/dam/mdcomp/md/state-payroll/memos/2026/2026-maryland-state-and-local-withholding-information.pdf
get tax/IN_dn01.pdf https://www.in.gov/dor/files/dn01.pdf
get tax/IA_school_surtax.pdf https://revenue.iowa.gov/media/4382/download
get tax/OH_sdit_list.pdf https://dam.assets.ohio.gov/image/upload/tax.ohio.gov/tax_analysis/tax_data_series/school_district_data/sdit_list.pdf
get tax/OH_muni_rates.csv "https://thefinder.tax.ohio.gov/api/file-downloads/content?target=%2Ffinder%2Fapi%2Fv1%2Ftax-rates%2Fdownloads%2FMuni%2FOHMuniRateTable.csv"
get tax/OH_sd_rates.csv "https://thefinder.tax.ohio.gov/api/file-downloads/content?target=%2Ffinder%2Fapi%2Fv1%2Ftax-rates%2Fdownloads%2FSD%2FOHSDRateTable.csv"
get tax/PA_eit_register_2026.xls "https://apps.dced.pa.gov/munstats-public/ReportToPdf.aspx?report=EitWithCollector_Dyn_Excel&paramList=O;2026"
get tax/KY_kaco_occupational_2026.pdf https://kaco.org/media/7051/2026-databrief-occupationaltaxes.pdf
get tax/NY_it201i_2025.pdf https://www.tax.ny.gov/pdf/2025/inc/it201i_2025.pdf

# ---- Geography and prices ----
get geo/tab20_zcta520_cousub20_natl.txt https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_cousub20_natl.txt
for st in 19 21 42 39; do
  get geo/tl_2025_${st}_unsd.zip https://www2.census.gov/geo/tiger/TIGER2025/UNSD/tl_2025_${st}_unsd.zip
done
get geo/tl_2025_21_elsd.zip https://www2.census.gov/geo/tiger/TIGER2025/ELSD/tl_2025_21_elsd.zip
get geo/tl_2025_21_scsd.zip https://www2.census.gov/geo/tiger/TIGER2025/SCSD/tl_2025_21_scsd.zip
get geo/acsdt5y2024-b01003.dat https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat
get PARPP.zip https://apps.bea.gov/regional/zip/PARPP.zip
get MARPP.zip https://apps.bea.gov/regional/zip/MARPP.zip
get list1_2023.xlsx https://www2.census.gov/programs-surveys/metro-micro/geographies/reference-files/2023/delineation-files/list1_2023.xlsx
get cb_2020_us_zcta520_500k.zip https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_zcta520_500k.zip
get cb_2024_us_state_5m.zip https://www2.census.gov/geo/tiger/GENZ2024/shp/cb_2024_us_state_5m.zip
get tab20_zcta520_county20_natl.txt https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt
get tab20_zcta520_place20_natl.txt https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_place20_natl.txt
get tab20_ua20_zcta520_natl.txt https://www2.census.gov/geo/docs/maps-data/data/rel2020/ua/tab20_ua20_zcta520_natl.txt
get 2020_Census_ua_list_all.xlsx https://www2.census.gov/geo/docs/reference/ua/2020_Census_ua_list_all.xlsx
get eia_seds_pr_all.csv https://www.eia.gov/state/seds/sep_prices/total/csv/pr_all.csv

# HUD, BLS and DOL block scripted downloads; README.md lists the files to save into raw/ by hand.

if [ -n "$failed" ]; then echo "Failed:$failed"; exit 1; fi
echo "All files present."
