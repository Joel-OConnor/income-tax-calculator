"""Delaware: no sales tax (simple.py). Wilmington taxes residents' earned income at 1.25%."""

STATE = "DE"

SOURCES = {
    "de-wilmington-eit": {
        "name": "City of Wilmington, earned income tax and net profits tax",
        "url": "https://www.wilmingtonde.gov/residents/earned-income-tax-and-net-profits-tax",
    },
}

NOTES = ["Wilmington residents pay 1.25% of earned income to the city."]

WILMINGTON = "1077580"


def income(ctx):
    jurisdictions = {
        "DE-wilmington": {
            "name": "Wilmington earned income tax",
            "state": STATE,
            "level": "city",
            "base": "wages",
            "rate": 0.0125,
            "source": "de-wilmington-eit",
            "situs": "both",
        }
    }
    assign = {}
    for z in ctx.zctas(STATE):
        place = ctx.place(z)
        if place and place.geoid == WILMINGTON:
            assign[z] = ["DE-wilmington"]
    return jurisdictions, assign
