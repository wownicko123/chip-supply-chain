"""Which public sources can a GitHub runner read? Prints a status and a sample for each."""
import json, os, sys, urllib.request, urllib.parse
from concurrent.futures import ThreadPoolExecutor

SEC = {"User-Agent": os.environ.get("SEC_CONTACT", "").strip() or "probe"}
CURL = {"User-Agent": "curl/8.5.0", "Accept": "*/*"}
BROWSER = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36", "Accept": "*/*"}
ME = {"User-Agent": "chip-supply-chain (github.com/wownicko123/chip-supply-chain)"}

T = [
    ("sec tickers", "https://www.sec.gov/files/company_tickers.json", SEC),
    ("sec TSM facts", "https://data.sec.gov/api/xbrl/companyfacts/CIK0001046179.json", SEC),
    ("sec NVDA facts", "https://data.sec.gov/api/xbrl/companyfacts/CIK0001045810.json", SEC),
    ("sec ARW facts", "https://data.sec.gov/api/xbrl/companyfacts/CIK0000007536.json", SEC),
    ("sec TSM filings", "https://data.sec.gov/submissions/CIK0001046179.json", SEC),
    ("finmind 2330", "https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockMonthRevenue&data_id=2330&start_date=2000-01-01", ME),
    ("twse openapi", "https://openapi.twse.com.tw/v1/opendata/t187ap05_L", CURL),
    ("tpex openapi", "https://www.tpex.org.tw/openapi/v1/mopsfin_t187ap05_O", CURL),
    ("mops static", "https://mopsov.twse.com.tw/nas/t21/sii/t21sc03_114_10_0.html", BROWSER),
    ("mops static old", "https://mops.twse.com.tw/nas/t21/sii/t21sc03_114_10_0.html", BROWSER),
    ("tsmc ir", "https://investor.tsmc.com/english/monthly-revenue/2026", BROWSER),
    ("comtrade preview", "https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=410&period=2023&cmdCode=8542&flowCode=X", ME),
    ("comtrade preview all partners", "https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=410&period=2022&cmdCode=8542&flowCode=X&partner2Code=0&customsCode=C00&motCode=0", ME),
    ("census imports", "https://api.census.gov/data/timeseries/intltrade/imports/hs?get=CTY_CODE,CTY_NAME,GEN_VAL_MO&COMM_LVL=HS4&I_COMMODITY=8542&time=2026-06", ME),
    ("census exports", "https://api.census.gov/data/timeseries/intltrade/exports/hs?get=CTY_CODE,CTY_NAME,ALL_VAL_MO&COMM_LVL=HS4&E_COMMODITY=8542&time=2026-06", ME),
    ("census imports range", "https://api.census.gov/data/timeseries/intltrade/imports/hs?get=CTY_CODE,CTY_NAME,GEN_VAL_MO&COMM_LVL=HS4&I_COMMODITY=8486&time=from+2025-01", ME),
    ("wsts page", "https://www.wsts.org/67/Historical-Billings-Report", BROWSER),
    ("wikipedia fabs", "https://en.wikipedia.org/w/api.php?action=parse&page=List_of_semiconductor_fabrication_plants&prop=wikitext&format=json&formatversion=2", ME),
    ("geonames", "https://download.geonames.org/export/dump/cities15000.zip", ME),
    ("wikidata", "https://query.wikidata.org/sparql?format=json&query=" + urllib.parse.quote("SELECT ?f ?fLabel ?coord WHERE { ?f wdt:P31/wdt:P279* wd:Q1378975; wdt:P625 ?coord. SERVICE wikibase:label { bd:serviceParam wikibase:language 'en'. } } LIMIT 5"), ME),
    ("fred IPG3344S", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=IPG3344S", CURL),
    ("fred CAPUTLG3344S", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=CAPUTLG3344S", CURL),
    ("fred PCU334413334413", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=PCU334413334413", CURL),
    ("fred A34SNO", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=A34SNO", CURL),
    ("fred A34STI", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=A34STI", CURL),
    ("fred A34SVS", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=A34SVS", CURL),
    ("fred TWNEXP?", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=XTEXVA01TWM667S", CURL),
    ("sia", "https://www.semiconductors.org/category/press-releases/", BROWSER),
]


def one(t):
    name, url, headers = t
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=45)
        body = r.read()
        return name, r.status, len(body), body
    except Exception as e:  # noqa: BLE001
        return name, type(e).__name__ + " " + str(e)[:120], 0, b""


with ThreadPoolExecutor(8) as ex:
    got = list(ex.map(one, T))
for name, status, n, body in got:
    print(f"== {name}: {status}, {n:,} bytes")
    if not n:
        continue
    text = body[:400].decode("utf-8", "replace").replace("\n", " ")
    try:
        if name.startswith("sec ") and "facts" in name:
            f = json.loads(body)["facts"]
            print("   taxonomies", {k: len(v) for k, v in f.items()})
            for tax, tags in (("us-gaap", ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "InventoryNet", "CostOfRevenue", "CostOfGoodsAndServicesSold"]), ("ifrs-full", ["Revenue", "Inventories", "CostOfSales", "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities"])):
                for tag in tags:
                    u = f.get(tax, {}).get(tag, {}).get("units", {})
                    for unit, rows in u.items():
                        forms = sorted({r.get("form") for r in rows})
                        print(f"   {tax}:{tag} [{unit}] {len(rows)} rows, forms {forms}, last {rows[-1].get('end')} {rows[-1].get('val')} fp={rows[-1].get('fp')}")
        elif name == "sec TSM filings":
            r = json.loads(body)["filings"]["recent"]
            six = [(d, p) for f, d, p in zip(r["form"], r["filingDate"], r["primaryDocument"]) if f == "6-K"][:8]
            print("   recent 6-K", six, "| total recent", len(r["form"]))
        elif name.startswith("finmind"):
            d = json.loads(body); rows = d.get("data", [])
            print("   msg", d.get("msg"), "rows", len(rows), rows[:1], rows[-1:])
        elif "openapi" in name:
            d = json.loads(body); print("   rows", len(d), d[0] if d else None)
            hit = [x for x in d if any(str(v) in ("2330", "5347") for v in x.values())]
            print("   sample company", hit[:1])
        elif name.startswith("comtrade"):
            d = json.loads(body); rows = d.get("data", [])
            print("   count", d.get("count"), "rows", len(rows), "keys", list(rows[0].keys())[:40] if rows else None)
            print("   first", {k: rows[0][k] for k in ("reporterCode", "partnerCode", "partner2Code", "cmdCode", "flowCode", "primaryValue", "netWgt", "customsCode", "motCode") if k in rows[0]} if rows else None)
            print("   partners", sorted({r["partnerCode"] for r in rows})[:40], "p2", sorted({r.get("partner2Code") for r in rows})[:10], "mot", sorted({r.get("motCode") for r in rows})[:10], "customs", sorted({r.get("customsCode") for r in rows})[:10])
        elif name.startswith("census"):
            d = json.loads(body); print("   rows", len(d), d[:3], d[-1])
        elif name.startswith("wikipedia"):
            w = json.loads(body)["parse"]["wikitext"]; print("   chars", len(w), "| tables", w.count("{|"), "|", w[:300].replace("\n", " "))
            i = w.find("{|"); print("   table head:", w[i:i + 700].replace("\n", " / "))
        elif name == "wsts page":
            import re
            t = body.decode("utf-8", "replace"); print("   links", re.findall(r'href="([^"]+\.(?:xlsx?|csv))"', t)[:6])
        elif name == "tsmc ir" or name.startswith("mops"):
            t = body.decode("big5" if name.startswith("mops") else "utf-8", "replace"); print("   has 2330:", "2330" in t, "| has table:", "<table" in t, "|", t[:200].replace("\n", " "))
        else:
            print("   ", text[:300])
    except Exception as e:  # noqa: BLE001
        print("   parse error", type(e).__name__, e, "|", text[:200])
