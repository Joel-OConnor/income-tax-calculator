"""Louisiana: state 5% plus parish, municipal and district sales taxes.

There is no official statewide rate file. The Louisiana Sales and Use Tax Commission for
Remote Sellers publishes, on its remittance-rate lookup, the local rate the tax authority
gives for every domicile (rate area) in each parish, by filing period. The table below is that
lookup for the October 2026 period, read from the HTML for all 64 parishes on 2026-12-01 and
written out by script (not by hand). The "Tax Rate" column is the local rate only; the state
5% (LDR RIB 25-007) is added here.

A domicile that straddles two collectors (e.g. Shreveport inside Bossier Parish, code 0809)
appears in both parish tables with each collector's share, so rates are summed by code.

Each ZCTA whose main incorporated place (>= 50% of its land) matches a municipal domicile in
its parish gets that domicile's rate; every other ZCTA gets the parish's own domicile (its
unincorporated rate), except for the few unincorporated domiciles placed by SUBAREAS
(Calcasieu Ward 1, South Lafourche, Washington Ward 4). Economic development districts, fire,
drainage, hospital and school tax districts that cover only part of a parish aren't placed
(e.g. unincorporated East Baton Rouge inside the Central school district, 1708, at 6%).

Groceries: food for home consumption is exempt from the state tax but not, as a rule, from
parish and municipal taxes, so the grocery rate is the full local rate.
"""

from __future__ import annotations

import re
from collections import defaultdict

from ctx import norm

STATE = "LA"
STATE_RATE = 5.0

SOURCES = {
    "la-remote-sellers-rates": {
        "name": "Louisiana Sales and Use Tax Commission for Remote Sellers, remittance rates by parish and domicile (filing period Oct 2026)",
        "url": "https://remotesellersfiling.louisiana.gov/lookup/lookup.aspx",
    },
    "la-ldr-rib-25-007": {
        "name": "Louisiana Department of Revenue, RIB 25-007, state sales tax rate from 2025-01-01",
        "url": "https://dam.ldr.la.gov/lawspolicies/RIB%2025-007%20-%20State%20Sales%20Tax%20Rate.pdf",
    },
}

NOTES = [
    "Louisiana's 5% state rate plus parish and city rates as each parish's collector reports them to the state's remote sellers commission for October 2026.",
    "Outside a city, a ZIP gets the parish's own unincorporated rate (with separate rates for Calcasieu Ward 1, South Lafourche and the area around Bogalusa). Smaller districts (economic development, fire, drainage, hospital, school) that cover part of a parish aren't placed.",
    "Groceries are exempt from the 5% state tax but most parish and city taxes still apply to them, so the grocery rate is the full local rate. Cameron Parish reports a 0% local rate, so its ZIPs show 5% and no grocery tax.",
]

# The parish's own domicile where the table has none named "<Parish> Parish".
UNINCORPORATED = {
    "0300": "0304",  # Ascension: East Ascension outside Gonzales or Sorrento (West Ascension outside Donaldsonville, 0303, is the same 4.5%)
    "1000": "1008",  # Calcasieu: unincorporated areas except Ward 1 (Ward 1, 1007, is 4.25%)
    "1200": "1201",  # Cameron: parish sales
    "2000": "2007",  # Evangeline: rural sales
    "2900": "2911",  # Lafourche: north unincorporated area (south, 2912, is 5.4%)
    "5000": "5007",  # St. Martin: District 1 (District 2 outside Broussard, 5006, is the same 3.5%)
    "5100": "5103",  # St. Mary: Wards 1, 2, 3, 4, 7 and 10 (the other unincorporated wards are the same 4.45%)
}

# Unincorporated domiciles the lookup defines by area, placed by the largest Census place in
# the ZCTA (only when no incorporated place covers half its land). Anything else unincorporated
# gets the parish default above.
#   Calcasieu 1007 "Ward I Only Moss Bluffs Gillis & Topsy": the domicile names its communities.
#   Lafourche 2912 "South Unincorporated Area" (5.4%, the same as Golden Meadow, 2903): the
#     collector's filing instructions describe it as Road District 2 south of the Intracoastal
#     Canal. Cut Off, Galliano and Golden Meadow lie wholly south of the canal. Larose
#     straddles it and the 70373 interior point is north of it, so 70373 stays north (2911).
#   Washington 5904 "Within the 4th Ward but outside BOGALUSA": the land around Bogalusa.
SUBAREAS = {
    "1000": {"1007": {"Moss Bluff CDP", "Gillis CDP"}},
    "2900": {"2912": {"Cut Off CDP", "Galliano CDP", "Golden Meadow town"}},
    "5906": {"5904": {"Bogalusa city"}},
}

