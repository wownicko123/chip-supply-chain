"""Second look: trade flows, freight, prices, TSMC pages, regional chip sales."""
import io, json, os, re, sys, time, urllib.request, urllib.parse, zipfile
from concurrent.futures import ThreadPoolExecutor

CURL = {"User-Agent": "curl/8.5.0", "Accept": "*/*"}
BROWSER = {"User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36", "Accept": "*/*"}
ME = {"User-Agent": "chip-supply-chain (github.com/wownicko123/chip-supply-chain)"}


def get(url, headers, timeout=60):
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, headers=headers), timeout=timeout)
        return r.status, r.read()
    except Exception as e:  # noqa: BLE001
        return type(e).__name__ + " " + str(e)[:100], b""


print("##### FRED")
IDS = ["RAILFRTCARLOADSD11", "RAILFRTINTERMODALD11", "TRUCKD11", "FRGSHPUSM649NCIS", "FRGEXPUSM649NCIS", "TSIFRGHT", "AIRRTMFMD11", "PCU483111483111", "PCU484121484121", "PCU481112481112",
       "PCU33443344", "WPU1178", "CUSR0000SEEE01", "CUSR0000SETA01", "CUSR0000SETA02", "CPIAUCSL", "PPIACO", "IR21320", "IQ21320", "CAPG3344S", "RSEAS", "TOTALSA", "DTCDFSA066MSFRBPHI",
       "IPG3344S", "PCU334413334413", "A34SNO", "A34STI", "A34SVS", "U34SNO", "AMTMUO", "IPB51222S", "PCU3344133344131", "PCU3344133344135", "WPU117841", "COMPUTSA", "IR", "IP7106", "CUSR0000SEEE", "DSPIC96", "PCEDG", "UMCSENT", "LES1252881600Q", "GSCPI"]


def fred(i):
    s, b = get(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={i}", CURL, 40)
    rows = b.decode("utf-8", "replace").strip().split("\n") if b else []
    return i, s, (rows[1].split(",")[0] if len(rows) > 2 else ""), (rows[-1] if rows else "")


with ThreadPoolExecutor(6) as ex:
    for i, s, first, last in ex.map(fred, IDS):
        print(f"   {i}: {s} first {first} last {last}")

print("##### NY Fed supply chain pressure")
for u in ("https://www.newyorkfed.org/medialibrary/research/interactives/gscpi/downloads/gscpi_data.xlsx", "https://www.newyorkfed.org/medialibrary/research/interactives/gscpi/downloads/gscpi_data.xls"):
    s, b = get(u, BROWSER)
    print("  ", u.split("/")[-1], s, len(b))
    if b:
        try:
            import openpyxl
            wb = openpyxl.load_workbook(io.BytesIO(b), read_only=True, data_only=True)
            print("   sheets", wb.sheetnames)
            for name in wb.sheetnames[:3]:
                rows = list(wb[name].iter_rows(values_only=True))
                print("   ", name, len(rows), [r[:4] for r in rows[:7]], [r[:4] for r in rows[-3:]])
        except Exception as e:  # noqa: BLE001
            print("   parse", type(e).__name__, e)

print("##### WSTS")
s, b = get("https://www.wsts.org/67/Historical-Billings-Report", BROWSER)
links = re.findall(r'href="([^"]+\.xlsx?)"', b.decode("utf-8", "replace"))
print("  ", s, links)
if links:
    s, b = get(links[0], BROWSER)
    print("   file", s, len(b))
    try:
        import openpyxl
        wb = openpyxl.load_workbook(io.BytesIO(b), read_only=True, data_only=True)
        print("   sheets", wb.sheetnames)
        for name in wb.sheetnames[:4]:
            rows = list(wb[name].iter_rows(values_only=True))
            print("   sheet", name, len(rows))
            for r in rows[:14]:
                print("     ", [x for x in r[:16]])
            for r in rows[-8:]:
                print("     ..", [x for x in r[:16]])
    except Exception as e:  # noqa: BLE001
        print("   parse", type(e).__name__, e)

print("##### TSMC investor pages")
s, b = get("https://investor.tsmc.com/english/monthly-revenue/2026", BROWSER)
t = b.decode("utf-8", "replace")
for m in re.findall(r"<table.*?</table>", t, flags=re.S)[:2]:
    print("   table:", re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "|", m))[:900])
for u in ("https://investor.tsmc.com/english/quarterly-results/2026/q3", "https://investor.tsmc.com/english/quarterly-results"):
    s, b = get(u, BROWSER)
    t = b.decode("utf-8", "replace")
    print("  ", u, s, len(b), sorted(set(re.findall(r'href="([^"]+\.pdf)"', t)))[:12])
pdfs = sorted(set(re.findall(r'href="([^"]+\.pdf)"', t)))
mr = [p for p in pdfs if "anagement" in p or "MR" in p or "eport" in p]
print("   management report candidates", mr[:5])
if mr:
    u = mr[0] if mr[0].startswith("http") else "https://investor.tsmc.com" + mr[0]
    s, b = get(u, BROWSER)
    print("   pdf", u, s, len(b))
    try:
        from pypdf import PdfReader
        r = PdfReader(io.BytesIO(b))
        print("   pages", len(r.pages))
        for pg in r.pages[:4]:
            print("   PAGE:", re.sub(r"[ \t]+", " ", pg.extract_text())[:2500].replace("\n", " / "))
    except Exception as e:  # noqa: BLE001
        print("   pdf parse", type(e).__name__, e)

