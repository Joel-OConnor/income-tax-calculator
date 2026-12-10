#!/bin/sh
# Downloads the official files behind dataset/taxes/research/ into dataset/col/raw/taxes/ (not committed).
# Run from anywhere: sh dataset/taxes/fetch.sh
# A file that is already there is kept. Delete it to fetch it again.
# Every URL here answered a plain curl on 2026-12-10. Sources that refuse scripts
# (and the ones we may not redistribute) are listed at the end and in sources.json.
cd "$(dirname "$0")/../col/raw" || exit 1
mkdir -p taxes
fail=0
get() { # get <dest relative to raw/taxes/> <url>
  dest="taxes/$1"
  [ -s "$dest" ] && return 0
  mkdir -p "$(dirname "$dest")"
  if curl -sSfL --max-time 600 -o "$dest.part" "$2"; then
    mv "$dest.part" "$dest"; echo "ok   $1"
  else
    rm -f "$dest.part"; echo "FAIL $1  $2"; fail=$((fail + 1))
  fi
}
ACS5=https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData
ACS1=https://www2.census.gov/programs-surveys/acs/summary_file/2025/table-based-SF/data/1YRData

# ---- Property tax: ACS 2020-2024 by ZCTA, county and town, and 2025 by state ----
for t in b25003 b25032 b25077 b25080 b25082 b25090 b25103; do
  get property/acsdt5y2024-$t.dat $ACS5/acsdt5y2024-$t.dat
done
for t in b25003 b25077 b25082 b25090 b25103; do
  get property/acsdt1y2025-$t.dat $ACS1/acsdt1y2025-$t.dat
done
get property/2024_ACSSubjectDefinitions.pdf https://www2.census.gov/programs-surveys/acs/tech_docs/subject_definitions/2024_ACSSubjectDefinitions.pdf
get property/fhfa_hpi_at_zip5.xlsx https://www.fhfa.gov/hpi/download/annual/hpi_at_zip5.xlsx
# State rate tables (statutory rates by taxing district, for the states where they matter most)
get property/TX_2025-total-rates-levies.xlsx https://comptroller.texas.gov/taxes/property-tax/docs/2025-total-rates-levies.xlsx
get property/FL_millage_taxes_levied.xlsx https://floridarevenue.com/property/Documents/millage_taxes_levied.xlsx
get property/FL_cpi_homestead_exemption.pdf https://www.floridarevenue.com/property/Documents/cpi_homestead_exemption.pdf
get property/NJ_GTRhistory.xlsx https://www.nj.gov/treasury/taxation/lpt/GTRhistory.xlsx
get property/NY_orpts_tax_rates.csv https://data.ny.gov/resource/iq85-sdzs.csv
get property/CT_mill_rates.csv "https://data.ct.gov/api/views/emyx-j53e/rows.csv?accessType=DOWNLOAD"
get property/WI_tvc25.xlsx https://www.revenue.wi.gov/SLFReportscotvc/tvc25.xlsx
get property/WI_2026_first_dollar_credit.pdf https://www.revenue.wi.gov/SLFReportscotvc/2026fdcrno.pdf
get property/WI_2026_lottery_credit.pdf https://www.revenue.wi.gov/slfreportscotvc/2026lotcr.pdf
get property/IN_2026_certified_tax_rates_by_district.xlsx "https://www.in.gov/dA/e257980b4d/2026_Certifed_Tax_Rates_By_District.xlsx?language_id=1"
get property/WA_all_county_levy_detail_2025.xlsx https://dor.wa.gov/sites/default/files/2025-10/All_County_Levy_Detail_2025.xlsx
get property/OR_fy2025-26_property_tax_statistics.xlsx "https://www.oregon.gov/dor/programs/gov-research/Documents/FY%202025-26%20Property%20Tax%20Statistics%20Detail%20Tables.xlsx"
get property/PA_2025-26_homestead_relief_per_district.xlsx "https://www.pa.gov/content/dam/copapwp-pagov/en/education/documents/schools/property-tax-relief/allocations/2025-26%20esttaxreliefperhs.xlsx"
get property/MD_2026_county_local_tax_rates.pdf https://dls.maryland.gov/pubs/prod/NoPblTabPDF/2026CountyLocalTaxRates.pdf
get property/AL_mills_2026.pdf https://www.revenue.alabama.gov/wp-content/uploads/2026/11/MILLS26-Final-11.16.26.pdf
get property/AR_2025_millage_2026_collections.pdf https://www.dfa.arkansas.gov/wp-content/uploads/2025-millage-2026-collections1.pdf
get property/HUD_FY2027_FMR_notice.txt https://www.federalregister.gov/documents/full_text/text/2026/09/01/2026-17891.txt