# (parish table, domicile code, domicile name, local rate %): the lookup's rows, Oct 2026.
ROWS = [
    # Acadia Parish (0100)
    ("0100", "0100", 'Acadia Parish', 4.25),
    ("0100", "0101", 'City of Cowley', 5.5),
    ("0100", "0102", 'Church Point', 5.25),
    ("0100", "0103", 'Estherwood', 4.25),
    ("0100", "0104", 'Town of Iota', 5.25),
    ("0100", "0105", 'Village of Morse', 4.25),
    ("0100", "0106", 'City of Rayne', 5.0),
    ("0100", "0107", 'Mermentau', 4.25),
    ("0100", "0108", 'Eunice City limits in Acadia Parish', 3.25),
    ("0100", "0109", 'Basile City limits in Acadia Parish', 3.25),
    ("0100", "0110", 'Duson City limits in Acadia Parish', 3.25),
    ("0100", "0111", 'Acadia Parish EDD', 6.25),
    # Allen Parish (0200)
    ("0200", "0200", 'Allen Parish', 4.7),
    ("0200", "0202", 'City of Oakdale', 6.0),
    ("0200", "0203", 'Town of Oberlin', 6.0),
    ("0200", "0204", 'Town of Elizabeth', 6.0),
    ("0200", "0205", 'Town of Kinder', 6.0),
    ("0200", "0206", 'Village of Reeves', 5.7),
    # Ascension Parish (0300)
    ("0300", "0301", 'West Ascension Within Donaldsonville', 5.0),
    ("0300", "0302", 'East Ascension Within Gonzales', 4.5),
    ("0300", "0303", 'West Ascension Outside Donaldsonville', 4.5),
    ("0300", "0304", 'East Ascension Outside Gonzales or Sorrento', 4.5),
    ("0300", "0305", 'East Ascension Within Sorrento', 4.5),
    ("0300", "0306", 'Tanger Mall DD', 5.5),
    ("0300", "0307", 'Donaldsonville Annexation Area', 6.0),
    ("0300", "0308", 'East Ascension Within Gonzales Conway Annexed Area', 5.5),
    ("0300", "0309", 'Hwy 30 EDD', 4.5),
    ("0300", "0310", 'Riverplex Megapark EDD', 4.5),
    ("0300", "0311", 'Gonzales-Common Area 1', 4.5),
    ("0300", "0312", 'Gonzales - Common Areas 3, 4 & 5', 4.5),
    ("0300", "0313", 'Gonzales-Annexations No Agreement', 5.25),
    # Assumption Parish (0400)
    ("0400", "0400", 'Assumption Parish', 5.0),
    ("0400", "0401", 'Village of Napoleonville', 5.5),
    # Avoyelles Parish (0500)
    ("0500", "0500", 'Avoyelles Parish', 3.25),
    ("0500", "0501", 'Cottonport', 5.25),
    ("0500", "0502", 'Bunkie', 5.25),
    ("0500", "0503", 'Plaucheville', 5.25),
    ("0500", "0504", 'Moreauville', 4.75),
    ("0500", "0505", 'Marksville', 5.25),
    ("0500", "0506", 'Simmesport', 5.25),
    ("0500", "0507", 'Mansura', 5.25),
    ("0500", "0508", 'Hessmer', 4.25),
    # Beauregard Parish (0600)
    ("0600", "0600", 'Beauregard Parish', 4.75),
    ("0600", "0601", 'DeRidder', 5.0),
    ("0600", "0602", 'Merryville', 5.0),
    ("0600", "5807", 'City of DeRidder in Vernon Parish', 2.25),
    # Bienville Parish (0700)
    ("0700", "0700", 'Bienville Parish', 3.0),
    ("0700", "0701", 'Town of Ringgold', 5.0),
    ("0700", "0703", 'Town of Arcadia', 4.5),
    ("0700", "0704", 'Town of Gibsland', 5.0),
    ("0700", "0705", 'Village of Castor', 4.0),
    ("0700", "0707", 'Village of Saline School Board Policy Jury', 4.0),
    # Bossier Parish (0800)
    ("0800", "0800", 'Bossier Parish', 4.25),
    ("0800", "0801", 'Bossier City', 5.0),
    ("0800", "0802", 'Plain Dealing', 5.25),
    ("0800", "0803", 'Benton', 5.25),
    ("0800", "0804", 'Haughton', 5.25),
    ("0800", "0809", 'Shreveport inside Bossier Parish', 2.5),
    ("0800", "0913", 'City of Bossier in Caddo Parish', 2.5),
    # Caddo Parish (0900)
    ("0900", "0809", 'Shreveport ONLY', 2.75),
    ("0900", "0900", 'Caddo Parish', 3.35),
    ("0900", "0902", 'Oil City', 5.35),
    ("0900", "0903", 'Vivian', 5.35),
    ("0900", "0904", 'Shreveport', 4.6),
    ("0900", "0905", 'Mooringsport', 5.35),
    ("0900", "0906", 'Greenwood', 5.35),
    ("0900", "0907", 'Rodessa', 5.35),
    ("0900", "0908", 'Blanchard', 5.35),
    ("0900", "0909", 'Ida Sch', 6.35),
    ("0900", "0910", 'N Caddo Hosp Dist', 4.35),
    ("0900", "0911", 'Mall EDD', 5.6),
    ("0900", "0912", 'Caddo Fire District #1', 4.35),
    ("0900", "0913", 'School Board/Law Enf within the City of Bossier', 1.85),
    ("0900", "0914", 'Caddo Fire Dist #3', 4.35),
    ("0900", "0915", 'Hosston', 5.35),
    ("0900", "0916", 'I-49 North Corridor EDD', 7.35),
    # Calcasieu Parish (1000)
    ("1000", "1001", 'City of Lake Charles', 5.75),
    ("1000", "1002", 'City of Sulphur', 5.75),
    ("1000", "1003", 'Town of Iowa', 5.75),
    ("1000", "1004", 'City of Dequincy', 5.75),
    ("1000", "1005", 'City of Westlake', 5.75),
    ("1000", "1006", 'Town of Vinton', 5.75),
    ("1000", "1007", 'Ward I Only Moss Bluffs Gillis & Topsy', 4.25),
    ("1000", "1008", 'Unincorporated Areas Except Ward1', 5.75),
    ("1000", "1010", 'Opelram Economic Development District', 7.75),
    ("1000", "1012", 'MorganField Economic Development District', 6.75),
    ("1000", "1013", 'Lakefront Economic Development District', 6.75),
    ("1000", "1014", 'Nelson Market Economic Development District', 6.75),
    ("1000", "1015", 'Westlake Opportunity District', 7.75),
    # Caldwell Parish (1100)
    ("1100", "1100", 'Caldwell Parish', 5.0),
    ("1100", "1101", 'Columbia Sales', 5.0),
    ("1100", "1102", 'Village of Grayson', 5.0),
    # Cameron Parish (1200)
    ("1200", "1201", 'Parish Sales', 0.0),
    # Catahoula Parish (1300)
    ("1300", "1300", 'Catahoula Parish', 6.0),
    ("1300", "1301", 'Jonesville Sales', 7.0),
    # Claiborne Parish (1400)
    ("1400", "1400", 'Claiborne Parish', 3.625),
    ("1400", "1401", 'HAYNESVILLE', 5.125),
    ("1400", "1402", 'HOMER', 6.0),
    ("1400", "1403", 'JUNCTION CITY', 4.625),
    ("1400", "1404", 'VILLAGE OF Athens', 4.625),
    # Concordia Parish (1500)
    ("1500", "1500", 'Concordia Parish', 4.75),
    ("1500", "1501", 'Vidalia Sales', 4.75),
    ("1500", "1502", 'Ferriday Sales', 3.75),
    ("1500", "1503", 'VREDD Sales', 6.75),
    # DeSoto Parish (1600)
    ("1600", "1600", 'DeSoto Parish', 4.0),
    ("1600", "1601", 'Logansport', 5.0),
    ("1600", "1602", 'Mansfield', 5.5),
    ("1600", "1603", 'Stonewall', 5.0),
    ("1600", "1604", 'South Mansfield', 5.0),
    ("1600", "1605", 'Grand Cane', 5.25),
    ("1600", "1606", 'Keatchie', 5.0),
    # East Baton Rouge Parish (1700)
    ("1700", "1700", 'East Baton Rouge Parish', 5.5),
    ("1700", "1701", 'City of Baton Rouge EBRP School District', 5.5),
    ("1700", "1702", 'City of Baker Baker School District', 6.0),
    ("1700", "1703", 'City of Central Central School District', 6.0),
    ("1700", "1705", 'City of Zachary Zachary School District', 5.5),
    ("1700", "1706", 'Parish of E.B.R. Zachary School District', 5.5),
    ("1700", "1707", 'City of Baker EBRP School District', 6.0),
    ("1700", "1708", 'Parish of E.B.R Central School District', 6.0),
    ("1700", "1709", 'Parish of E.B.R. American EDD', 6.5),
    ("1700", "1710", 'Harveston EDD', 7.5),
    ("1700", "1711", 'Third Florida EDD', 7.5),
    ("1700", "1712", 'City of St George/EBR School Dist', 5.5),
    ("1700", "1713", 'Southern Univ EDD-City of BR', 6.5),
    ("1700", "1714", 'Southern Univ EDD-EBR Parish', 6.5),
    ("1700", "1715", 'LSU EDD', 6.5),
    ("1700", "1716", 'LSU EDD Athletic Subdistrict', 7.5),
    ("1700", "1717", 'Bayou Fountain EDD-City of BR', 7.5),
    ("1700", "1718", 'Bayou Fountain EDD-Unincorp EBR Parish', 7.5),
    # East Carroll Parish (1800)
    ("1800", "1800", 'East Carroll Parish', 5.0),
    ("1800", "1801", 'Lake Providence Sales', 7.0),
    # East Feliciana Parish (1900)
    ("1900", "1900", 'East Feliciana Parish', 5.0),
    ("1900", "1901", 'Slaughter', 6.0),
    # Evangeline Parish (2000)
    ("2000", "2001", 'Town of Ville Platte', 6.0),
    ("2000", "2002", 'Town of Basile', 6.0),
    ("2000", "2003", 'Town of Mamou', 6.0),
    ("2000", "2004", 'Village of Pine Prairie', 6.0),
    ("2000", "2005", 'Village of Chataignier', 6.0),
    ("2000", "2006", 'Village of Turkey Creek', 6.0),
    ("2000", "2007", 'RURAL SALES', 6.0),
    # Franklin Parish (2100)
    ("2100", "2100", 'Franklin Parish', 4.0),
    ("2100", "2101", 'City of Winnsboro', 6.0),
    ("2100", "2102", 'Town of Wisner', 5.0),
    ("2100", "2103", 'Town of Gilbert', 5.0),
    ("2100", "2104", 'Town of Baskin', 5.0),
    # Grant Parish (2200)
    ("2200", "2200", 'Grant Parish', 4.0),
    ("2200", "2201", 'Town of Colfax', 6.0),
    ("2200", "2202", 'Town of Pollock', 5.0),
    ("2200", "2203", 'Village of Georgetown', 6.0),
    ("2200", "2204", 'Village of Creola', 6.0),
    ("2200", "2205", 'Town of Montgomery', 5.0),
    ("2200", "2206", 'Village of Dry Prong', 5.0),
    # Iberia Parish (2300)
    ("2300", "2300", 'Iberia Parish', 4.25),
    ("2300", "2301", 'Delcambre', 5.0),
    ("2300", "2304", 'New Iberia', 5.5),
    ("2300", "2305", 'Jeanerette', 4.75),
    ("2300", "2306", 'Loreauville', 4.5),
    ("2300", "2307", 'EDD #1 Iberia Parish', 5.25),
    ("2300", "2308", 'New Iberia Annexations', 5.75),
    ("2300", "2309", 'HWY 14-EDD #1', 6.25),
    ("2300", "2310", 'Hwy 182 EDD', 6.25),
    ("2300", "2311", 'New Iberia EDD #3', 6.0),
    # Iberville Parish (2400)
    ("2400", "2400", 'Iberville Parish', 5.25),
    ("2400", "2401", 'City of St. Gabriel Corporate Limits Only', 5.916),
    ("2400", "2402", 'UCC Economic Dev. Dist.', 7.916),
    # Jackson Parish (2500)
    ("2500", "2500", 'Jackson Parish', 4.0),
    ("2500", "2501", 'Jonesboro', 5.0),
    ("2500", "2502", 'Hodge', 5.0),
    ("2500", "2503", 'East Hodge', 5.0),
    ("2500", "2504", 'North Hodge', 5.0),
    ("2500", "2505", 'Eros', 5.0),
    ("2500", "2506", 'Chatham', 5.0),
    # Jefferson Davis Parish (2700)
    ("2700", "2700", 'Jefferson Davis Parish', 5.5),
    ("2700", "2701", 'Town of Welsh', 5.5),
    ("2700", "2702", 'Town of Elton', 5.5),
    ("2700", "2703", 'City of Jennings', 6.0),
    ("2700", "2704", 'Town of Lake Authur', 6.0),
    ("2700", "2705", 'Village of Fenton', 5.5),
    ("2700", "2706", 'Sales Tax Dist #1', 6.0),
    ("2700", "2708", 'Jennings EDD #1', 7.0),
    ("2700", "2709", 'Welsh EDD #1', 7.5),
    ("2700", "2710", 'Iowa-Lacassine EDD', 7.5),
    # Jefferson Parish (2600)
    ("2600", "2600", 'Jefferson Parish', 4.75),
    ("2600", "2602", 'City of Harahan', 5.55),
    # Lafayette Parish (2800)
    ("2800", "0110", 'Town of Duson Acadia Parish', 3.0),
    ("2800", "2800", 'Lafayette Parish', 4.0),
    ("2800", "2801", 'City of Lafayette', 4.0),
    ("2800", "2802", 'Town of Duson', 5.0),
    ("2800", "2803", 'City of Carencro', 5.0),
    ("2800", "2804", 'Town of Youngsville', 5.5),
    ("2800", "2805", 'City of Scott outside EDDs', 5.0),
    ("2800", "2807", 'City of Broussard in Lafayette Parish', 4.5),
    ("2800", "2809", 'City of Scott Appollo EDD', 6.0),
    ("2800", "2810", 'City of Scott Destination Point EDD', 6.0),
    ("2800", "2812", 'City of Lafayette I-10 @ MM103 EDD', 5.0),
    ("2800", "2813", 'City of Carencro I-49 EDD', 6.0),
    ("2800", "2815", 'Downtown Lafayette EDD', 5.0),
    ("2800", "2816", 'University Gateway EDD', 5.0),
    ("2800", "2817", 'Northway EDD', 5.0),
    ("2800", "2818", 'Holy Rosary EDD', 5.0),
    ("2800", "2819", 'Trappey EDD', 6.0),
    ("2800", "2820", 'I-10 Corridor MM 103', 6.0),
    ("2800", "2821", 'ULL - EDD', 5.0),
    ("2800", "5008", 'City of Broussard in St. Martin Parish', 2.5),
    # Lafourche Parish (2900)
    ("2900", "2901", 'Thibodaux', 5.35),
    ("2900", "2902", 'Lockport', 5.15),
    ("2900", "2903", 'Golden Meadow', 5.4),
    ("2900", "2911", 'North Unincorporated Area', 4.65),
    ("2900", "2912", 'South Unincorporated Area', 5.4),
    # LaSalle Parish (3000)
    ("3000", "3000", 'LaSalle Parish', 3.0),
    ("3000", "3001", 'Jena Sales', 4.0),
    ("3000", "3002", 'Olla Sales', 4.0),
    ("3000", "3003", 'Tullos', 4.5),
    # Lincoln Parish (3100)
    ("3100", "3100", 'Lincoln Parish', 3.75),
    ("3100", "3101", 'City of Ruston', 6.0),
    ("3100", "3102", 'City of Dubach', 4.75),
    ("3100", "3103", 'City of Grambling', 6.0),
    ("3100", "3104", 'Village of Choudrant', 4.75),
    ("3100", "3105", 'City of Grambling Economic Development', 6.5),
    ("3100", "3106", 'Village of Simsboro Policy Jury School Board Lincoln Fire', 5.0),
    ("3100", "3107", 'City of Ruston EDD #1', 7.75),
    ("3100", "3108", 'City of Ruston Cooktown EDD', 6.5),
    ("3100", "3109", 'Ruston Power & Water EDD', 7.75),
    ("3100", "3110", 'Ruston RPO EDD', 7.75),
    # Livingston Parish (3200)
    ("3200", "3200", 'Livingston Parish', 4.0),
    ("3200", "3201", 'Within the City of Denham Springs', 5.5),
    ("3200", "3202", 'Within the Town of Livingston', 5.0),
    ("3200", "3203", 'Within the City of Walker', 5.5),
    ("3200", "3204", 'Within the Village of Albany', 5.5),
    ("3200", "3205", 'Within the Town of Springfield', 5.5),
    ("3200", "3206", 'Ward 2 (Within Drainage District No. 1)', 4.5),
    ("3200", "3207", 'Ward 1 Tax Dist. No 5', 4.5),
    ("3200", "3208", 'Ward 1 Tax Dist. #6 Drainage Dist. #2', 4.5),
    ("3200", "3209", 'School Tax District No. 22', 5.5),
    ("3200", "3210", 'City of Denham Springs Annexed Areas', 6.0),
    ("3200", "3211", 'School Tax District No. 33', 5.0),
    ("3200", "3212", 'City of Walker Annexed Areas', 6.0),
    ("3200", "3213", 'Juban Crossing Econ. Dev. District.', 6.5),
    ("3200", "3215", 'School Tax District No. 24', 4.5),
    ("3200", "3216", 'Town of Killian', 5.0),
    # Madison Parish (3300)
    ("3300", "3300", 'Madison Parish', 3.5),
    ("3300", "3301", 'Tallulah', 6.0),
    ("3300", "3302", 'Richmond', 5.5),
    ("3300", "3303", 'Village of Delta', 4.5),
    # Morehouse Parish (3400)
    ("3400", "3400", 'Morehouse Parish', 4.0),
    ("3400", "3402", 'Mer Rouge', 6.0),
    ("3400", "3403", 'Bonita', 6.0),
    ("3400", "3404", 'Collinston', 5.5),
    ("3400", "3406", 'Bastrop including Tax Dist #1', 6.0),
    ("3400", "3407", 'Oak Ridge', 3.5),
    # Natchitoches Parish (3500)
    ("3500", "3500", 'Natchitoches Parish', 4.0),
    ("3500", "3503", 'City of Natchitoches', 5.5),
    ("3500", "3504", 'Camptie', 5.5),
    ("3500", "3505", 'Robeline', 5.0),
    ("3500", "3506", 'Clarence', 5.0),
    ("3500", "3507", 'Natchez', 5.0),
    ("3500", "3508", 'Natchitoches EDD A', 6.5),
    ("3500", "3509", 'Natchitoches EDD C', 6.5),
    ("3500", "3510", 'Natchitoches EDD D', 6.5),
    ("3500", "3511", 'Goldanna', 5.0),
    ("3500", "3512", 'Natchitoches EDD - E', 6.5),
    ("3500", "3513", 'Dist 1/Natchitoches', 6.5),
    ("3500", "3514", 'Dist 1/Natchitoches/EDD C', 7.5),
    ("3500", "3515", 'Natchitoches EDD F', 7.5),
    ("3500", "3516", 'District 1/EDD I', 5.0),
    ("3500", "3517", 'District 1/EDD II', 5.0),
    ("3500", "3518", 'District 1/EDD III', 5.0),
    ("3500", "3519", 'District 1/EDD IV', 5.0),
    # Orleans Parish (3600)
    ("3600", "3600", 'Orleans Parish', 5.0),
    ("3600", "3601", 'Special Sales/Use Tax French Quarter EDD', 0.245),
    ("3600", "3601", 'Sales Tax Within French Quarter EDD', 5.0),
    # Ouachita Parish (3700)
    ("3700", "3700", 'Ouachita Parish', 5.99),
    ("3700", "3701", 'City of Monroe', 5.99),
    ("3700", "3702", 'City of West Monroe', 5.99),
    ("3700", "3703", 'Town of Sterlington', 6.5),
    ("3700", "3704", 'Town of Richwood', 5.5),
    ("3700", "3705", 'West Ouachita Parish', 5.99),
    ("3700", "3706", 'West Monroe EDD', 6.99),
    ("3700", "3707", 'Town of Sterlington EDD', 7.5),
    ("3700", "3708", 'Walnut EDD', 7.99),
    ("3700", "3709", 'West Monroe Riverfront EDD', 6.99),
    # Plaquemines Parish (3800)
    ("3800", "3800", 'Plaquemines Parish', 5.25),
    # Pointe Coupee Parish (3900)
    ("3900", "3900", 'Pointe Coupee Parish', 4.25),
    ("3900", "3902", 'City of New Roads', 5.25),
    ("3900", "3903", 'Village of Morganza', 5.25),
    ("3900", "3904", 'Town of Livonia', 5.25),
    ("3900", "3905", 'Village of Fordoche', 5.25),
    # Rapides Parish (4000)
    ("4000", "4000", 'Rapides Parish', 3.5),
    ("4000", "4001", 'Alexandria', 5.5),
    ("4000", "4002", 'Pineville', 5.5),
    ("4000", "4003", 'Glenmora', 5.0),
    ("4000", "4004", 'Lecompte', 5.5),
    ("4000", "4005", 'Ball', 5.5),
    ("4000", "4006", 'Boyce', 6.0),
    ("4000", "4007", 'Woodworth', 5.5),
    ("4000", "4009", 'Cheneyville', 4.75),
    ("4000", "4010", 'FD#17', 4.5),
    ("4000", "4011", 'FD#18', 4.0),
    ("4000", "4012", 'Creola', 5.5),
    ("4000", "4013", 'RD 2B', 4.5),
    # Red River Parish (4100)
    ("4100", "4100", 'Red River Parish', 4.5),
    ("4100", "4101", 'Town of Coushatta', 5.5),
    ("4100", "4102", 'Village of Hall Summit', 5.5),
    # Richland Parish (4200)
    ("4200", "4200", 'Richland Parish', 4.25),
    ("4200", "4201", 'Town of Rayville', 5.75),
    ("4200", "4202", 'Town of Mangham', 5.25),
    ("4200", "4203", 'Town of Delhi', 6.25),
    # Sabine Parish (4300)
    ("4300", "4300", 'Sabine Parish', 4.625),
    ("4300", "4301", 'Many', 5.625),
    ("4300", "4302", 'Pleasant Hill', 5.625),
    ("4300", "4303", 'Florien', 5.625),
    ("4300", "4304", 'Zwolle', 6.625),
    ("4300", "4305", 'Converse', 5.625),
    ("4300", "4306", 'Outside Many School Dist 34', 4.625),
    # St. Bernard Parish (4400)
    ("4400", "4400", 'St. Bernard Parish', 5.0),
    # St. Charles Parish (4500)
    ("4500", "4500", 'St. Charles Parish', 5.0),
    # St. Helena Parish (4600)
    ("4600", "4600", 'St. Helena Parish', 5.0),
    ("4600", "4601", 'Greensburg', 6.0),
    ("4600", "4602", 'Montpelier', 6.0),
    # St. James Parish (4700)
    ("4700", "4700", 'St. James Parish', 3.5),
    ("4700", "4701", 'Town of Gramercy Incorporated Area Only', 4.0),
    ("4700", "4702", 'Town of Lutcher', 4.5),
    # St. John Parish (4800)
    ("4800", "4800", 'St. John Parish', 5.25),
    # St. Landry Parish (4900)
    ("4900", "0108", 'Within City of Eunice - Acadia Parish', 2.45),
    ("4900", "4900", 'St. Landry Parish', 5.55),
    ("4900", "4901", 'City of Opelousas & Parish', 5.75),
    ("4900", "4902", 'Town of Arnaudville & Parish', 5.55),
    ("4900", "4903", 'City of Eunice & Parish', 6.0),
    ("4900", "4904", 'Town of Sunset & Parish', 5.55),
    ("4900", "4905", 'Town of Port Barre & Parish', 5.75),
    ("4900", "4906", 'Village of Cankton & Parish', 4.55),
    ("4900", "4907", 'Town of Grand Coteau & Parish', 5.55),
    ("4900", "4908", 'Town of Krotz Springs & Parish', 4.55),
    ("4900", "4909", 'Town of Washington & Parish', 4.75),
    ("4900", "4910", 'Town of Melville & Parish', 5.75),
    ("4900", "4911", 'Town of Leonville', 3.55),
    ("4900", "4912", 'Village of Palmetto', 3.55),
    ("4900", "4913", 'Central St. Landry EDD Unincorporated', 6.55),
    ("4900", "4914", 'Grand Coteau Econ. Dev. Dist.', 7.55),
    ("4900", "4915", 'Central St. Landry EDD Opel City', 6.75),
    ("4900", "4916", 'Opelousas DDD EDD', 6.75),
    ("4900", "4917", 'Sunset EDD', 7.55),
    ("4900", "5001", 'Within Town of Arnaudville - St. Martin Parish', 2.0),
    # St. Martin Parish (5000)
    ("5000", "5001", 'Arnaudville', 1.5),
    ("5000", "5002", 'Breaux Bridge', 4.5),
    ("5000", "5003", 'Henderson', 3.5),
    ("5000", "5004", 'St. Martinville', 5.0),
    ("5000", "5005", 'Parks', 3.5),
    ("5000", "5006", 'District 2 (Outside Broussard City Limits)', 3.5),
    ("5000", "5007", 'District 1', 3.5),
    ("5000", "5008", 'District 2 inside Broussard City Limits', 3.5),
    ("5000", "5009", 'Breaux Bridge Northern Annex', 5.5),
    ("5000", "5010", 'Breaux Bridge Econ Devel Dist#1', 5.5),
    ("5000", "5011", 'St. Martinville South Annex', 6.0),
    ("5000", "5012", 'Henderson N I-10 Annex', 4.5),
    ("5000", "5013", 'St. Martinville North Annex', 6.0),
    # St. Mary Parish (5100)
    ("5100", "5101", 'City of Morgan City', 5.25),
    ("5100", "5102", 'Wards 5 & 8', 4.45),
    ("5100", "5103", 'Wards 1,2,3,4,7 & 10', 4.45),
    ("5100", "5104", 'Unincorporated Areas of Ward 6 and 9', 4.45),
    ("5100", "5105", 'Franklin', 5.45),
    ("5100", "5106", 'Baldwin', 5.45),
    ("5100", "5109", 'Unincorporated Areas of Ward 6 & Ward 9', 4.45),
    # St. Tammany Parish (5200)
    ("5200", "5200", 'St. Tammany Parish', 4.25),
    ("5200", "5201", 'Covington', 4.25),
    ("5200", "5202", 'Abita Springs', 4.25),
    ("5200", "5203", 'Folsom', 4.75),
    ("5200", "5204", 'Madisonville', 4.25),
    ("5200", "5205", 'Mandeville', 4.75),
    ("5200", "5206", 'Pearl River', 4.5),
    ("5200", "5207", 'Slidell', 4.63),
    ("5200", "5208", 'Sun', 4.75),
    ("5200", "5209", 'Fremaux Town Center EDD', 5.13),
    ("5200", "5210", 'Hwy 21 EDD', 5.0),
    ("5200", "5211", 'Rooms to Go EDD', 5.25),
    ("5200", "5212", 'Camellia Square EDD', 5.63),
    # Tangipahoa Parish (5300)
    ("5300", "5300", 'Tangipahoa Parish', 3.5),
    ("5300", "5301", 'City of Amite', 6.0),
    ("5300", "5302", 'City of Hammond', 5.5),
    ("5300", "5303", 'City of Independence', 6.0),
    ("5300", "5304", 'City of Ponchatoula', 5.5),
    ("5300", "5305", 'Town of Roseland', 6.0),
    ("5300", "5306", 'Town of Kentwood', 5.5),
    ("5300", "5307", 'Village of Tangipahoa', 5.5),
    ("5300", "5308", 'Village of Tickfaw', 5.5),
    ("5300", "5309", 'Tangip Parish Fire District #1', 4.0),
    # Tensas Parish (5400)
    ("5400", "5400", 'Tensas Parish', 5.75),
    ("5400", "5401", 'Newellton', 6.5),
    ("5400", "5402", 'St Joseph', 6.75),
    ("5400", "5403", 'Waterproof', 6.5),
    # Terrebonne Parish (5500)
    ("5500", "5500", 'Terrebonne Parish', 5.5),
    # Union Parish (5600)
    ("5600", "5600", 'Union Parish', 5.0),
    ("5600", "5601", 'Town of Farmerville', 7.0),
    ("5600", "5602", 'Town of Bernice', 7.0),
    ("5600", "5603", 'Town of Marion', 6.0),
    ("5600", "5604", 'Village of Junction City', 6.0),
    # Vermilion Parish (5700)
    ("5700", "5700", 'Vermilion Parish', 3.75),
    ("5700", "5701", 'Abbeville & Parish Hospital Dist. #2', 6.0),
    ("5700", "5702", 'Delcambre & Parish Hospital Dist. #2', 6.25),
    ("5700", "5703", 'Erath & Parish Hospital Dist. #2', 5.75),
    ("5700", "5704", 'Kaplan & Parish Hospital Dist. #1', 5.75),
    ("5700", "5705", 'Maurice & Parish Hospital Dist. #2', 5.75),
    ("5700", "5706", 'Gueydan', 4.75),
    ("5700", "5707", 'Parish Hospital Dist. #1 outside City of Kaplan', 4.75),
    ("5700", "5708", 'Parish Hospital Dist. #2 Outside Abbeville', 4.25),
    # Vernon Parish (5800)
    ("5800", "5800", 'Vernon Parish', 4.0),
    ("5800", "5803", 'City of Leesville', 5.5),
    ("5800", "5804", 'Town of Rosepine', 5.5),
    ("5800", "5805", 'Town of New Llano', 5.5),
    ("5800", "5806", 'Town of Hornbeck', 5.0),
    ("5800", "5807", 'City of DeRidder in Beauregard Parish', 4.0),
    # Washington Parish (5906)
    ("5906", "5901", 'Within the TOWN OF FRANKLINTON', 6.5),
    ("5906", "5902", 'Within the CITY OF BOGALUSA', 5.493),
    ("5906", "5903", 'Within the VILLAGE OF ANGIE', 5.83),
    ("5906", "5904", 'Within the 4th Ward but outside BOGALUSA', 3.83),
    ("5906", "5905", 'Within the VILLAGE OF VARNADO', 5.83),
    ("5906", "5906", 'Washington Parish', 5.83),
    # Webster Parish (6000)
    ("6000", "6000", 'Webster Parish', 3.0),
    ("6000", "6001", 'Minden', 5.5),
    ("6000", "6002", 'Cotton Valley', 4.0),
    ("6000", "6003", 'Springhill', 5.5),
    ("6000", "6004", 'Cullen', 5.5),
    ("6000", "6005", 'Sarepta', 4.0),
    ("6000", "6006", 'Sibley', 5.5),
    ("6000", "6007", 'Dixie Inn', 5.0),
    ("6000", "6008", 'Dixie Inn', 5.5),
    ("6000", "6009", 'Balance of Parish inside School Dist. #6', 3.5),
    ("6000", "6010", 'Doyline', 4.0),
    ("6000", "6011", 'Minden EDD#1', 7.5),
    ("6000", "6012", 'Minden EDD#2', 7.5),
    ("6000", "6013", 'Minden EDD#3', 7.5),
    ("6000", "6014", 'Minden EDD#4', 7.5),
    # West Baton Rouge Parish (6100)
    ("6100", "6100", 'West Baton Rouge Parish', 5.25),
    ("6100", "6105", 'Riverview EDD', 5.75),
    # West Carroll Parish (6200)
    ("6200", "6200", 'West Carroll Parish', 5.5),
    ("6200", "6201", 'West Carroll Inside Oakgrove', 6.5),
    ("6200", "6202", 'West Carroll Inside Village of Epps', 6.0),
    ("6200", "6203", 'Village of Kilbourne', 6.0),
    ("6200", "6204", 'Village of Forest', 6.0),
    # West Feliciana Parish (6300)
    ("6300", "6300", 'West Feliciana Parish', 4.5),
    ("6300", "6301", 'St. Francisville Inside Town Limits', 5.5),
    # Winn Parish (6400)
    ("6400", "6400", 'Winn Parish', 4.0),
    ("6400", "6401", 'Winn Parish Within the City of Winnfield', 5.5),
    ("6400", "6402", 'Village of Dodson', 5.0),
]