print("##### FinMind several companies")
for sid in ("2303", "3711", "2454", "3702", "2317", "2382", "6669", "5347", "2408"):
    s, b = get(f"https://api.finmindtrade.com/api/v4/data?dataset=TaiwanStockMonthRevenue&data_id={sid}&start_date=2000-01-01", ME)
    try:
        d = json.loads(b); rows = d.get("data", [])
        print("  ", sid, s, d.get("msg"), len(rows), rows[0]["date"] if rows else "", rows[-1]["date"] if rows else "", rows[-1]["revenue"] if rows else "")
    except Exception as e:  # noqa: BLE001
        print("  ", sid, s, type(e).__name__, b[:120])
    time.sleep(1)

print("##### Wikipedia fab rows")
s, b = get("https://en.wikipedia.org/w/api.php?action=parse&page=List_of_semiconductor_fabrication_plants&prop=wikitext&format=json&formatversion=2", ME)
w = json.loads(b)["parse"]["wikitext"]
i = w.find('id="opensemifabs"')
rows = w[i:w.find("\n|}", i)].split("\n|-")
print("   open fab rows", len(rows))
for r in rows[1:4] + rows[200:203] + rows[-2:]:
    print("   ROW:", r.replace("\n", " ⏎ ")[:420])

print("##### BTS open data")
s, b = get("https://data.bts.gov/api/catalog/v1?q=transborder%20freight&limit=6", ME)
try:
    for r in json.loads(b).get("results", []):
        print("  ", r["resource"]["id"], r["resource"]["name"], r["resource"].get("updatedAt"))
except Exception as e:  # noqa: BLE001
    print("  ", s, type(e).__name__, b[:200])
s, b = get("https://data.bts.gov/api/catalog/v1?q=port%20container%20TEU&limit=6", ME)
try:
    for r in json.loads(b).get("results", []):
        print("  ", r["resource"]["id"], r["resource"]["name"], r["resource"].get("updatedAt"))
except Exception as e:  # noqa: BLE001
    print("  ", s, type(e).__name__, b[:200])

print("##### OpenSky from a runner")
s, b = get("https://opensky-network.org/api/states/all?lamin=21&lomin=118&lamax=27&lomax=124", ME, 30)
print("  ", s, len(b), b[:200])

print("##### Comtrade preview (slowly)")
BASE = "https://comtradeapi.un.org/public/v1/preview/C/"
Q = [
    ("many importers, chips 2023", "A/HS?reporterCode=156,344,702,410,392,458,842,704,276,484,608,764,699,528,372&partnerCode=0,490,156,410,392,458,702,842,276,608,704,764,344,372,528,376,250,380,826,484,188&period=2023&cmdCode=8542&flowCode=M"),
    ("US monthly imports of chips by way of travel", "M/HS?reporterCode=842&period=202606&cmdCode=8542&flowCode=M&partnerCode=0,490,410,458,156&motCode=0,1000,2000,2100,3000,3100,3200"),
    ("US monthly memory chips", "M/HS?reporterCode=842&period=202605,202606&cmdCode=854232,854231,854239,854233&flowCode=M&partnerCode=0,490,410,458,156,702"),
    ("latest US month available", "M/HS?reporterCode=842&period=202609,202610,202611&cmdCode=8542&flowCode=M&partnerCode=0"),
    ("Taiwan as reporter", "A/HS?reporterCode=490&period=2023&cmdCode=8542&flowCode=X&partnerCode=0,156,344,842"),
    ("equipment exporters 2023", "A/HS?reporterCode=392,842,528,410,702,276&partnerCode=0,490,156,410,842,392,702&period=2023&cmdCode=8486&flowCode=X"),
    ("three years at once", "A/HS?reporterCode=156,410&partnerCode=0,490,410,392&period=2021,2022,2023&cmdCode=8542&flowCode=M"),
]
for name, q in Q:
    s, b = get(BASE + q, ME)
    try:
        d = json.loads(b); rows = d.get("data", [])
        print(f"   {name}: {s}, {len(rows)} rows")
        for r in rows[:6]:
            print("     ", {k: r.get(k) for k in ("period", "reporterISO", "partnerISO", "cmdCode", "flowCode", "motCode", "motDesc", "primaryValue", "netWgt", "qty", "qtyUnitAbbr")})
        if "way of travel" in name:
            print("      modes seen", sorted({(r.get("motCode"), r.get("motDesc")) for r in rows}))
        if "many importers" in name:
            print("      reporters", sorted({r["reporterISO"] for r in rows}), "partners", sorted({r["partnerISO"] for r in rows}))
    except Exception as e:  # noqa: BLE001
        print(f"   {name}: {s} {type(e).__name__} {b[:160]}")
    time.sleep(12)
