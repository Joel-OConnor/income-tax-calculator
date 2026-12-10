"""
States whose sales tax is one rate everywhere, or set only by county or a handful of cities,
and that have no local income tax on wage earners handled here. Each entry follows the
research notes in dataset/col/README.md. Rates are percents.

Format: state -> {
  general, grocery: statewide percents,
  county: {county FIPS: (general, grocery)} overrides by the ZCTA's main county,
  place: {place GEOID: (general add-on, grocery add-on)} added when that city covers most of the ZCTA,
  sources: {key: {name, url}}, notes: [...]
}
"""

SIMPLE = {
    "CT": {
        "general": 6.35, "grocery": 0,
        "sources": {"ct-drs-sales": {"name": "Connecticut DRS, sales and use tax information", "url": "https://portal.ct.gov/drs/sales-tax/tax-information"}},
        "notes": ["No local sales taxes. Groceries are exempt; restaurant meals pay 7.35%."],
    },
    "DC": {
        "general": 6.0, "grocery": 0,
        "sources": {"dc-otr-2026": {"name": "DC Office of Tax and Revenue, notice of October 1, 2026 tax changes", "url": "https://otr.cfo.dc.gov/release/notice-oct-1-2026-tax-changes"}},
        "notes": ["The increase to 7% was postponed to 2027-10-01. Groceries are exempt."],
    },
    "HI": {
        # The 4% GET plus the 0.5% county surcharge, at the most a business may pass on (4.712%).
        "general": 4.712, "grocery": 4.712,
        "county": {"15005": (4.166, 4.166)},
        "sources": {
            "hi-get": {"name": "Hawaii Department of Taxation, general excise tax FAQ", "url": "https://tax.hawaii.gov/get/FAQ/"},
            "hi-surcharge": {"name": "Hawaii Department of Taxation, county surcharge on GET", "url": "https://tax.hawaii.gov/geninfo/countysurcharge/"},
        },
        "notes": [
            "Hawaii's general excise tax is on the seller. The rate shown is the most a seller may pass on: 4.712% with the 0.5% county surcharge every county levies (4.166% in Kalawao).",
            "The tax also falls on groceries and most services, and is built into prices beyond what is passed on visibly, so this understates its weight.",
        ],
    },
    "ID": {
        "general": 6.0, "grocery": 6.0,
        "sources": {"id-stc": {"name": "Idaho State Tax Commission, sales and use tax", "url": "https://tax.idaho.gov/taxes/sales-use/"}},
        "notes": [
            "Groceries are taxed at 6%. Idaho returns part of it through the income tax grocery credit, which isn't modeled.",
            "A few resort cities add local option taxes, mostly on lodging and drinks. They are left out.",
        ],
    },
    "ME": {
        "general": 5.5, "grocery": 0,
        "sources": {"me-rates": {"name": "Maine Revenue Services, sales and use tax rates", "url": "https://www1.maine.gov/revenue/taxes/sales-use-service-provider-tax/rates-due-dates"}},
        "notes": ["No local sales taxes. Groceries are exempt; prepared food pays 8%."],
    },
    "MA": {
        "general": 6.25, "grocery": 0,
        "sources": {"ma-dor-sales": {"name": "Massachusetts DOR, guide to sales and use tax", "url": "https://www.mass.gov/guides/sales-and-use-tax"}},
        "notes": ["No local sales taxes on goods. Groceries and clothing up to $175 are exempt. Many towns add 0.75% on meals."],
    },
    "MS": {
        "general": 7.0, "grocery": 5.0,
        "place": {
            "2836000": (1.0, 0.0),   # Jackson special infrastructure tax, not on groceries
            "2874840": (0.25, 0.25),  # Tupelo water procurement tax, on groceries again from 2026-05-01
        },
        "sources": {"ms-dor-rates": {"name": "Mississippi DOR, sales tax rates", "url": "https://www.dor.ms.gov/business/sales-use-tax/sales-tax-rates"}},
        "notes": ["Groceries are taxed at 5% from 2025-07-01. Jackson adds 1% (not on groceries) and Tupelo 0.25%."],
    },
    "MT": {
        "general": 0, "grocery": 0,
        "sources": {"mt-resort": {"name": "Montana DOR, local resort tax", "url": "https://revenuefiles.mt.gov/taxes/miscellaneous/local-resort-tax"}},
        "notes": ["No general sales tax. Resort towns tax lodging, meals and luxuries, which aren't modeled."],
    },
    "NV": {
        "general": 6.85, "grocery": 0,
        "county": {
            "32510": (7.6, 0), "32001": (7.6, 0), "32003": (8.375, 0), "32005": (7.1, 0), "32007": (7.1, 0),
            "32009": (6.85, 0), "32011": (6.85, 0), "32013": (6.85, 0), "32015": (7.1, 0), "32017": (7.1, 0),
            "32019": (7.1, 0), "32021": (6.85, 0), "32023": (7.6, 0), "32027": (7.1, 0), "32029": (7.6, 0),
            "32031": (8.265, 0), "32033": (7.725, 0),
        },
        "sources": {"nv-dor-sales": {"name": "Nevada Department of Taxation, sales and use tax rates by county", "url": "https://tax.nv.gov/tax-types/sales-tax-use-tax/"}},
        "notes": ["Rates are set by county. Food for home consumption is exempt from state and local tax."],
    },
    "NH": {
        "general": 0, "grocery": 0,
        "sources": {"nh-dra-meals": {"name": "New Hampshire DRA, meals and rentals tax", "url": "https://www.revenue.nh.gov/taxes/meals-rentals-tax"}},
        "notes": ["No general sales tax. Restaurant meals pay 8.5%, which isn't modeled."],
    },
    "NJ": {
        "general": 6.625, "grocery": 0,
        "sources": {"nj-salestax": {"name": "New Jersey Division of Taxation, sales and use tax", "url": "https://www.nj.gov/treasury/taxation/salestax.shtml"}},
        "notes": ["One statewide rate. Groceries and clothing are exempt. Salem County's half rate covers only in-person purchases from Salem sellers, so it isn't applied."],
    },
    "RI": {
        "general": 7.0, "grocery": 0,
        "sources": {"ri-statute": {"name": "R.I. Gen. Laws 44-18-18, sales tax rate", "url": "http://webserver.rilegislature.gov/Statutes/TITLE44/44-18/44-18-18.htm"}},
        "notes": ["No local sales taxes. Groceries are exempt."],
    },
    "KY": {
        "general": 6.0, "grocery": 0,
        "sources": {"ky-dor-sales": {"name": "Kentucky DOR, sales and use tax", "url": "https://revenue.ky.gov/Business/Sales-Use-Tax/Pages/default.aspx"}},
        "notes": ["No local sales taxes. Groceries are exempt."],
    },
    "IN": {
        "general": 7.0, "grocery": 0,
        "sources": {"in-dor-sales": {"name": "Indiana DOR, sales tax", "url": "https://www.in.gov/dor/i-am-a/business-corp/sales-tax/"}},
        "notes": ["No local sales taxes. Groceries are exempt."],
    },
    "MD": {
        "general": 6.0, "grocery": 0,
        "sources": {"md-alert-2026": {"name": "Comptroller of Maryland, sales and use tax updates for 2026-2027", "url": "https://www.marylandcomptroller.gov/content/dam/mdcomp/tax/legal-publications/alerts/tax-alert-sales-and-use-tax-updates-2026-2027.pdf"}},
        "notes": ["No local sales taxes. Groceries are exempt."],
    },
    "MI": {
        "general": 6.0, "grocery": 0,
        "sources": {"mi-treasury-sales": {"name": "Michigan Treasury, sales and use tax", "url": "https://www.michigan.gov/taxes/business-taxes/sales-use-tax"}},
        "notes": ["No local sales taxes. Groceries are exempt."],
    },
    "OR": {
        "general": 0, "grocery": 0,
        "sources": {"or-dor-sales": {"name": "Oregon DOR, Oregon has no sales tax", "url": "https://www.oregon.gov/dor/programs/businesses/Pages/sales-tax.aspx"}},
        "notes": ["No sales tax."],
    },
    "DE": {
        "general": 0, "grocery": 0,
        "sources": {"de-grt": {"name": "Delaware Division of Revenue, gross receipts tax FAQ", "url": "https://revenue.delaware.gov/frequently-asked-questions/gross-receipts-tax-faqs/"}},
        "notes": ["No sales tax. Delaware's gross receipts tax is on sellers and is left in prices."],
    },
    "PA": {
        "general": 6.0, "grocery": 0,
        "county": {"42003": (7.0, 0), "42101": (8.0, 0)},
        "sources": {"pa-dor-sales": {"name": "Pennsylvania DOR, sales, use and hotel occupancy tax", "url": "https://www.pa.gov/agencies/revenue/resources/tax-types-and-information/sales-use-and-hotel-occupancy-tax"}},
        "notes": ["6%, plus 1% in Allegheny County and 2% in Philadelphia. Groceries and most clothing are exempt."],
    },
}
