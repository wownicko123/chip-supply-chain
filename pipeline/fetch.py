#!/usr/bin/env python3
"""Fetches every data file the chip supply chain page reads. Public sources only.

Each source is fetched on its own. If one fails, last week's file is kept and the
failure is printed, so one outage does not empty the page.

Outputs, in --out:
  companies.json  quarterly sales, cost of sales and inventory for US-listed companies at
                  each tier of the chain, from their SEC filings
  taiwan.json     monthly sales of Taiwan-listed companies along the chain, as disclosed
                  to the Taiwan Stock Exchange (read through FinMind, checked against the
                  exchange's own latest-month file), and their quarterly sales, cost of
                  sales, inventory and spending on plants from their published accounts
  macro.json      monthly series: production, capacity use, orders, inventories, prices,
                  freight by rail, road, air and sea (FRED); chip sales by region (WSTS);
                  the New York Fed's supply chain pressure index
  flows.json      yearly trade in chips and chip-making equipment between countries
                  (UN Comtrade)
  fabs.json       chip plants and where they are (Wikipedia's list, placed with GeoNames)

Run one source at a time with --only companies|taiwan|macro|flows|fabs.
"""
import argparse
import csv
import io
import json
import os
import re
import time
import unicodedata
import urllib.error
import urllib.request
import zipfile
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