# ---- Vehicles ----
get vehicle/acsdt5y2024-b25044.dat $ACS5/acsdt5y2024-b25044.dat
get vehicle/acsdt1y2025-b25044.dat $ACS1/acsdt1y2025-b25044.dat
get vehicle/FL_TIP_26A01-01_vehicle_sales_tax_by_state.pdf https://floridarevenue.com/taxes/tips/Documents/TIP_26A01-01.pdf
get vehicle/FL_TIP_25A01-01_trade_in_rules.pdf https://floridarevenue.com/taxes/tips/Documents/TIP_25A01-01.pdf
get vehicle/fhwa_mv1_2024.xlsx https://www.fhwa.dot.gov/policyinformation/statistics/2024/xls/mv1.xlsx
get vehicle/KS_pvd2027mvlevy.pdf https://www.ksrevenue.gov/pdf/pvd2027mvlevy.pdf
get vehicle/VA_2025-local-tax-rates.pdf https://www.tax.virginia.gov/sites/default/files/inline-files/2025-local-tax-rates.pdf

# ---- Sales tax base and local meals taxes ----
get sales/AZ_TPT_RATETABLE_ALL_12012026.csv https://azdor.gov/sites/default/files/document/TPT_RATETABLE_ALL_12012026.csv
get sales/UT_26q4other.xlsx https://files.tax.utah.gov/tax/salestax/rate/26q4other.xlsx
get sales/MN_local_sales_tax_chart_2026Q4.pdf https://www.revenue.state.mn.us/sites/default/files/2026-07/local-sales-and-use-tax-chart-4rd-quarter-2026.pdf
get sales/NY_pub718c_clothing.pdf https://www.tax.ny.gov/pdf/publications/sales/pub718c.pdf
get sales/KY_city_restaurant_tax_list.xlsx "https://kydlgweb.ky.gov/Documents/Cities/City%20Restaurant%20Tax%20List%20--%20KRS%2091A.400.xlsx"
get sales/SC_municipal_hospitality_tax.xlsx "https://rfa.sc.gov/sites/rfa/files/2025-11/Municipal%20Hospitality%20Tax%20Revenues%20and%20Rates.xlsx"

# ---- Motor fuel ----
get fuel/eia_fueltaxes.xlsx https://www.eia.gov/petroleum/marketing/monthly/xls/fueltaxes.xlsx
get fuel/eia_weekly_retail_gasoline.xls https://www.eia.gov/petroleum/gasdiesel/xls/pswrgvwall.xls
get fuel/eia_seds_prices_all.csv https://www.eia.gov/state/seds/sep_prices/total/csv/pr_all.csv
get fuel/fhwa_mf21_2024.xlsx https://www.fhwa.dot.gov/policyinformation/statistics/2024/xls/mf21.xlsx
get fuel/irs_f720.pdf https://www.irs.gov/pub/irs-pdf/f720.pdf
get fuel/FL_county_fuel_tax_chart.pdf https://floridarevenue.com/taxes/Documents/fuel_charts/25B05-05_chart.pdf
get fuel/IN_dn02_gasoline_use_tax.pdf https://www.in.gov/dor/files/reference/dn02.pdf
get fuel/HI_202610fuels.pdf https://files.hawaii.gov/tax/stats/monthly/202610fuels.pdf

# ---- Utilities and telecom ----
get utility/fcc_usf_factor_2026Q4.pdf https://docs.fcc.gov/public/attachments/DA-26-946A1.pdf
get utility/fcc_usf_factor_2027Q1.pdf https://docs.fcc.gov/public/attachments/DA-26-1253A1.pdf
get utility/eia_f8612025.zip https://www.eia.gov/electricity/data/eia861/zip/f8612025.zip
get utility/eia_residential_gas_price.xls https://www.eia.gov/dnav/ng/xls/NG_PRI_SUM_A_EPG0_PRS_DMCF_A.xls
get utility/FL_cst_rate_table.xlsx https://floridarevenue.com/taxes/Documents/cst_rate_table.xlsx
get utility/FL_mpst.xlsx https://floridarevenue.com/taxes/Documents/mpst.xlsx
get utility/IL_telecom_rates_2026-04.txt https://tax.illinois.gov/content/dam/soi/en/web/tax/research/taxrates/documents/telecomrates/machinereadablefiletelecom04-04-2026.txt
get utility/MO_rates_october2026.xlsx https://dor.mo.gov/pdf/rates/2026/october2026.xlsx
get utility/CA_sco_city_uut.csv "https://bythenumbers.sco.ca.gov/api/views/v3bn-nbih/rows.csv?accessType=DOWNLOAD"

# ---- Alcohol and tobacco ----
get excise/niaaa_pcyr1970-2024.txt https://www.niaaa.nih.gov/sites/default/files/pcyr1970-2024_final.txt
get excise/census_FY2025_STC_flat.txt https://www2.census.gov/programs-surveys/stc/datasets/2025/FY2025-Flat-File.txt
get excise/census_2023_lottery.xlsx "https://www2.census.gov/programs-surveys/state/tables/2023/2023%20Lottery%20Table.xlsx"