_PREFIX = re.compile(
    r"^(?:within the|within|city of|town of|village of|west ascension within|east ascension within|"
    r"winn parish within the city of|west carroll inside|st\. francisville)\s+",
    re.I,
)
_SUFFIX = re.compile(
    r"\s+(?:sales|& parish.*|corporate limits only|inside town limits|incorporated area only|"
    r"including tax dist.*|city limits in .* parish|in .* parish|- .* parish|only|outside edds|"
    r"ebrp school district|baker school district|central school district|zachary school district|"
    r"school board policy jury|policy jury school board.*)$",
    re.I,
)


def _key(name: str) -> str:
    n = name.strip()
    if n.lower().startswith("st. francisville"):
        return norm("St. Francisville")
    for _ in range(2):
        n = _PREFIX.sub("", n)
        n = _SUFFIX.sub("", n)
    return norm(n)


def tables():
    """{parish table code: {'default': rate, 'cities': {norm(name): rate}}}, local rates summed by domicile."""
    by_code = defaultdict(float)
    names = {}
    for table, code, name, rate in ROWS:
        by_code[code] += rate
        if code[:2] == table[:2] and code not in names:
            names[code] = name
    out = {}
    for table in sorted({t for t, _, _, _ in ROWS}):
        own = [c for c in by_code if c[:2] == table[:2]]
        default = UNINCORPORATED.get(table, table)
        if default not in by_code:
            raise ValueError(f"LA: no parish domicile {default} in table {table}")
        cities = {}
        for c in own:
            if c == default or c.endswith("00"):
                continue
            k = _key(names.get(c, ""))
            # Keep the first (lowest-coded) domicile for a town: later codes are annexations and EDDs.
            cities.setdefault(k, round(by_code[c], 4))
        sub = {}
        for code, places in SUBAREAS.get(table, {}).items():
            if code not in by_code:
                raise ValueError(f"LA: no domicile {code} in table {table}")
            sub.update({p: round(by_code[code], 4) for p in places})
        out[table] = {"name": names[default], "default": round(by_code[default], 4), "cities": cities, "subareas": sub}
    return out


