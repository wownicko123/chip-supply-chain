#!/usr/bin/env python3
"""Fetches the two data files the live globe reads. Public sources only.

Outputs, in --out:
  imports.json  chip imports (customs group 8542) as each importing country reports them, the total
                from all origins: every year from 2012, and every month of the latest 36 for the
                countries that report by the month (UN Comtrade)
  demand.json   what drives demand, market by market: quarterly spending on property and equipment
                by the companies building AI data centres (their SEC filings), and cars registered
                or sold each month, by country (OECD; FRED for the United States; Statistics
                Canada)

Each source is fetched on its own. If one fails, last week's figures are kept and a line starting
FAILED is printed, so one outage does not empty the page.

Run one file at a time with --only imports|demand.
"""
import argparse
import csv
import io
import json
import os
import time
import urllib.error
import zipfile
from datetime import date
from pathlib import Path

import fetch  # the weekly pipeline next to this file, for its helpers

TODAY = fetch.TODAY
ASK = fetch.CURL  # a plain client name: nothing about who is asking goes to Comtrade, the OECD or FRED

# Three-letter code: (name shown, latitude, longitude). The points are the page's own for the countries it already draws.
WHERE = {
    "CHN": ("China", 35.0, 104.0), "HKG": ("Hong Kong", 22.3, 114.2), "TWN": ("Taiwan", 23.7, 121.0), "KOR": ("South Korea", 36.3, 127.8),
    "JPN": ("Japan", 36.5, 138.0), "SGP": ("Singapore", 1.35, 103.8), "MYS": ("Malaysia", 4.0, 102.2), "VNM": ("Vietnam", 16.0, 106.0),
    "THA": ("Thailand", 15.0, 101.0), "PHL": ("Philippines", 13.0, 122.0), "IND": ("India", 22.0, 79.0), "IDN": ("Indonesia", -7.0, 110.4),
    "USA": ("United States", 39.0, -98.0), "MEX": ("Mexico", 23.6, -102.0), "CAN": ("Canada", 54.0, -101.0), "BRA": ("Brazil", -12.0, -52.0),
    "DEU": ("Germany", 51.0, 10.3), "NLD": ("Netherlands", 52.2, 5.4), "FRA": ("France", 46.6, 2.5), "ITA": ("Italy", 42.8, 12.5),
    "GBR": ("United Kingdom", 53.0, -1.5), "IRL": ("Ireland", 53.2, -8.0), "ESP": ("Spain", 40.2, -3.6), "POL": ("Poland", 52.0, 19.4),
    "CZE": ("Czechia", 49.8, 15.5), "HUN": ("Hungary", 47.2, 19.4), "AUT": ("Austria", 47.6, 14.3), "CHE": ("Switzerland", 46.8, 8.2),
    "SWE": ("Sweden", 60.5, 15.5), "ROU": ("Romania", 45.9, 25.0), "SVK": ("Slovakia", 48.7, 19.5), "PRT": ("Portugal", 39.6, -8.0),
    "TUR": ("Turkey", 39.0, 35.2), "ISR": ("Israel", 31.4, 35.0), "ARE": ("United Arab Emirates", 24.0, 54.3), "SAU": ("Saudi Arabia", 24.0, 45.0),
    "AUS": ("Australia", -25.5, 134.0), "ZAF": ("South Africa", -29.0, 24.7), "CRI": ("Costa Rica", 10.0, -84.0), "MAR": ("Morocco", 32.0, -6.3),
    # countries that appear only in the car figures
    "BEL": ("Belgium", 50.6, 4.6), "DNK": ("Denmark", 56.0, 9.5), "NOR": ("Norway", 61.0, 9.0), "FIN": ("Finland", 62.0, 26.0),
    "GRC": ("Greece", 39.0, 22.5), "SVN": ("Slovenia", 46.1, 14.8), "LUX": ("Luxembourg", 49.8, 6.1), "LTU": ("Lithuania", 55.3, 24.0),
    "LVA": ("Latvia", 56.9, 24.9), "EST": ("Estonia", 58.7, 25.5), "ISL": ("Iceland", 64.9, -18.6), "CHL": ("Chile", -35.0, -71.2),
    "NZL": ("New Zealand", -41.0, 174.0), "COL": ("Colombia", 4.0, -73.5),
}


# ---------------------------------------------------------------- chip imports: UN Comtrade