CURL = {"User-Agent": "curl/8.5.0", "Accept": "*/*"}  # FRED stalls requests that look like a browser
BROWSER = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36", "Accept": "*/*"}
ME = {"User-Agent": "chip-supply-chain (github.com/wownicko123/chip-supply-chain)"}
TODAY = date.today().isoformat()


def get(url, headers, tries=3, timeout=60):
    for i in range(tries):
        try:
            return urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout).read()
        except urllib.error.HTTPError as e:
            if e.code in (400, 403, 404):  # the request itself is wrong, so asking again will not help
                raise
            err = e
        except Exception as e:  # noqa: BLE001
            err = e
        time.sleep(3 + 4 * i)
    raise err


def write(path, rows):
    path.write_text("[\n" + ",\n".join(json.dumps(o, ensure_ascii=False, separators=(",", ":")) for o in rows) + "\n]\n")
    print(f"wrote {path} ({len(rows)} rows)")


def old(path):
    return json.loads(path.read_text()) if path.exists() else []


# ---------------------------------------------------------------- SEC: quarterly company figures

# ticker: (name shown, tier, group used for the two-speed comparison)
# Not here because the SEC holds no quarterly figures for them in this form: STMicroelectronics, GlobalFoundries, ASML, Samsung, SK hynix
# and other companies that report under foreign rules.
TIERS = ["Equipment and materials", "Chipmakers", "Packaging and test", "Distributors", "Contract manufacturers", "Device and server makers", "Hard drive makers"]
# What each memory and storage maker mostly sells, for the question "which kind of memory is short?"
KIND = {"MU": "DRAM and NAND flash", "SNDK": "NAND flash", "WDC": "Hard drives", "STX": "Hard drives"}
COMPANIES = {
    "AMAT": ("Applied Materials", 0, ""), "LRCX": ("Lam Research", 0, ""), "KLAC": ("KLA", 0, ""), "TER": ("Teradyne", 0, ""),
    "ENTG": ("Entegris", 0, ""), "MKSI": ("MKS Instruments", 0, ""), "ONTO": ("Onto Innovation", 0, ""),
    "NVDA": ("Nvidia", 1, "ai"), "AMD": ("AMD", 1, "ai"), "AVGO": ("Broadcom", 1, "ai"), "MRVL": ("Marvell", 1, "ai"),
    "MU": ("Micron", 1, "memory"), "SNDK": ("Sandisk", 1, "memory"),
    "WDC": ("Western Digital", 6, "memory"), "STX": ("Seagate", 6, "memory"),
    "TXN": ("Texas Instruments", 1, "broad"), "ADI": ("Analog Devices", 1, "broad"), "MCHP": ("Microchip", 1, "broad"), "ON": ("onsemi", 1, "broad"),
    "NXPI": ("NXP", 1, "broad"), "QCOM": ("Qualcomm", 1, "broad"), "INTC": ("Intel", 1, "broad"),
    "SWKS": ("Skyworks", 1, "broad"), "MPWR": ("Monolithic Power", 1, "broad"),
    "AMKR": ("Amkor", 2, ""),
    "ARW": ("Arrow Electronics", 3, "broad"), "AVT": ("Avnet", 3, "broad"),
    "FLEX": ("Flex", 4, ""), "JBL": ("Jabil", 4, ""), "SANM": ("Sanmina", 4, ""), "CLS": ("Celestica", 4, ""),
    "AAPL": ("Apple", 5, ""), "DELL": ("Dell", 5, ""), "HPQ": ("HP", 5, ""), "HPE": ("Hewlett Packard Enterprise", 5, ""),
    "CSCO": ("Cisco", 5, ""), "SMCI": ("Super Micro", 5, "ai"), "ANET": ("Arista", 5, "ai"),
}
# A company that split in two is a different company afterwards, so its earlier quarters are left out:
# HP became HP Inc and Hewlett Packard Enterprise (2015), Avnet sold its computing arm (2017),
# Dell spun off VMware (2021), Western Digital spun off Sandisk (2025).
SINCE = {"HPQ": "2015Q4", "HPE": "2015Q4", "AVT": "2017Q1", "DELL": "2021Q4", "WDC": "2025Q1"}
SALES = ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet", "RevenueFromContractWithCustomerIncludingAssessedTax", "SalesRevenueGoodsNet"]
COSTS = ["CostOfRevenue", "CostOfGoodsAndServicesSold", "CostOfGoodsSold", "CostOfGoodsAndServiceExcludingDepreciationDepletionAndAmortization"]
STOCK = ["InventoryNet"]
Q0 = 2009  # first calendar year kept


def _d(s):
    return date.fromisoformat(s)


def _label(end):
    """Calendar quarter a three-month period mostly falls in, as a count of quarters since Q0."""
    mid = _d(end) - timedelta(days=45)
    return (mid.year - Q0) * 4 + (mid.month - 1) // 3


def flow_quarters(gaap, tags):
    """{quarter index: value} for something counted over time (sales, costs).

    Companies report three single quarters and a full year, so the fourth quarter is the
    year less the first nine months. Each period is taken as it was FIRST filed. After a company
    sells or spins off a business it re-files earlier periods without that business, but only some
    of them, and mixing the two versions gives nonsense (a year without the business, less nine
    months with it). Figures as first filed are consistent with each other at every date.
    Companies change the name they file a figure under, so every name in `tags` is read; where two
    names give the same period the earlier name in the list wins.
    """
    single, part, year = {}, {}, {}
    for rank, tag in enumerate(tags):
        for f in gaap.get(tag, {}).get("units", {}).get("USD", []):
            if "start" not in f or not str(f.get("form", "")).startswith(("10-Q", "10-K")):
                continue
            n = (_d(f["end"]) - _d(f["start"])).days
            box, key = (single, f["end"]) if 80 <= n <= 100 else (part, (f["start"], f["end"])) if 255 <= n <= 290 else (year, f["end"]) if 350 <= n <= 380 else (None, None)
            if box is None:
                continue
            new = (rank, f.get("filed", "9999"))
            if key not in box or new < box[key][0]:
                box[key] = (new, f["val"], f["start"])
    got = {end: v for end, (_, v, _) in single.items()}
    for end, (_, total, start) in year.items():
        if end in got:
            continue
        nine = [v for (s, e), (_, v, _) in part.items() if abs((_d(s) - _d(start)).days) <= 7 and e < end]
        three = [v for e, v in got.items() if start < e < end and (_d(end) - _d(e)).days > 60]
        if nine:
            got[end] = total - max(nine)
        elif len(three) == 3:
            got[end] = total - sum(three)
    out = {}
    for end, v in got.items():
        if v > 0:  # a fourth quarter that comes out negative means the year and the quarters do not belong together
            out.setdefault(_label(end), v)
    return out


def descale(d):
    """A few filings state a figure in the wrong units, a thousand times too large or too small.
    A quarter more than 300 times the company's usual size is brought back by a thousand if
    that makes it fit, and dropped if it does not."""
    vals = sorted(abs(v) for v in d.values() if v)
    if len(vals) < 8:
        return d
    med, out = vals[len(vals) // 2], {}
    for q, v in d.items():
        r = abs(v) / med if med else 1
        if r > 300:
            v = v / 1000 if r / 1000 < 20 else None
        elif 0 < r < 1 / 300:
            v = v * 1000 if r * 1000 > 1 / 20 else None
        if v is not None:
            out[q] = v
    return out


def stock_quarters(gaap, tags):
    """{quarter index: value} for something held on a date (inventory)."""
    out = {}
    for tag in tags:
        seen = {}
        for f in gaap.get(tag, {}).get("units", {}).get("USD", []):
            if not str(f.get("form", "")).startswith(("10-Q", "10-K")):
                continue
            if f["end"] not in seen or f.get("filed", "9999") < seen[f["end"]][0]:  # as first filed, like sales and costs
                seen[f["end"]] = (f.get("filed", "9999"), f["val"])
        for end, (_, v) in seen.items():
            out.setdefault(_label(end), v)
    return out


def fetch_companies(out):
    contact = os.environ.get("SEC_CONTACT", "").strip()
    if not contact:
        print("Skipping company filings: no SEC_CONTACT set (a name and email address the SEC can reach).")
        return
    sec = {"User-Agent": contact}  # the SEC asks automated readers to name themselves
    listed = {v["ticker"].upper(): (int(v["cik_str"]), v["title"]) for v in json.loads(get("https://www.sec.gov/files/company_tickers.json", sec)).values()}
    was = {o["tk"]: o for o in old(out) if o.get("k") == "co"}

    def one(item):
        tk, (name, tier, group) = item
        if tk not in listed:
            return None, f"{name} ({tk}): no SEC number"
        try:
            facts = json.loads(get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{listed[tk][0]:010d}.json", sec))["facts"]
        except Exception as e:  # noqa: BLE001
            return was.get(tk), f"{name} ({tk}): {type(e).__name__}" + (", kept last week's figures" if tk in was else "")
        gaap = facts.get("us-gaap", {})
        rev, cogs, inv = descale(flow_quarters(gaap, SALES)), descale(flow_quarters(gaap, COSTS)), descale(stock_quarters(gaap, STOCK))
        for q, gp in flow_quarters(gaap, ["GrossProfit"]).items():  # some companies file sales and gross profit but not the cost between them
            if q not in cogs and q in rev:
                cogs[q] = rev[q] - gp
        if tk in SINCE:
            first = (int(SINCE[tk][:4]) - Q0) * 4 + int(SINCE[tk][5]) - 1
            rev, cogs, inv = ({q: v for q, v in d.items() if q >= first} for d in (rev, cogs, inv))
        qs = [q for q in rev if q >= 0]
        if len(qs) < 5:
            return None, f"{name} ({tk}): too few quarterly figures ({len(qs)})"
        n = max(qs) + 1
        col = lambda d: [None if d.get(q) is None else round(d[q] / 1e6) for q in range(n)]  # noqa: E731
        time.sleep(0.3)
        return dict(k="co", tk=tk, name=name, sec=listed[tk][1], tier=tier, group=group, kind=KIND.get(tk, ""), rev=col(rev), cogs=col(cogs), inv=col(inv)), None

    rows, missed = [], []
    with ThreadPoolExecutor(3) as ex:  # the SEC allows ten requests a second; this stays well under
        for row, miss in ex.map(one, COMPANIES.items()):
            if row:
                rows.append(row)
            if miss:
                missed.append(miss)
    for m in missed:
        print("no filings:", m)
    if len(rows) >= 10:
        write(out, [dict(k="info", asof=TODAY, first_quarter=f"{Q0}Q1", unit="$m", tiers=TIERS, missed=missed,
                         note="rev, cogs and inv are by calendar quarter from first_quarter; a company's quarter is placed in the calendar quarter it mostly falls in")] + rows)
    else:
        print("FAILED companies: too few companies came back, keeping last week's file")


# ---------------------------------------------------------------- Taiwan: monthly sales along the chain

# stock number: (name, link in the chain, group)
LINKS = ["Wafers and materials", "Foundries", "Chip designers", "Memory", "Packaging and test", "Distributors", "Device assemblers", "AI server makers"]
TAIWAN = {
    "6488": ("GlobalWafers", 0, ""), "3037": ("Unimicron", 0, ""), "8046": ("Nan Ya PCB", 0, ""),
    "2330": ("TSMC", 1, "ai"), "2303": ("UMC", 1, "broad"), "5347": ("Vanguard", 1, "broad"), "6770": ("Powerchip", 1, "broad"),
    "2454": ("MediaTek", 2, "broad"), "3034": ("Novatek", 2, "broad"), "2379": ("Realtek", 2, "broad"), "3661": ("Alchip", 2, "ai"), "3443": ("Global Unichip", 2, "ai"),
    "2408": ("Nanya (DRAM)", 3, "dram"), "2344": ("Winbond (DRAM and NOR flash)", 3, "dram"), "2337": ("Macronix (NOR and NAND flash)", 3, "flash"),
    "8299": ("Phison (NAND controllers)", 3, "flash"), "3260": ("ADATA (memory modules)", 3, "modules"),
    "3711": ("ASE", 4, ""), "2449": ("KYEC", 4, ""), "6239": ("Powertech", 4, ""),
    "3702": ("WPG", 5, ""), "3036": ("WT Micro", 5, ""), "2347": ("Synnex", 5, ""),
    "2317": ("Hon Hai (Foxconn)", 6, ""), "4938": ("Pegatron", 6, ""), "3231": ("Wistron", 6, ""), "2324": ("Compal", 6, ""), "2356": ("Inventec", 6, ""),
    "2382": ("Quanta", 7, "ai"), "6669": ("Wiwynn", 7, "ai"),
}
TW0 = "2002-01"


def _mi(s):
    return int(s[:4]) * 12 + int(s[5:7]) - 1


def finmind(dataset, sid, start):
    return json.loads(get(f"https://api.finmindtrade.com/api/v4/data?dataset={dataset}&data_id={sid}&start_date={start}", ME)).get("data", [])


TWQ0 = "2013-01-01"  # Taiwan companies' accounts are consolidated on today's rules from 2013; earlier ones are not comparable


def tw_quarters(sid, with_capex):
    """A Taiwan company's quarterly accounts, NT$bn, by calendar quarter from Q0: sales, cost of sales, stock held at the
    quarter's end and, for companies that run plants, what they spent on buildings and machines."""
    qi = lambda d: (int(d[:4]) - Q0) * 4 + (int(d[5:7]) - 1) // 3  # noqa: E731
    cols = {"rev": {}, "cogs": {}, "inv": {}, "capex": {}}
    for r in finmind("TaiwanStockFinancialStatements", sid, TWQ0):
        key = {"Revenue": "rev", "CostOfGoodsSold": "cogs"}.get(r["type"])
        if key:
            cols[key][qi(r["date"])] = r["value"]
    time.sleep(1.2)
    for r in finmind("TaiwanStockBalanceSheet", sid, TWQ0):
        if r["type"] == "Inventories":
            cols["inv"][qi(r["date"])] = r["value"]
    if with_capex:
        time.sleep(1.2)
        ytd = {r["date"]: -r["value"] for r in finmind("TaiwanStockCashFlowsStatement", sid, TWQ0) if r["type"] == "PropertyAndPlantAndEquipment"}
        before = {"06": "03-31", "09": "06-30", "12": "09-30"}  # the cash flow statement runs from the start of the year, so take the quarter before away
        for d, v in ytd.items():
            if d[5:7] == "03":
                cols["capex"][qi(d)] = v
            elif d[:5] + before.get(d[5:7], "") in ytd:
                cols["capex"][qi(d)] = v - ytd[d[:5] + before[d[5:7]]]
    if len(cols["rev"]) < 8:
        raise ValueError(f"only {len(cols['rev'])} quarters")
    n = max(q for c in cols.values() for q in c) + 1
    return {k: [None if q not in c else round(c[q] / 1e9, 3) for q in range(n)] for k, c in cols.items() if c}


def fetch_taiwan(out):
    was = {o["id"]: o for o in old(out) if o.get("k") == "co"}
    official = {}  # stock number -> (month, NT$) from the exchanges' own latest-month files
    for url in ("https://openapi.twse.com.tw/v1/opendata/t187ap05_L", "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O"):
        try:
            for r in json.loads(get(url, CURL)):
                ym = str(r.get("資料年月", ""))
                if len(ym) >= 5:
                    official[str(r.get("公司代號"))] = (f"{int(ym[:-2]) + 1911}-{ym[-2:]}", int(r["營業收入-當月營收"]) * 1000)
        except Exception as e:  # noqa: BLE001
            print("FAILED taiwan official file:", url, type(e).__name__, e)
    rows, failed, checked, off = [], [], 0, []
    for sid, (name, link, group) in TAIWAN.items():
        try:
            d = json.loads(get(f"https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockMonthRevenue&data_id={sid}&start_date=2002-01-01", ME))
            series = {f"{r['revenue_year']}-{int(r['revenue_month']):02d}": r["revenue"] for r in d.get("data", [])}
            if len(series) < 24:
                raise ValueError(f"only {len(series)} months")
            if sid in official:
                m, v = official[sid]
                if m in series:
                    checked += 1
                    if abs(series[m] - v) > 0.005 * max(v, 1):
                        off.append(f"{name} {m}: {series[m]} against the exchange's {v}")
                        series[m] = v
                else:
                    series[m] = v  # the exchange has a month the mirror does not yet
            last = max(series)
            n = _mi(last) - _mi(TW0) + 1
            v = [None] * n
            for m, x in series.items():
                if m >= TW0:
                    v[_mi(m) - _mi(TW0)] = round(x / 1e9, 3)
            row = dict(k="co", id=sid, name=name, link=link, group=group, v=v)
            time.sleep(1.2)
            try:
                row["q"] = tw_quarters(sid, with_capex=link in (1, 3))
            except Exception as e:  # noqa: BLE001
                failed.append(f"{name} ({sid}) quarterly accounts: {type(e).__name__} {e}")
                if "q" in was.get(sid, {}):
                    row["q"] = was[sid]["q"]
            rows.append(row)
        except Exception as e:  # noqa: BLE001
            failed.append(f"{name} ({sid}): {type(e).__name__} {e}")
            if sid in was:
                rows.append(was[sid])
        time.sleep(1.2)
    for f in failed:
        print("FAILED taiwan:", f)
    for f in off:
        print("MISMATCH taiwan:", f)
    print(f"taiwan: {checked} companies' latest month checked against the exchange's own file, {len(off)} differed")
    if len(rows) >= 10:
        write(out, [dict(k="info", asof=TODAY, first_month=TW0, first_quarter=f"{Q0}Q1", unit="NT$bn", links=LINKS, failed=failed, checked=checked, differed=off,
                         note="v is monthly sales from first_month; q holds quarterly sales, cost of sales, stock held and spending on plants by calendar quarter from first_quarter")] + rows)
    else:
        print("FAILED taiwan: too few companies came back, keeping last week's file")


# ---------------------------------------------------------------- macro: FRED, WSTS, New York Fed

M0 = "1990-01"
# id, name shown, group, unit, how to compare over a year ("pct" = % change, "diff" = change in level)
SERIES = [
    ("IPG3344S", "Chip production, United States", "Activity", "index", "pct"),
    ("CAPUTLG3344S", "Chip plants in use, United States", "Activity", "% of capacity", "diff"),
    ("CAPG3344S", "Chip-making capacity, United States", "Activity", "index", "pct"),
    ("A34SNO", "New orders, computers and electronics", "Activity", "$m", "pct"),
    ("A34SVS", "Shipments, computers and electronics", "Activity", "$m", "pct"),
    ("A34STI", "Inventories, computers and electronics", "Activity", "$m", "pct"),
    ("RSEAS", "Sales at electronics and appliance shops", "Activity", "$m", "pct"),
    ("TOTALSA", "Vehicle sales", "Activity", "millions a year", "pct"),
    ("PCU334413334413", "Factory-gate price of chips", "Prices", "index", "pct"),
    ("WPU1178", "Factory-gate price of electronic components", "Prices", "index", "pct"),
    ("IR21320", "Import price of chips", "Prices", "index", "pct"),
    ("IQ21320", "Export price of chips", "Prices", "index", "pct"),
    ("CUSR0000SEEE01", "Shop price of computers", "Prices", "index", "pct"),
    ("CUSR0000SETA01", "Shop price of new vehicles", "Prices", "index", "pct"),
    ("CUSR0000SETA02", "Shop price of used cars", "Prices", "index", "pct"),
    ("CPIAUCSL", "Consumer prices, all items", "Prices", "index", "pct"),
    ("PPIACO", "Factory-gate prices, all commodities", "Prices", "index", "pct"),
    ("RAILFRTCARLOADSD11", "Rail freight, carloads", "Movement", "carloads a month", "pct"),
    ("RAILFRTINTERMODALD11", "Rail freight, containers and trailers", "Movement", "units a month", "pct"),
    ("TRUCKD11", "Truck tonnage", "Movement", "index", "pct"),
    ("AIRRTMFMD11", "Air freight carried", "Movement", "thousand ton-miles", "pct"),
    ("TSIFRGHT", "All freight moved", "Movement", "index", "pct"),
    ("FRGSHPUSM649NCIS", "Freight shipments (Cass)", "Movement", "index", "pct"),
    ("PCU483111483111", "Cost of sea freight", "Movement", "index", "pct"),
    ("PCU484121484121", "Cost of long-distance trucking", "Movement", "index", "pct"),
    ("PCU481112481112", "Cost of air freight", "Movement", "index", "pct"),
    ("DTCDFSA066MSFRBPHI", "Delivery times, Philadelphia Fed survey", "Movement", "balance", "diff"),
]


def months_between(a, b):
    y, m = int(a[:4]), int(a[5:7])
    out = []
    while f"{y}-{m:02d}" <= b:
        out.append(f"{y}-{m:02d}")
        m += 1
        if m == 13:
            y, m = y + 1, 1
    return out


def monthly(obs):
    """[(YYYY-MM..., value)] -> (first month, values by month, gaps as None)."""
    by = {}
    for d, v in obs:
        by.setdefault(d[:7], []).append(v)
    keys = sorted(k for k in by if k >= M0)
    if not keys:
        raise ValueError("no observations")
    return keys[0], [round(sum(by[k]) / len(by[k]), 4) if k in by else None for k in months_between(keys[0], keys[-1])]


def fred(series_id):
    rows = list(csv.reader(io.StringIO(get(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}", CURL).decode())))
    assert rows[0][1] == series_id, rows[0]
    return [(d, float(v)) for d, v in rows[1:] if v not in ("", ".")]


def wsts():
    """Monthly chip sales by region, from the World Semiconductor Trade Statistics historical report."""
    page = get("https://www.wsts.org/67/Historical-Billings-Report", BROWSER).decode("utf-8", "replace")
    link = re.findall(r'href="([^"]+Historical-Billings-Report[^"]*\.xlsx)"', page)[0]
    import openpyxl
    rows = list(openpyxl.load_workbook(io.BytesIO(get(link, BROWSER)), read_only=True, data_only=True)["Monthly Data"].iter_rows(values_only=True))
    obs, year = {}, None
    for r in rows:
        if isinstance(r[0], (int, float)) and 1980 < r[0] < 2100 and all(x is None for x in r[1:5]):
            year = int(r[0])
        elif year and isinstance(r[0], str) and r[0].strip() in ("Americas", "Europe", "Japan", "Asia Pacific", "Worldwide"):
            for m in range(1, 13):
                if isinstance(r[m], (int, float)) and r[m] > 0:
                    obs.setdefault(r[0].strip(), []).append((f"{year}-{m:02d}", r[m] / 1e6))  # $000 -> $bn
    out = []
    for region, o in obs.items():
        start, v = monthly(o)
        out.append(dict(k="series", id="WSTS:" + region, name=f"Chip sales, {region}", group="Chip sales by region", unit="$bn a month", how="pct", start=start, v=v))
    return out, link.rsplit("/", 1)[-1]


def gscpi():
    """The New York Fed's Global Supply Chain Pressure Index: standard deviations from average."""
    import xlrd
    book = xlrd.open_workbook(file_contents=get("https://www.newyorkfed.org/medialibrary/research/interactives/gscpi/downloads/gscpi_data.xls", BROWSER))
    obs = []
    for sheet in book.sheets():
        for i in range(sheet.nrows):
            a, b = (sheet.cell_value(i, 0), sheet.cell_value(i, 1)) if sheet.ncols > 1 else (None, None)
            if not isinstance(b, float):
                continue
            if isinstance(a, float) and 20000 < a < 80000:
                y, m = xlrd.xldate_as_tuple(a, book.datemode)[:2]
            elif isinstance(a, str) and re.match(r"\d{1,2}-[A-Za-z]{3}-\d{4}", a.strip()):
                d, mon, y = a.strip().split("-")
                y, m = int(y), "JanFebMarAprMayJunJulAugSepOctNovDec".index(mon.title()) // 3 + 1
            else:
                continue
            obs.append((f"{y}-{m:02d}", b))
        if len(obs) > 100:
            break
    start, v = monthly(obs)
    return dict(k="series", id="GSCPI", name="Supply chain pressure, worldwide", group="Movement", unit="standard deviations from average", how="diff", start=start, v=v)


def fetch_macro(out):
    was = {o["id"]: o for o in old(out) if o.get("k") == "series"}

    def one(spec):
        sid, name, group, unit, how = spec
        try:
            start, v = monthly(fred(sid))
            return dict(k="series", id=sid, name=name, group=group, unit=unit, how=how, start=start, v=v), None
        except Exception as e:  # noqa: BLE001
            return was.get(sid), f"{sid}: {type(e).__name__} {e}"

    rows, failed = [], []
    with ThreadPoolExecutor(6) as ex:
        for row, err in ex.map(one, SERIES):
            if row:
                rows.append(row)
            if err:
                failed.append(err)
    info = dict(k="info", asof=TODAY)
    try:
        regions, name = wsts()
        rows += regions
        info["wsts_file"] = name
    except Exception as e:  # noqa: BLE001
        failed.append(f"WSTS: {type(e).__name__} {e}")
        rows += [o for i, o in was.items() if i.startswith("WSTS:")]
    try:
        rows.append(gscpi())
    except Exception as e:  # noqa: BLE001
        failed.append(f"GSCPI: {type(e).__name__} {e}")
        if "GSCPI" in was:
            rows.append(was["GSCPI"])
    try:
        spans, a, prev = [], None, None
        for d, v in fred("USREC"):
            m = d[:7]
            if m < "1985-01":
                continue
            if v and a is None:
                a = m
            if not v and a is not None:
                spans.append([a, prev])
                a = None
            prev = m
        if a is not None:
            spans.append([a, prev])
        info["recessions"] = spans
    except Exception as e:  # noqa: BLE001
        failed.append(f"USREC: {type(e).__name__} {e}")
    info["failed"] = failed
    for f in failed:
        print("FAILED macro:", f)
    if len(rows) >= 10:
        write(out, [info] + rows)
    else:
        print("FAILED macro: too few series came back, keeping last week's file")


# ---------------------------------------------------------------- trade flows: UN Comtrade

# UN country numbers -> the three-letter codes the map uses. 490 is how the UN lists Taiwan.
PLACES = {490: "TWN", 156: "CHN", 410: "KOR", 392: "JPN", 458: "MYS", 702: "SGP", 842: "USA", 608: "PHL", 704: "VNM", 764: "THA", 276: "DEU",
          528: "NLD", 372: "IRL", 376: "ISR", 344: "HKG", 251: "FRA", 484: "MEX", 188: "CRI", 699: "IND", 826: "GBR", 380: "ITA", 40: "AUT"}
EXPORTERS = [490, 156, 410, 392, 458, 702, 842, 608, 704, 764, 276, 528, 372, 376, 344, 251, 484, 188]
PARTNERS = [0, 490, 156, 344, 702, 410, 392, 458, 842, 704, 276, 484, 608, 764, 699, 528, 372, 251, 826, 380]
# Customs groups, in the order goods move along the chain.
GOODS = {"280461": "Polysilicon", "3818": "Silicon wafers", "8486": "Chip-making equipment", "8542": "Chips"}
FIRST_FLOW_YEAR = 2012


def comtrade(cmd, year):
    url = ("https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=" + ",".join(map(str, EXPORTERS)) + "&partnerCode=" + ",".join(map(str, PARTNERS))
           + f"&period={year}&cmdCode={cmd}&flowCode=X")
    rows = json.loads(get(url, ME, tries=4, timeout=90)).get("data", [])
    out = []
    for r in rows:
        if r.get("partner2Code", 0) not in (0, None) or r.get("motCode", 0) not in (0, None) or r.get("customsCode", "C00") != "C00":
            continue
        o, d, v = PLACES.get(r["reporterCode"]), "WLD" if r["partnerCode"] == 0 else PLACES.get(r["partnerCode"]), r.get("primaryValue")
        if o and d and v and o != d:
            out.append(dict(k="flow", y=year, g=cmd, o=o, d=d, v=round(v / 1e9, 3)))
    return out, len(rows)


def comtrade_mirror(cmd, year, origin):
    """What the listed destinations say they imported from one country: {destination: $bn}."""
    url = ("https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=" + ",".join(str(c) for c in PARTNERS if c and c != origin) + f"&partnerCode={origin}"
           + f"&period={year}&cmdCode={cmd}&flowCode=M")
    out = {}
    for r in json.loads(get(url, ME, tries=4, timeout=90)).get("data", []):
        if r.get("partner2Code", 0) not in (0, None) or r.get("motCode", 0) not in (0, None) or r.get("customsCode", "C00") != "C00":
            continue
        d, v = PLACES.get(r["reporterCode"]), r.get("primaryValue")
        if d and v:
            out[d] = v / 1e9
    return out


def fetch_flows(out):
    """Exports reported by the main producing countries, by destination. Years already held are kept;
    the two latest years and anything missing are asked for again, slowly, because the free service is rationed.

    A country that has not yet reported a year is estimated: its last reported flows, moved by the growth in
    what its partners say they imported from it. Estimates are marked e=1 and replaced once the country reports."""
    have = {}
    for o in old(out):
        if o.get("k") == "flow":
            have.setdefault((o["g"], o["y"]), []).append(o)
    this = date.today().year
    failed, asked = [], [0]

    def pace():
        if asked[0]:
            time.sleep(13)
        asked[0] += 1

    for cmd in GOODS:
        for year in range(FIRST_FLOW_YEAR, this + 1):
            if (cmd, year) in have and year < this - 2 and not any(r.get("e") for r in have[(cmd, year)]):
                continue
            pace()
            try:
                rows, raw = comtrade(cmd, year)
                if rows:
                    have[(cmd, year)] = rows
                elif year < this - 1:
                    failed.append(f"{GOODS[cmd]} {year}: no rows ({raw} raw)")
            except Exception as e:  # noqa: BLE001
                failed.append(f"{GOODS[cmd]} {year}: {type(e).__name__} {e}")
                if isinstance(e, urllib.error.HTTPError) and e.code == 429:
                    time.sleep(60)

    mirror, estimated = {}, []

    def seen(cmd, year, origin):
        if (cmd, year, origin) not in mirror:
            pace()
            mirror[(cmd, year, origin)] = comtrade_mirror(cmd, year, origin)
        return mirror[(cmd, year, origin)]

    for cmd in GOODS:
        years = sorted(y for (c, y) in have if c == cmd)
        for year in years:
            have[(cmd, year)] = rows = [r for r in have[(cmd, year)] if not r.get("e")]  # old estimates are rebuilt below
            reported = {r["o"] for r in rows}
            if len(reported) < 8:
                continue
            for code in EXPORTERS:
                o = PLACES[code]
                base = max((y for y in years if y < year and any(r["o"] == o and not r.get("e") for r in have[(cmd, y)])), default=None)
                if o in reported or base is None or year - base > 3:
                    continue
                share = lambda c: sum(r["v"] for r in have[(cmd, base)] if r["d"] == "WLD" and not r.get("e") and (c is None or r["o"] == c))  # noqa: E731
                if share(o) < 0.01 * share(None):  # too small an exporter of this to be worth two rationed requests
                    continue
                try:
                    a, b = seen(cmd, base, code), seen(cmd, year, code)
                except Exception as e:  # noqa: BLE001
                    failed.append(f"{GOODS[cmd]} {year}, partners of {o}: {type(e).__name__} {e}")
                    continue
                both = [d for d in a if d in b and a[d] > 0]
                if len(both) < 5:
                    continue
                overall = sum(b[d] for d in both) / sum(a[d] for d in both)
                for r in have[(cmd, base)]:
                    if r["o"] == o and not r.get("e"):
                        d = r["d"]
                        k = overall if d == "WLD" or d not in both or a[d] < 0.05 else min(5.0, max(0.2, b[d] / a[d]))
                        rows.append(dict(k="flow", y=year, g=cmd, o=o, d=d, v=round(r["v"] * k, 3), e=1))
                estimated.append(dict(g=cmd, y=year, o=o, base=base, growth=round((overall - 1) * 100, 1)))
    for f in failed:
        print("FAILED flows:", f)
    for e in estimated:
        print(f"flows: estimated {GOODS[e['g']]} {e['y']} for {e['o']} from its {e['base']} report, partners' imports {e['growth']:+.1f}%")
    rows = [r for key in sorted(have) for r in have[key]]
    years = sorted({r["y"] for r in rows})
    print(f"flows: asked {asked[0]} times, {len(rows)} rows, years {years[:1]}..{years[-1:]}")
    if rows:
        write(out, [dict(k="info", asof=TODAY, unit="$bn a year", goods=GOODS, failed=failed, estimated=estimated,
                         note="exports as reported by the country of origin (o) to the destination (d); WLD is the total to all destinations; "
                              "e=1 marks an estimate for a country that had not yet reported that year")] + rows)


# ---------------------------------------------------------------- chip plants: Wikipedia list, placed with GeoNames

COUNTRY_FIX = {"uk": "United Kingdom", "u.k.": "United Kingdom", "us": "United States", "usa": "United States", "u.s.": "United States", "prc": "China", "roc": "Taiwan",
               "south korea": "South Korea", "korea": "South Korea", "republic of korea": "South Korea", "russia": "Russia", "czech republic": "Czechia", "holland": "Netherlands"}


# Places the plant list names in a way the gazetteer does not: (country, name in the list) -> town to use.
PLACE_FIX = {("TW", "southern taiwan science park"): "Tainan", ("TW", "central taiwan science park"): "Taichung", ("TW", "hsinchu science park"): "Hsinchu",
             ("TW", "linkou"): "New Taipei", ("TW", "kaohsiung science park"): "Kaohsiung", ("TW", "chunan"): "Zhunan|Miaoli", ("TW", "longtan"): "Longtan|Taoyuan",
             ("TW", "taipei country"): "Taipei", ("JP", "kyushu"): "Kumamoto", ("JP", "miyasaki"): "Miyazaki", ("JP", "kunamoto"): "Kumamoto",
             ("KR", "giheung"): "Yongin|Hwaseong|Suwon", ("KR", "kiheung"): "Yongin|Hwaseong|Suwon", ("KR", "hwasung"): "Hwaseong", ("KR", "eumsung kun"): "Eumseong|Chungju",
             ("CN", "lingang"): "Shanghai"}


def plain(s):
    """Wiki markup -> text."""
    s = re.sub(r"<ref[^>]*/>", "", s)
    s = re.sub(r"<ref.*?</ref>", "", s, flags=re.S)
    s = re.sub(r"\{\{(?:nowrap|small)\|([^{}]*)\}\}", r"\1", s)
    s = re.sub(r"\{\{[^{}]*\}\}", "", s)
    s = re.sub(r"\{\{[^{}]*\}\}", "", s)
    s = re.sub(r"\[\[(?:[^\]|]*\|)?([^\]]*)\]\]", r"\1", s)
    s = re.sub(r"\[https?://\S+\s+([^\]]*)\]", r"\1", s)
    s = re.sub(r"\[https?://\S+\]", "", s)
    s = re.sub(r"<br\s*/?>", " ", s)
    s = re.sub(r"<[^>]+>", "", s)
    return re.sub(r"\s+", " ", s.replace("'''", "").replace("''", "")).strip()


