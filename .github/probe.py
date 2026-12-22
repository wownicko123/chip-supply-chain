"""One-off look at a few sources from a GitHub runner. Not part of the weekly refresh."""
import json, os, re, sys, time, urllib.request, urllib.error

def get(url, headers, timeout=60):
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return r.read()

sec = {"User-Agent": os.environ.get("SEC_CONTACT", "").strip()}
ME = {"User-Agent": "chip-supply-chain (github.com/wownicko123/chip-supply-chain)"}
if sec["User-Agent"]:
    listed = {v["ticker"].upper(): int(v["cik_str"]) for v in json.loads(get("https://www.sec.gov/files/company_tickers.json", sec)).values()}
    print("QRVO listed:", "QRVO" in listed, "| STM", "STM" in listed, "| GFS", "GFS" in listed)
    for tk in ("LRCX", "HPE", "SWKS"):
        facts = json.loads(get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{listed[tk]:010d}.json", sec))["facts"]["us-gaap"]
        print("==", tk)
        for tag, body in sorted(facts.items()):
            if not re.search(r"Cost|GrossProfit|^Revenues$|RevenueFromContract", tag):
                continue
            fs = [f for f in body.get("units", {}).get("USD", []) if f.get("end", "") >= "2025-06-01" and "start" in f]
            if not fs:
                continue
            fs.sort(key=lambda f: (f["end"], f["start"]))
            print(f"  {tag}: {len(fs)} recent |", "; ".join(f"{f['start']}..{f['end']}={f['val']/1e6:.0f} {f['form']}" for f in fs[-5:]))
        time.sleep(0.4)
    t = json.loads(get("https://data.sec.gov/api/xbrl/companyfacts/CIK0001046179.json", sec))["facts"]
    print("== TSMC taxonomies", {k: len(v) for k, v in t.items()})
    for tag in ("Revenue", "CostOfSales", "Inventories", "PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities", "RevenueFromContractsWithCustomers", "CurrentInventories"):
        for unit, fs in t.get("ifrs-full", {}).get(tag, {}).get("units", {}).items():
            fs = sorted(fs, key=lambda f: (f["end"], f.get("filed", "")))
            print(f"  {tag} [{unit}] n={len(fs)} |", "; ".join(f"{f.get('start','')}..{f['end']}={f['val']/1e9:.1f} {f['form']} {f.get('filed','')}" for f in fs[-6:]))
    recent = sorted({tag for tag, body in t.get("ifrs-full", {}).items() for fs in body.get("units", {}).values() for f in fs if f["end"] >= "2025-12-31" and re.search(r"Revenue|CostOfSales|Inventor|PurchaseOfProperty", tag)})
    print("  tags with 2025 year-end values:", recent)
    time.sleep(0.4)

# Comtrade: what partners say they imported from Taiwan
REP = "156,344,702,410,392,458,842,704,276,484,608,764,699,528,372,251,826,380"
for label, url in (("mirror, listed reporters", f"https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode={REP}&partnerCode=490&period=2025&cmdCode=8542&flowCode=M"),
                   ("mirror, listed reporters 2024", f"https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode={REP}&partnerCode=490&period=2024&cmdCode=8542&flowCode=M"),
                   ("mirror, all reporters", "https://comtradeapi.un.org/public/v1/preview/C/A/HS?partnerCode=490&period=2025&cmdCode=8542&flowCode=M"),
                   ("Taiwan's own report 2025", "https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode=490&partnerCode=0&period=2025&cmdCode=8542&flowCode=X")):
    try:
        rows = json.loads(get(url, ME, 90)).get("data", [])
        keep = [r for r in rows if r.get("partner2Code", 0) in (0, None) and r.get("motCode", 0) in (0, None) and r.get("customsCode", "C00") == "C00"]
        print("==", label, "raw", len(rows), "kept", len(keep), "|", "; ".join(f"{r['reporterCode']}:{(r.get('primaryValue') or 0)/1e9:.1f}" for r in sorted(keep, key=lambda r: -(r.get('primaryValue') or 0))[:14]))
        if rows:
            print("   keys:", sorted(rows[0].keys())[:40])
    except urllib.error.HTTPError as e:
        print("==", label, "HTTP", e.code, e.read()[:200])
    except Exception as e:  # noqa: BLE001
        print("==", label, type(e).__name__, e)
    time.sleep(13)
