"""One-off look at a few sources from a GitHub runner. Not part of the weekly refresh."""
import json, time, urllib.request, urllib.error, collections

ME = {"User-Agent": "chip-supply-chain (github.com/wownicko123/chip-supply-chain)"}
def get(url, timeout=60):
    with urllib.request.urlopen(urllib.request.Request(url, headers=ME), timeout=timeout) as r:
        return r.read()

for sid in ("2330", "3702", "2408"):
    for ds in ("TaiwanStockFinancialStatements", "TaiwanStockBalanceSheet", "TaiwanStockCashFlowsStatement"):
        url = f"https://api.finmindtrade.com/api/v4/data?dataset={ds}&data_id={sid}&start_date=2008-01-01"
        try:
            j = json.loads(get(url, 90))
        except urllib.error.HTTPError as e:
            print("==", sid, ds, "HTTP", e.code, e.read()[:200]); continue
        except Exception as e:  # noqa: BLE001
            print("==", sid, ds, type(e).__name__, e); continue
        rows = j.get("data", [])
        print("==", sid, ds, "status", j.get("status"), j.get("msg"), "rows", len(rows), "dates", rows[0]["date"] if rows else None, "..", rows[-1]["date"] if rows else None)
        if rows:
            print("   keys", list(rows[0].keys()))
        types = collections.OrderedDict()
        for r in rows:
            types.setdefault(r["type"], []).append((r["date"], r["value"], r.get("origin_name", "")))
        want = ("Revenue", "CostOfGoodsSold", "GrossProfit", "Inventories", "PropertyAndPlantAndEquipment", "TotalAssets", "CashFlowsFromOperatingActivities")
        for t, v in types.items():
            if sid == "2330" and ds != "TaiwanStockFinancialStatements" and not any(w.lower() in t.lower() for w in ("inventor", "property", "acquisition", "TotalAssets", "depreci")):
                if len(types) > 40:
                    continue
            if sid != "2330" and not any(w.lower() in t.lower() for w in ("revenue", "costofgoods", "grossprofit", "inventor", "propertyandplant", "acquisition")):
                continue
            tail = "; ".join(f"{d}={x/1e9:.1f}" for d, x, _ in v[-6:])
            print(f"   {t} [{v[-1][2]}] n={len(v)} first {v[0][0]} | {tail}")
        if sid == "2330" and ds != "TaiwanStockFinancialStatements":
            print("   all types:", ", ".join(types))
        time.sleep(1.5)