def table_rows(wikitext, table_id):
    """Rows of a wiki table as lists of cell text, filling in cells that span several rows."""
    i = wikitext.find(f'id="{table_id}"')
    body = wikitext[i:wikitext.find("\n|}", i)]
    rows, carry = [], {}
    for chunk in body.split("\n|-")[1:]:
        cells = []
        for line in re.split(r"\n(?=[|!])", "\n" + chunk.strip()):
            line = line.strip()
            if not line or line[0] not in "|!":
                continue
            for cell in re.split(r"\|\||!!", line[1:]):
                span, text = 1, cell
                parts = cell.split("|", 1)
                if len(parts) == 2 and "[[" not in parts[0] and "{{" not in parts[0] and re.search(r"\w+\s*=", parts[0]):
                    text = parts[1]
                    m = re.search(r'rowspan\s*=\s*"?(\d+)', parts[0])
                    span = int(m.group(1)) if m else 1
                cells.append((plain(text), span))
        row, col, it = [], 0, iter(cells)
        while True:
            if col in carry:
                text, left = carry[col]
                row.append(text)
                if left <= 1:
                    del carry[col]
                else:
                    carry[col] = (text, left - 1)
            else:
                nxt = next(it, None)
                if nxt is None:
                    if not any(c > col for c in carry):
                        break
                    row.append("")
                else:
                    row.append(nxt[0])
                    if nxt[1] > 1:
                        carry[col] = (nxt[0], nxt[1] - 1)
            col += 1
        if any(row):
            rows.append(row)
    return rows