# The UN's number for each importing country. The weekly pipeline's own list, and the importers it does not ask about.
REPORTER = {iso: n for n, iso in fetch.PLACES.items()} | {
    "IDN": 360, "CAN": 124, "BRA": 76, "ESP": 724, "POL": 616, "CZE": 203, "HUN": 348, "CHE": 757, "SWE": 752, "ROU": 642,
    "SVK": 703, "PRT": 620, "TUR": 792, "ARE": 784, "SAU": 682, "AUS": 36, "ZAF": 710, "MAR": 504}
ORDER = [c for c in WHERE if c in REPORTER]
COMTRADE = "https://comtradeapi.un.org/public/v1/preview/C/{freq}/HS?reporterCode={codes}&partnerCode=0&period={period}&cmdCode=8542&flowCode=M"
FIRST_YEAR = 2012
MONTHS = 36   # months kept, ending with the newest month any country has reported
GAP = 13      # seconds between requests: the free service is rationed
CAP = 500     # rows it returns at most for one request


def month_add(m, k):
    i = fetch._mi(m) + k
    return f"{i // 12}-{i % 12 + 1:02d}"


def totals(rows, period):
    """One answer from Comtrade -> {country: US dollars of chips imported from the whole world}.

    Only the plain total is kept: rows that split it by second partner, means of transport or customs
    procedure are left out, and so is anything that is not what was asked for."""
    code = {n: c for c, n in REPORTER.items()}
    out = {}
    for r in rows:
        if r.get("partner2Code", 0) not in (0, None) or r.get("motCode", 0) not in (0, None) or r.get("customsCode", "C00") != "C00":
            continue
        if r.get("partnerCode", 0) not in (0, None) or r.get("flowCode", "M") != "M" or str(r.get("cmdCode", "8542")) != "8542" or str(r.get("period", period)) != period:
            continue
        c, v = code.get(r.get("reporterCode")), r.get("primaryValue")
        if c and isinstance(v, (int, float)) and v > 0:
            out[c] = max(out.get(c, 0), v)
    return out


def _latest(held):
    """{period: countries} -> {country: its newest period}."""
    out = {}
    for p, cs in held.items():
        for c in cs:
            if c not in out or p > out[c]:
                out[c] = p
    return out


def _unique(seq):
    out = []
    for x in seq:
        if x not in out:
            out.append(x)
    return out


def years_plan(held, this, turn=0, first=FIRST_YEAR, chase=3):
    """Years to ask for, the most useful first. held is {year: countries that have a figure}.

    Asked on every run: the two latest years that can hold figures (a year's figures start to arrive the
    spring after it ends, and the late ones a year or more after that) and any year with nothing at all.
    A country further behind than that is chased one year at a time. One older year a run is asked
    again in turn, so that revisions reach the file in the end."""
    recent = [this - 1, this - 2]
    empty = [y for y in range(this - 1, first - 1, -1) if not held.get(y)]
    behind = sorted({y + 1 for y in _latest(held).values() if y + 1 < this - 2}, reverse=True)[:chase]
    older = list(range(first, this - 2))
    again = [older[turn % len(older)]] if older else []
    return [y for y in _unique(recent + empty + behind + again) if y >= first]


def months_plan(held, last, turn=0, span=MONTHS, fresh=6, chase=3):
    """Months to ask for, the most useful first. held is {month: countries that have a figure}; last is the
    latest whole month.

    Asked on every run: the newest six months, where figures are still arriving, and any month in the
    window with nothing at all. A country further behind is chased one month at a time; when several
    are behind at different months they take turns, so one that never reports does not hold up the
    rest. One older month a run is asked again in turn. On a first run the newest month anyone has
    reported is not yet known, so the window starts a little early."""
    newest = max((m for m, cs in held.items() if cs), default=None)
    start = month_add(newest, 1 - span) if newest else month_add(last, -(span + 2))
    window = fetch.months_between(start, last)[::-1]
    recent, older = window[:fresh], window[fresh:]
    empty = [m for m in window if not held.get(m)]
    behind = sorted({month_add(m, 1) for m in _latest(held).values() if start <= month_add(m, 1) < recent[-1]}, reverse=True)
    behind = [behind[(turn + i) % len(behind)] for i in range(min(chase, len(behind)))]
    again = [older[turn % len(older)]] if older else []
    return _unique(recent + empty + behind + again)


def keep_months(months, span=MONTHS):
    """{(country, month): value} cut to the span of months ending with the newest month reported."""
    if not months:
        return {}
    start = month_add(max(m for _, m in months), 1 - span)
    return {k: v for k, v in months.items() if k[1] >= start}