def sales(ctx):
    t = tables()
    # Parish codes 01..64 follow alphabetical order, as parish FIPS codes do (22001 Acadia ..
    # 22127 Winn). Check each table's own parish row against the Census name.
    names = ctx.county_names(STATE)
    table_of = {}
    for table in t:
        f = f"22{2 * int(table[:2]) - 1:03d}"
        census = norm(names[f]).replace("thebaptist", "")
        own = next((n for tb, c, n, _ in ROWS if tb == table and c == table), None)
        if own and norm(own) != census:
            raise ValueError(f"LA: table {table} ({own}) is not {names[f]}")
        table_of[f] = table
    if set(table_of) != set(names):
        raise ValueError("LA: parish tables don't cover every parish")

    out = {}
    unmatched = set()
    for z in ctx.zctas(STATE):
        tb = t[table_of[ctx.county(z).geoid]]
        local = tb["default"]
        p = ctx.place(z)
        if p:
            k = norm(p.short)
            if k in tb["cities"]:
                local = tb["cities"][k]
            else:
                unmatched.add((ctx.county(z).name, p.name))
        else:
            largest = next(iter(ctx.places(z)), None)
            if largest and largest.name in tb["subareas"]:
                local = tb["subareas"][largest.name]
        out[z] = (STATE_RATE + local, local)
    _unmatched[:] = sorted(unmatched)
    return out


_unmatched: list = []