def norm(s):
    s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode().lower()
    return re.sub(r"[^a-z0-9 ]", " ", s).strip()


def fetch_fabs(out):
    wikitext = json.loads(get("https://en.wikipedia.org/w/api.php?action=parse&page=List_of_semiconductor_fabrication_plants&prop=wikitext&format=json&formatversion=2", ME))["parse"]["wikitext"]
    rows = table_rows(wikitext, "opensemifabs")
    countries = {}  # name -> two-letter code
    for line in get("https://download.geonames.org/export/dump/countryInfo.txt", ME).decode("utf-8").splitlines():
        if line and not line.startswith("#"):
            p = line.split("\t")
            countries[norm(p[4])] = countries[norm(re.sub(r"^the ", "", p[4], flags=re.I))] = (p[0], p[1])
    cities = {}  # (country, name) -> (population, lat, lon, proper name)
    regions = {}  # (country, region name) -> its largest town, for plants listed only by prefecture, state or province
    biggest = {}
    with zipfile.ZipFile(io.BytesIO(get("https://download.geonames.org/export/dump/cities1000.zip", ME, timeout=120))) as z:
        for line in z.read("cities1000.txt").decode("utf-8").splitlines():
            p = line.split("\t")
            rec = (int(p[14] or 0), round(float(p[4]), 3), round(float(p[5]), 3), p[1])
            for name in {p[1], p[2], *p[3].split(",")}:
                for key in {(p[8], norm(name)), (p[8], re.sub(r" (si|shi|gun|city)$", "", norm(name)))}:  # "Yongin-si" is also found as "Yongin"
                    if key[1] and (key not in cities or rec[0] > cities[key][0]):
                        cities[key] = rec
            if (p[8], p[10]) not in biggest or rec[0] > biggest[(p[8], p[10])][0]:
                biggest[(p[8], p[10])] = rec
    for line in get("https://download.geonames.org/export/dump/admin1CodesASCII.txt", ME).decode("utf-8").splitlines():
        p = line.split("\t")
        cc, _, a1 = p[0].partition(".")
        if (cc, a1) in biggest:
            for name in (p[1], p[2]):
                regions.setdefault((cc, norm(name)), biggest[(cc, a1)][:3] + (p[1],))
    for (cc, name), towns in PLACE_FIX.items():
        town = next((t for t in towns.split("|") if (cc, norm(t)) in cities), None)
        if town:
            cities[(cc, norm(name))] = cities[(cc, norm(town))]

    def tidy(p):
        p = re.sub(r"\b(city|county|district|prefecture|province|state|new area|science park|industrial park|technology park|high-tech zone|free trade zone)\b", " ", p, flags=re.I)
        p = re.sub(r"-(shi|si|gun|ku|cho|machi|eup|gu|do|ken|dong)\b", "", p, flags=re.I)
        return norm(re.sub(r"\d[\d-]*", " ", p))

    def place(code, parts, plant, country):
        """Most exact first: the named town, then a town in the plant's own name, then the first word of the place, then the region."""
        for p in reversed(parts):
            for cand in (norm(p), tidy(p)):
                if (code, cand) in cities:
                    return cities[(code, cand)]
        name = tidy(re.sub(r"\b(factory|plant|works|operations?|site|fab|campus|semiconductors?|building|laboratory|line|phase|no|formerly|at)\b", " ", plant, flags=re.I))
        for cand in [name] + [w for w in name.split() if len(w) >= 5]:
            if cand and (code, cand) in cities:
                return cities[(code, cand)]
        for p in reversed(parts):
            first = (tidy(p).split() or [""])[0]
            if len(first) >= 5 and (code, first) in cities:
                return cities[(code, first)]
        for cand in [c for p in reversed(parts) for c in (norm(p), tidy(p))] + [name] + [w for w in name.split() if len(w) >= 5]:
            if cand and (code, cand) in regions:
                return regions[(code, cand)]
        if not parts and (code, norm(country)) in cities:  # a city state: Singapore, Hong Kong
            return cities[(code, norm(country))]
        return None

    fabs, lost, skipped = [], [], []
    for r in rows:
        if r[0].lower().startswith("company"):
            continue
        company, plant, where, cost, started, wafer, node, cap, products = (r + [""] * 9)[:9]
        parts = [p.strip() for p in re.split(r",|\(|\)|;|/", where) if p.strip()]
        if len(r) < 9 or not parts:
            skipped.append(" | ".join(r)[:160])
            continue
        at = next((i for i in [0, len(parts) - 1] + list(range(1, len(parts) - 1)) if i < len(parts) and norm(COUNTRY_FIX.get(parts[i].lower(), parts[i])) in countries), None)
        cname = COUNTRY_FIX.get(parts[at].lower(), parts[at]) if at is not None else parts[0]
        code = countries.get(norm(cname))
        hit = place(code[0], parts[:at] + parts[at + 1:], plant, cname) if code else None
        if not hit:
            lost.append(f"{company} | {plant} | {where}")
            continue
        year = re.search(r"(19|20)\d\d", started)
        sizes = [int(x) for x in re.findall(r"\b(100|125|150|200|300|450)\b", wafer)]
        nodes = [float(x) for x in re.findall(r"\d+(?:\.\d+)?", node.replace(",", ""))]
        capn = [int(x.replace(",", "")) for x in re.findall(r"\d[\d,]{2,}", cap)]
        fabs.append(dict(k="fab", co=re.sub(r"\s*\(.*?\)", "", company)[:40], name=plant[:50], iso=code[1], country=cname, city=hit[3], lat=hit[1], lon=hit[2],
                         start=int(year.group(0)) if year else None, wafer=max(sizes) if sizes else None, node=min(nodes) if nodes else None,
                         cap=max(capn) if capn else None, makes=products[:70]))
    print(f"fabs: {len(rows)} rows in the list, {len(fabs)} placed, {len(lost)} not placed")
    for x in lost:
        print("   not placed:", x[:160])
    for x in skipped:
        print("   not read:", x)
    if len(fabs) >= 100:
        write(out, [dict(k="info", asof=TODAY, placed=len(fabs), not_placed=len(lost), note="node is the smallest feature size listed, in nanometres; cap is wafers a month; wafer is the size in millimetres")] + fabs)
    else:
        print("FAILED fabs: too few plants placed, keeping last week's file")


# ---------------------------------------------------------------- run

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="docs/data")
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    jobs = {"macro": fetch_macro, "taiwan": fetch_taiwan, "companies": fetch_companies, "fabs": fetch_fabs, "flows": fetch_flows}
    for name, fn in jobs.items():
        if a.only and name not in a.only.split(","):
            continue
        try:
            fn(out / f"{name}.json")
        except Exception as e:  # noqa: BLE001
            print(f"FAILED {name}: {type(e).__name__} {e}")


if __name__ == "__main__":
    main()