# ---- Travel, insurance, real estate transfer ----
get federal/irs_rp-25-32.pdf https://www.irs.gov/pub/irs-drop/rp-25-32.pdf
get travel/faa_aviation_excise_rates_2026.pdf https://www.faa.gov/about/budget/aatf/Current-Aviation-Excise-Tax-Structure-and-Rates-2026.pdf
get travel/faa_pfc_airports_2026-11-30.xlsx https://www.faa.gov/sites/faa.gov/files/2026-11/arp-pfc-monthly-reports-airports-20261130.xlsx
get insurance/KY_2026-2027_tax_schedule.xls "https://insurance.ky.gov/ppc/Documents/2026-2027%20Tax%20Schedule.xls"
get insurance/KY_2026-2027_tax_code_descriptions.xls "https://insurance.ky.gov/ppc/Documents/2026-2027%20Tax%20Code%20Descriptions.xls"

# ---- Federal, indirect, income beyond wages ----
get federal/dol_sigpros_July2026.pdf https://oui.doleta.gov/unemploy/content/sigpros/2020-2029/July2026.pdf
get federal/dol_aetr-2026est.pdf https://oui.doleta.gov/unemploy/docs/aetr-2026est.pdf
get federal/dol_futa_credit_states_2026.xlsx https://oui.doleta.gov/unemploy/docs/final_credit_states_2026.xlsx
get federal/treasury_ota_distribution_2025.xlsx https://home.treasury.gov/system/files/131/Distribution-of-Tax-Burden-Current-Law-2025.xlsx
get federal/irs_soi_23in14ar.xls https://www.irs.gov/pub/irs-soi/23in14ar.xls
get federal/irs_soi_23in33ar.xls https://www.irs.gov/pub/irs-soi/23in33ar.xls
get federal/irs_soi_23zpallagi.csv https://www.irs.gov/pub/irs-soi/23zpallagi.csv
get federal/irs_soi_histab20.xlsx https://www.irs.gov/pub/irs-soi/histab20.xlsx
get federal/OH_JEDTaxRates.csv "https://thefinder.tax.ohio.gov/api/file-downloads/content?target=%2Ffinder%2Fapi%2Fv1%2Ftax-rates%2Fdownloads%2FJEDTaxRates.csv"
get federal/WA_lni_2026_rates_by_class.pdf https://www.lni.wa.gov/insurance/_docs/2026RatesBusTypeClassCode.pdf

# ---- Totals to check against ----
get checks/census_2024_individual_unit_files.zip https://www2.census.gov/programs-surveys/gov-finances/tables/2024/2024_Individual_Unit_Files.zip
get checks/census_FY2025_STC_detailed.xlsx https://www2.census.gov/programs-surveys/stc/tables/2025/FY2025-STC-Detailed-Table-Transposed.xlsx
get checks/census_qtax_2026q2t3.xlsx https://www2.census.gov/programs-surveys/qtax/tables/2026/q2t3.xlsx
get checks/census_NST-EST2025-ALLDATA.csv https://www2.census.gov/programs-surveys/popest/datasets/2020-2025/state/totals/NST-EST2025-ALLDATA.csv
get checks/bea_SAINC.zip https://apps.bea.gov/regional/zip/SAINC.zip
get checks/bea_NipaDataA.txt https://apps.bea.gov/national/Release/TXT/NipaDataA.txt
get checks/dccfo_2023_51_city_study.pdf "https://ora-cfo.dc.gov/sites/default/files/dc/sites/ora-cfo/documents/2023%2051City%20Study_FINAL.pdf"

echo "done, $fail failed"
# Not fetched here, on purpose:
# - Tax Foundation (CC BY-NC), ITEP (all rights reserved), HVS, NAIC, Lincoln Institute, NCSL: cross-checks only,
#   open them from sources.json when needed and do not commit their figures.
# - The Streamlined Sales Tax taxability matrix: its download URL carries form ids that change when a state
#   republishes. Read the current ids from the board's /api/forms list (published forms only), as noted in README.md.
# - Two Kentucky files that return 403 to curl. Save them by hand from a browser if you need them:
#     taxes/vehicle/KY_2026_MOTAX_rate_book.pdf
#       https://revenue.ky.gov/News/Publications/Motor%20Vehicle%20Tax%20Rate%20Books/2026%20MOTAX%20Rate%20Book.pdf
#     taxes/utility/KY_2026-2027_local_district_tax_levies.xlsx
#       https://education.ky.gov/districts/SEEK/Documents/2026-2027%20Local%20District%20Tax%20Levies.xlsx
# - Sites that refuse scripts (michigan.gov, maine.gov, tax.vermont.gov, dat.maryland.gov, cbo.gov, bls.gov and
#   most state DMVs): the facts read from them are in research/ with a source URL per row.
[ "$fail" -eq 0 ]