def fetch_imports(out, budget=20 * 60):
    """What each country says it imported, from the whole world. What the file already holds is kept and
    only the periods in the two plans above are asked for, slowly. Asking stops when the time allowed
    runs out; the next run carries on from there."""
    was = fetch.old(out)
    years = {(o["c"], o["y"]): o["v"] for o in was if o.get("k") == "year" and o.get("c") in REPORTER}
    months = {(o["c"], o["m"]): o["v"] for o in was if o.get("k") == "month" and o.get("c") in REPORTER}
    today = date.today()
    last, turn = month_add(today.isoformat()[:7], -1), today.toordinal() // 7
    began, clock = time.monotonic(), {"at": None, "n": 0}

    def held(d):
        by = {}
        for (c, p) in d:
            by.setdefault(p, set()).add(c)
        return by

    def ask(freq, period, codes):
        if clock["at"] is not None:
            time.sleep(max(0.0, GAP - (time.monotonic() - clock["at"])))
        clock["n"] += 1
        try:
            url = COMTRADE.format(freq=freq, codes=",".join(str(REPORTER[c]) for c in codes), period=period.replace("-", ""))
            raw = json.loads(fetch.get(url, ASK, tries=1, timeout=90)).get("data") or []
        finally:
            clock["at"] = time.monotonic()
        if len(raw) >= CAP and len(codes) > 1:  # the answer was cut off, so ask for half the countries at a time
            a, na = ask(freq, period, codes[:len(codes) // 2])
            b, nb = ask(freq, period, codes[len(codes) // 2:])
            return {**a, **b}, na + nb
        return totals(raw, period.replace("-", "")), len(raw)

    def plan():
        return [("A", str(y)) for y in years_plan(held(years), today.year, turn)] + [("M", m) for m in months_plan(held(months), last, turn)]

    def one(freq, period):
        """Asks for one period and keeps what comes back. True if it answered."""
        try:
            got, raw = ask(freq, period, ORDER)
        except Exception as e:  # noqa: BLE001
            errors[period] = f"{type(e).__name__} {e}"
            if isinstance(e, urllib.error.HTTPError) and e.code == 429:
                time.sleep(60)
            return False
        errors.pop(period, None)
        for c, v in got.items():
            if freq == "A":
                years[(c, int(period))] = round(v / 1e9, 4)
            else:
                months[(c, period)] = round(v / 1e9, 4)
        print(f"imports: {period}: {len(got)} countries ({raw} rows)")
        return True

    asked, errors, left, row = [], {}, 0, 0  # row counts requests that failed one after another
    for again in range(4):  # a country that has caught up by several periods at once is followed, one period a round
        todo = [t for t in plan() if t not in asked]
        if not todo:
            break
        print(f"imports: {len(todo)} periods to ask for:", " ".join(p for _, p in todo))
        for t in todo:
            asked.append(t)
            if time.monotonic() - began > budget or row >= 6:
                left += 1
            else:
                row = 0 if one(*t) else row + 1
    for t in [t for t in asked if t[1] in errors]:  # whatever failed is asked for once more at the end
        if time.monotonic() - began <= budget and row < 6:
            row = 0 if one(*t) else row + 1
    failed = [f"{p}: {msg}, kept what was held" for p, msg in errors.items()]
    if left:
        failed.append(("six requests in a row failed, so asking stopped" if row >= 6 else "ran out of time") + f" with {left} periods not asked for; the next run asks for them")
    for f in failed:
        print("FAILED imports:", f)
    months = keep_months(months)
    took = time.monotonic() - began
    print(f"imports: asked {clock['n']} times in {took:.0f} seconds")
    if not years and not months:
        print("FAILED imports: nothing came back and nothing was held, no file written")
        return
    used = [c for c in ORDER if any(k[0] == c for k in years) or any(k[0] == c for k in months)]
    for name, d in (("years", held(years)), ("months", held(months))):
        print(f"imports, countries by {name[:-1]}:", " ".join(f"{p}:{len(d[p])}" for p in sorted(d)))
    monthly = _latest(held(months))
    print("imports, newest month by country:", " ".join(f"{c}:{monthly[c]}" for c in ORDER if c in monthly))
    print("imports, no monthly figures:", " ".join(c for c in ORDER if c not in monthly) or "none")
    print("imports, no figures at all:", " ".join(c for c in ORDER if c not in used) or "none")
    rows = [dict(k="year", c=c, y=y, v=years[(c, y)]) for c in used for y in sorted(y for (cc, y) in years if cc == c)]
    rows += [dict(k="month", c=c, m=m, v=months[(c, m)]) for c in used for m in sorted(m for (cc, m) in months if cc == c)]
    fetch.write(out, [dict(k="info", asof=TODAY, unit="$bn", good="8542", places={c: dict(name=WHERE[c][0], lat=WHERE[c][1], lon=WHERE[c][2]) for c in used}, failed=failed,
                           note="chips (customs group 8542) imported from all origins, as reported by the importing country; year rows are calendar years from "
                                f"{FIRST_YEAR} and month rows the {MONTHS} months ending with the newest month any country has reported; a country missing from a year or a "
                                "month had not reported it when the file was made; goods passing through a trading hub are counted again where they land next")] + rows)


# ---------------------------------------------------------------- data-centre builders: SEC filings

# The companies whose data-centre building sets the demand for AI chips. CoreWeave has filed since it listed in 2025.
BUILDERS = {"MSFT": "Microsoft", "GOOGL": "Alphabet", "AMZN": "Amazon", "META": "Meta", "ORCL": "Oracle", "CRWV": "CoreWeave"}
# Alphabet took Google's place as the listed company in 2015; the filings before that sit under Google's own SEC number.
EARLIER = {"GOOGL": [1288776]}
# Purchases of property and equipment, under the names companies file it by. Where two names give the same period the first wins.
CAPEX = ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"]


def cash_quarters(gaaps, tags):
    """{quarter index: value} for a line of the cash-flow statement.

    Cash flows are reported from the start of the financial year: three, six and nine months, then the
    whole year. A quarter is the figure to its end less the figure, from the same start, to the end of
    the quarter before. A few companies also give the single quarter, which is then used as it stands,
    and some give the twelve months to each quarter's end, which no rule here picks up as a year
    because nothing shorter starts on the same day. Each period is taken as it was FIRST filed, for the
    reason given in the weekly pipeline: later filings restate some periods and not others, and mixing
    the two gives nonsense. gaaps lists a company's filed facts, and those of the company it took over
    from if there is one."""
    first = {}
    for gaap in gaaps:
        for rank, tag in enumerate(tags):
            for f in gaap.get(tag, {}).get("units", {}).get("USD", []):
                if "start" not in f or not str(f.get("form", "")).startswith(("10-Q", "10-K")):
                    continue
                key, new = (f["start"], f["end"]), (rank, f.get("filed", "9999"))
                if key not in first or new < first[key][0]:
                    first[key] = (new, f["val"])
    days = lambda a, b: (fetch._d(b) - fetch._d(a)).days  # noqa: E731
    got = {e: v for (s, e), (_, v) in first.items() if 80 <= days(s, e) <= 100}
    for (s, e), (_, v) in sorted(first.items()):
        if e in got or not 170 <= days(s, e) <= 380:
            continue
        before = [(abs(days(s2, s)), v2) for (s2, e2), (_, v2) in first.items() if abs(days(s2, s)) <= 7 and 80 <= days(e2, e) <= 100 and days(s2, e2) >= 80]
        if before:
            got[e] = v - min(before)[1]
    out = {}
    for e in sorted(got):
        if got[e] > 0:  # a quarter that comes out negative means the two figures do not belong together
            out.setdefault(fetch._label(e), got[e])
    return fetch.descale(out)


def qname(q):
    return f"{fetch.Q0 + q // 4}Q{q % 4 + 1}"


def fetch_capex(was):
    """One row for each builder, and what went wrong. A company that cannot be read keeps last week's row."""
    contact = os.environ.get("SEC_CONTACT", "").strip()
    if not contact:
        return list(was.values()), ["company filings: no SEC_CONTACT set (a name and email address the SEC can reach)" + (", kept last week's figures" if was else "")]
    sec = {"User-Agent": contact}  # the SEC asks automated readers to name themselves; this is sent to the SEC alone and never printed
    try:
        listed = {v["ticker"].upper(): int(v["cik_str"]) for v in json.loads(fetch.get("https://www.sec.gov/files/company_tickers.json", sec)).values()}
    except Exception as e:  # noqa: BLE001
        return list(was.values()), [f"the SEC's list of companies: {type(e).__name__}" + (", kept last week's figures" if was else "")]
    rows, failed = [], []
    for tk, name in BUILDERS.items():
        try:
            if tk not in listed:
                raise LookupError("no SEC number")
            gaaps = []
            for n in [listed[tk]] + EARLIER.get(tk, []):
                gaaps.append(json.loads(fetch.get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{n:010d}.json", sec))["facts"].get("us-gaap", {}))
                time.sleep(0.3)  # the SEC allows ten requests a second; this stays well under
            q = {i: v for i, v in cash_quarters(gaaps, CAPEX).items() if i >= 0}
            if len(q) < 4:
                raise ValueError(f"only {len(q)} quarters")
            rows.append(dict(k="capex", tk=tk, name=name, unit="$m", v=[None if i not in q else round(q[i] / 1e6) for i in range(max(q) + 1)]))
            for i in [i for i in range(min(q), max(q)) if i not in q]:  # TEMPORARY: what was filed for a quarter missing from the middle
                for gaap in gaaps:
                    for tag, body in gaap.items():
                        if tag.startswith("Payments") and ("Productive" in tag or "Property" in tag):
                            for f in body.get("units", {}).get("USD", []):
                                if "start" in f and fetch._label(f["end"]) == i and f["end"][8:] >= "25":
                                    print("LOOK", tk, qname(i), tag, f["start"], f["end"], f["val"], f.get("filed"), f.get("form"))
            print(f"capex {tk}: {len(q)} quarters, {qname(min(q))} to {qname(max(q))}; latest", " ".join(f"{qname(i)}:{round(q[i] / 1e6)}" for i in sorted(q)[-6:]))
        except Exception as e:  # noqa: BLE001
            failed.append(f"{name} ({tk}): {type(e).__name__}" + (f" {e}" if isinstance(e, (LookupError, ValueError)) else "") + (", kept last week's figures" if tk in was else ""))
            if tk in was:
                rows.append(was[tk])
    n = max((len(r["v"]) for r in rows), default=0)
    for r in rows:
        r["v"] = r["v"] + [None] * (n - len(r["v"]))
    return rows, failed


# ---------------------------------------------------------------- cars: OECD, FRED, Statistics Canada

C0 = "2009-01"  # first month kept
# Passenger cars registered in the month, not seasonally adjusted, for every country the OECD holds.
OECD_CARS = "https://sdmx.oecd.org/public/rest/data/OECD.SDD.STES,DSD_STES@DF_INDSERV,/.M.TOCAPA.VEH..N...?startPeriod=" + C0 + "&format=csvfile"
# The OECD's figures for these four are not the market for new cars. In the United States, Canada and Australia most new cars
# are sport utility vehicles and pick-ups, counted as light trucks and left out; New Zealand's count is far above its sales of
# new cars. The United States and Canada are read from their own statisticians instead, light trucks included.
NOT_OECD = {"USA", "CAN", "AUS", "NZL"}
FRED_CARS = {"USA": ("LTOTALNSA", 1000, "cars and light trucks sold in the month")}
STATCAN = "https://www150.statcan.gc.ca/n1/tbl/csv/20100001-eng.zip"  # table 20-10-0001-01, new motor vehicle sales


def series(obs, first=C0):
    """{month: value} -> (first month, values by month with gaps as None)."""
    keys = sorted(m for m in obs if m >= first)
    if not keys:
        raise ValueError("no observations")
    tidy = lambda x: int(x) if float(x).is_integer() else round(x, 2)  # noqa: E731
    return keys[0], [tidy(obs[m]) if m in obs else None for m in fetch.months_between(keys[0], keys[-1])]


def oecd_cars(text):
    """The OECD's answer -> {country: {month: cars registered}}."""
    out = {}
    for r in csv.DictReader(io.StringIO(text)):
        if r.get("MEASURE") != "TOCAPA" or r.get("UNIT_MEASURE") != "VEH" or r.get("ADJUSTMENT") != "N" or r.get("FREQ") != "M" or r.get("TRANSFORMATION", "_Z") != "_Z":
            continue
        try:
            v = float(r["OBS_VALUE"]) * 10 ** int(r.get("UNIT_MULT") or 0)
        except (KeyError, ValueError):
            continue
        if r["REF_AREA"] in WHERE and len(r["TIME_PERIOD"]) == 7 and v > 0:
            out.setdefault(r["REF_AREA"], {})[r["TIME_PERIOD"]] = v
    return out


def statcan_cars(blob):
    """Statistics Canada's table of new motor vehicle sales, zipped -> {month: vehicles sold in Canada}."""
    want = {"Total, new motor vehicles", "Total, country of manufacture", "Units", "Unadjusted"}
    out = {}
    with zipfile.ZipFile(io.BytesIO(blob)) as z:
        name = next(n for n in z.namelist() if n.lower().endswith(".csv") and "metadata" not in n.lower())
        with z.open(name) as f:
            for r in csv.DictReader(io.TextIOWrapper(f, "utf-8-sig")):
                if r.get("GEO") == "Canada" and want <= {v for k, v in r.items() if k != "UOM"} and r.get("VALUE") not in (None, ""):
                    out[r["REF_DATE"][:7]] = float(r["VALUE"]) * {"thousands": 1000}.get(r.get("SCALAR_FACTOR"), 1)
    return out


def fetch_cars(was):
    """One row for each country with car figures that are still being published, and what went wrong.
    A source that cannot be read keeps last week's rows."""
    rows, failed = [], []
    stale = month_add(TODAY[:7], -12)

    def row(c, obs, unit, src):
        start, v = series(obs)
        newest = month_add(start, len(v) - 1)
        if newest < stale:
            failed.append(f"{WHERE[c][0]}: the figures stop at {newest}, left out")
            return
        rows.append(dict(k="cars", c=c, name=WHERE[c][0], unit=unit, src=src, lat=WHERE[c][1], lon=WHERE[c][2], start=start, v=v))

    try:
        by = oecd_cars(fetch.get(OECD_CARS, ASK, timeout=120).decode("utf-8", "replace"))
        if len(by) < 10:
            raise ValueError(f"only {len(by)} countries")
        for c in WHERE:
            if c in by and c not in NOT_OECD and c not in FRED_CARS:
                row(c, by[c], "passenger cars registered in the month", "OECD")
    except Exception as e:  # noqa: BLE001
        kept = [r for r in was.values() if r.get("src") == "OECD"]
        rows += kept
        failed.append(f"OECD car registrations: {type(e).__name__} {e}" + (", kept last week's figures" if kept else ""))
    for c, (sid, times, unit) in FRED_CARS.items():
        try:
            row(c, {d[:7]: v * times for d, v in fetch.fred(sid)}, unit, "FRED " + sid)
        except Exception as e:  # noqa: BLE001
            failed.append(f"{WHERE[c][0]} ({sid}): {type(e).__name__} {e}" + (", kept last week's figures" if c in was else ""))
            if c in was:
                rows.append(was[c])
    try:
        row("CAN", statcan_cars(fetch.get(STATCAN, ASK, timeout=180)), "cars and trucks sold in the month", "Statistics Canada 20-10-0001-01")
    except Exception as e:  # noqa: BLE001
        failed.append(f"Canada (Statistics Canada): {type(e).__name__} {e}" + (", kept last week's figures" if "CAN" in was else ""))
        if "CAN" in was:
            rows.append(was["CAN"])
    rows.sort(key=lambda r: list(WHERE).index(r["c"]))
    for r in rows:
        print(f"cars {r['c']}: {r['start']} to {month_add(r['start'], len(r['v']) - 1)}, latest {r['v'][-1]} ({r['src']})")
    return rows, failed


def fetch_demand(out):
    was = fetch.old(out)
    capex, f1 = fetch_capex({o["tk"]: o for o in was if o.get("k") == "capex"})
    cars, f2 = fetch_cars({o["c"]: o for o in was if o.get("k") == "cars"})
    for f in f1 + f2:
        print("FAILED demand:", f)
    if not capex and not cars:
        print("FAILED demand: nothing came back and nothing was held, no file written")
        return
    fetch.write(out, [dict(k="info", asof=TODAY, first_quarter=f"{fetch.Q0}Q1", failed=f1 + f2,
                           note="capex rows: cash spent on property and equipment, $m, by calendar quarter from first_quarter, each company's quarter placed in the calendar "
                                "quarter it mostly falls in and taken as first filed; cars rows: cars registered or sold in each month from start, not seasonally adjusted, where "
                                "unit says what is counted and src who publishes it; national counts differ in what they take in (Japan's leaves out mini cars), so compare a "
                                "country with itself over time; no public source of this kind was found for China, India or Mexico")] + capex + cars)


# ---------------------------------------------------------------- run

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="docs/data")
    ap.add_argument("--only", default="")
    ap.add_argument("--budget", type=float, default=20, help="minutes allowed for asking Comtrade")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    jobs = {"demand": fetch_demand, "imports": lambda p: fetch_imports(p, a.budget * 60)}
    for name, fn in jobs.items():
        if a.only and name not in a.only.split(","):
            continue
        try:
            fn(out / f"{name}.json")
        except Exception as e:  # noqa: BLE001
            print(f"FAILED {name}: {type(e).__name__} {e}")


if __name__ == "__main__":
    main()
