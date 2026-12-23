#!/usr/bin/env python3
"""Fetches the file the live globe reads for what can disrupt supply. Public sources only.

Output, in --out:
  risk.json   one row for each thing, told apart by k:
              cam        public traffic cameras near chip plants, headquarters and gateways
              reservoir  Taiwan's reservoirs that supply the science parks, as a share of what they can hold
              water      Lake Mead and other water figures near plants in the United States
              power      Taiwan's operating reserve, day by day
              material   who produces each material that chip-making depends on (US Geological Survey)
              mflow      what the chip-making countries import of each material's customs group, and from
                         whom (UN Comtrade)
              choke      sea lanes and single points of failure
              control    dated government export controls on chip materials and equipment

Each part is fetched on its own, and each source inside a part. If one fails, the rows already in the
file are kept and a line starting FAILED is printed, so one outage does not empty the page.

Run one part at a time with --only cams|water|materials|static.
"""
import argparse
import csv
import email.utils
import hashlib
import html
import io
import json
import math
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path

import fetch      # the weekly pipeline next to this file, for its helpers
import fetch_eye  # the globe's other fetch, for the points it places countries at and the pace it asks Comtrade at

TODAY = fetch.TODAY
ASK = fetch.CURL  # a plain client name: nothing about who is asking goes to any source


DOWN = set()   # hosts that did not answer at all in this run


def get(url, tries=2, timeout=40, headers=ASK, mark=True):
    """Reads an address. Some publishers cannot be reached from every network, and waiting out each request to one of them
    would take most of a run, so a host that timed out once is not asked again (unless mark is False: a host known to stall
    on one request and answer the next)."""
    host = urllib.parse.urlsplit(url).netloc
    if host in DOWN:
        raise ConnectionError(f"{host} did not answer earlier in this run")
    try:
        return fetch.get(url, headers, tries=tries, timeout=timeout)
    except Exception as e:  # noqa: BLE001
        if mark and not isinstance(e, urllib.error.HTTPError) and isinstance(getattr(e, "reason", e), (TimeoutError, OSError)):
            DOWN.add(host)
        raise


def km(a, b, c, d):
    """Kilometres between two points, near enough over the short distances used here."""
    p = math.pi / 180
    return 6371 * math.hypot((d - b) * p * math.cos((a + c) / 2 * p), (c - a) * p)


def thin(points, keep, newest=60):
    """[[date, value]] -> the newest `newest` points and every `keep`th one before them, oldest first."""
    old, new = points[:-newest], points[-newest:]
    return old[::-1][keep - 1::keep][::-1] + new


# ---------------------------------------------------------------- cameras

# Where to look for cameras. The plant list places a plant at the centre of its town, and has no
# headquarters, ports or airports, so the sites that matter most are named here by where they really are.
# name shown as the place, latitude, longitude, how many km around it, the most cameras kept from one source
SPOTS = [
    ("Hsinchu", 24.782, 121.006, 8, 10),            # Hsinchu Science Park
    ("Zhunan", 24.708, 120.905, 8, 6),              # Zhunan Science Park, Miaoli
    ("Taichung", 24.212, 120.618, 10, 8),           # Central Taiwan Science Park
    ("Tainan", 23.105, 120.275, 10, 8),             # Southern Taiwan Science Park
    ("Kaohsiung", 22.720, 120.300, 10, 6),          # Nanzih, where the newest plants are being built
    ("Taipei", 25.080, 121.575, 6, 6),              # Neihu Technology Park
    ("Taoyuan airport", 25.077, 121.232, 8, 6),     # where Taiwan's chips leave by air
    ("Santa Clara and San Jose", 37.380, -121.960, 12, 24),   # the headquarters of Silicon Valley's chip designers and toolmakers
    ("San Diego", 32.896, -117.196, 8, 8),          # Sorrento Valley
    ("Los Angeles and Long Beach ports", 33.750, -118.220, 8, 8),
    ("Hillsboro", 45.545, -122.920, 8, 16),         # Ronler Acres and the plants around it
    ("Austin", 30.376, -97.636, 8, 12),             # the plants in the north-east of the city
    ("Hong Kong container port", 22.340, 114.125, 2.5, 8),
    ("Hong Kong airport", 22.310, 113.930, 4, 6),
    ("Hong Kong and Shenzhen crossings", 22.503, 113.950, 5, 4),   # Shenzhen Bay
    ("Hong Kong and Shenzhen crossings", 22.512, 114.070, 3, 4),   # Lok Ma Chau
]
TOWN_REACH, TOWN_MOST = 15, 6   # around a town with two or more plants that is not named above

SG = "Land Transport Authority, Singapore (data.gov.sg)"
SG_PAGE = "https://onemotoring.lta.gov.sg/content/onemotoring/home/driving/traffic_information/traffic-cameras.html"
# Singapore's list gives a number and a position but no name, so a camera is named by the crossing it stands at.
SG_AREAS = [("Woodlands Checkpoint and its approaches, the causeway to Malaysia", 1.4455, 103.7690), ("Tuas Checkpoint and its approaches, the second link to Malaysia", 1.3480, 103.6360),
            ("Sentosa Gateway", 1.2600, 103.8237)]
TW = "Freeway Bureau, Taiwan"
TW_LIST = "https://tisvcloud.freeway.gov.tw/history/motc20/CCTV.xml"
TW_PAGE = "https://1968.freeway.gov.tw/"
# The newest copy of the list that the Internet Archive holds. The archive kept only its first megabyte, which is most of it.
TW_COPY = "20240413220911"
CALTRANS = "California Department of Transportation (Caltrans)"
CALTRANS_DISTRICTS = (4, 7, 11)   # San Francisco Bay, Los Angeles, San Diego
OREGON = "Oregon Department of Transportation (TripCheck)"
AUSTIN = "City of Austin (data.austintexas.gov)"
HK = "Transport Department, Hong Kong (data.gov.hk)"
CAM_COUNTRY = {SG: "SGP", TW: "TWN", CALTRANS: "USA", OREGON: "USA", AUSTIN: "USA", HK: "HKG"}
# Places whose cameras can be watched on the publisher's own page but not read from here: a link and nothing more.
LINKS = [
    dict(k="cam", id="pa-canal", name="Panama Canal locks, the canal authority's own cameras", place="Panama Canal", c="PAN", lat=8.9965, lon=-79.5905, kind="page",
         url="https://multimedia.panama-canal.com/", page="https://multimedia.panama-canal.com/", src="Panama Canal Authority"),
    dict(k="cam", id="az-511", name="Phoenix and Chandler freeways, the state's own camera map", place="Chandler", c="USA", lat=33.306, lon=-111.841, kind="page",
         url="https://www.az511.gov/", page="https://www.az511.gov/", src="Arizona Department of Transportation (az511)"),
]


def towns(fabs):
    """Chip plants grouped by place: the town with the most plants first, taking in every town within 50 km of it.
    -> [(name, lat, lon, plants)] for each group of two or more."""
    by = {}
    for f in fabs:
        t = by.setdefault((f["iso"], f["city"]), [f["city"], f["lat"], f["lon"], 0])
        t[3] += 1
    left, out = sorted(by.values(), key=lambda t: -t[3]), []
    while left:
        head = left.pop(0)
        near = [t for t in left if km(head[1], head[2], t[1], t[2]) <= 50]
        left = [t for t in left if t not in near]
        if head[3] + sum(t[3] for t in near) >= 2:
            out += [(t[0], t[1], t[2], t[3]) for t in [head] + near]
    return out


def targets(fabs):
    """Every circle a camera may fall in: the named spots, then each town of a plant cluster that no named spot already
    covers or stands for (the plant list puts Austin's plants in the middle of the city; the spot above is where they are)."""
    out = list(SPOTS)
    for name, lat, lon, n in towns(fabs):
        if not any(name == s[0] or km(lat, lon, s[1], s[2]) <= max(s[3], TOWN_REACH) for s in SPOTS):
            out.append((name, lat, lon, TOWN_REACH, TOWN_MOST))
    return out


def looks_alive(url):
    """A picture's fingerprint if the address answers with a JPEG that is being renewed, else None."""
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, headers=dict(ASK, Range="bytes=0-4095")), timeout=20)
        head = r.read(4096)
        if head[:2] != b"\xff\xd8":
            return None
        seen = r.headers.get("Last-Modified")
        if seen and time.time() - email.utils.parsedate_to_datetime(seen).timestamp() > 6 * 3600:
            return None   # a traffic camera renews its picture every few minutes; one left for hours is switched off
        return (r.headers.get("Content-Range", r.headers.get("Content-Length", "")).rsplit("/", 1)[-1], hashlib.md5(head).hexdigest())
    except Exception:  # noqa: BLE001
        return None


def pick(found, spots, check=True, apart=0.7):
    """found: [(lat, lon, row)] from one source -> the rows to keep. For each circle the cameras nearest its centre, none
    within `apart` km of one already kept so that they spread along the roads, and only those whose picture answers."""
    by = {}   # which circle -> the cameras nearer its centre than any other's
    for lat, lon, row in found:
        best = min(((km(lat, lon, s[1], s[2]), i) for i, s in enumerate(spots) if km(lat, lon, s[1], s[2]) <= s[3]), default=None)
        if best:
            first = dict(k="cam", id=row["id"], name=row["name"], place=spots[best[1]][0], c=CAM_COUNTRY[row["src"]], lat=round(lat, 5), lon=round(lon, 5))
            by.setdefault(best[1], []).append((best[0], lat, lon, {**first, **row}))
    short = {}
    for i, cams in by.items():   # twice as many as wanted, so that the dead ones can be dropped
        chosen = []
        for d, lat, lon, row in sorted(cams, key=lambda c: c[0]):
            if len(chosen) < 2 * spots[i][4] and all(km(lat, lon, c[1], c[2]) >= apart for c in chosen):
                chosen.append((d, lat, lon, row))
        short[i] = [c[3] for c in chosen]
    if check:
        rows = [r for cams in short.values() for r in cams]
        with ThreadPoolExecutor(6) as ex:
            marks = list(ex.map(lambda r: looks_alive(r["url"]), rows))
        count = {}
        for m in marks:
            count[m] = count.get(m, 0) + 1
        # the same picture from three cameras is the notice a publisher shows in place of a camera that is off
        good = {r["id"] for r, m in zip(rows, marks) if m and count[m] < 3}
        short = {i: [r for r in cams if r["id"] in good] for i, cams in short.items()}
    return [r for i in sorted(by) for r in short[i][:spots[i][4]]]


def cams_singapore(spots):
    """Every camera in Singapore's feed. The address of a picture changes each time it is renewed, so the page asks the
    same feed for the current one when a camera is opened (live="sg"); the address kept here is only the one seen today."""
    cams = json.loads(get("https://api.data.gov.sg/v1/transport/traffic-images"))["items"][0]["cameras"]
    rows = []
    for c in sorted(cams, key=lambda c: str(c["camera_id"])):
        lat, lon = float(c["location"]["latitude"]), float(c["location"]["longitude"])
        area = min(SG_AREAS, key=lambda a: km(lat, lon, a[1], a[2]))
        name = f"{area[0]} (camera {c['camera_id']})" if km(lat, lon, area[1], area[2]) <= 2.5 else f"Traffic camera {c['camera_id']}"
        if str(c.get("image", "")).startswith("https://"):
            rows.append(dict(k="cam", id=f"sg-{c['camera_id']}", name=name, place="Singapore", c="SGP", lat=round(lat, 5), lon=round(lon, 5), kind="img", url=c["image"], page=SG_PAGE, src=SG, live="sg"))
    return rows


TW_ROADS = [(r"國道(\d+)號五股楊梅高架道路", r"National Freeway \1, Wugu to Yangmei elevated road"), (r"國道(\d+)號汐止五股高架道路", r"National Freeway \1, Xizhi to Wugu elevated road"),
            (r"國道(\d+)號", r"National Freeway \1"), (r"國道(\d+)甲", r"National Freeway \1A"), (r"台(\d+)線", r"Provincial Highway \1")]
TW_WAY = {"N": "northbound", "S": "southbound", "E": "eastbound", "W": "westbound"}


def tw_parse(text, listed, check):
    """The bureau's list -> [(lat, lon, row)]. Read piece by piece rather than as a whole document, because the archived copy is cut short."""
    found = []
    for piece in re.findall(r"<CCTV>(.*?)</CCTV>", text, re.S):
        f = dict(re.findall(r"<(\w+)>([^<]*)</\1>", piece))
        m = re.fullmatch(r"https://cctv(\w+?)\.freeway\.gov\.tw/\S*?(\w+)", f.get("VideoStreamURL", "").strip().rstrip("?"))
        try:
            lat, lon = float(f["PositionLat"]), float(f["PositionLon"])
        except (KeyError, ValueError):
            continue
        if not m or not f.get("RoadName"):
            continue
        road = next((re.sub(a, b, f["RoadName"]) for a, b in TW_ROADS if re.fullmatch(a, f["RoadName"])), f["RoadName"])
        at = re.fullmatch(r"(\d+)K\+(\d+)", f.get("LocationMile", ""))
        name = road + (f" at km {int(at.group(1)) + int(at.group(2)) / 1000:.1f}" if at else "") + (f", {TW_WAY[f['RoadDirection']]}" if f.get("RoadDirection") in TW_WAY else "")
        row = dict(k="cam", id=f"tw-{m.group(1)}{m.group(2)}", name=name, zh=" ".join(x for x in (f["RoadName"], f.get("Start", ""), f.get("End", "")) if x), kind="mjpeg",
                   url=f["VideoStreamURL"].strip().rstrip("?"), page=TW_PAGE, src=TW, listed=listed)
        if check:
            row["check"] = 1
        found.append((lat, lon, row))
    return found


def cams_taiwan(spots, held=(), again=False):
    """Taiwan's freeway cameras: moving pictures an <img> can show. The bureau's servers do not answer from outside Taiwan,
    so the list is read from the Internet Archive's newest copy when the bureau's own cannot be, and the rows then carry the
    copy's date (listed) and check=1: nothing here could confirm that the pictures still play. The copy does not change, so
    it is read once and the rows are kept from then on, unless `again` asks for it to be read afresh."""
    named = [s for s in SPOTS if s[1] > 21 and 119 < s[2] < 123]   # the named sites only: these rows cannot be checked, so keep them few
    try:
        return pick(tw_parse(get(TW_LIST, tries=1, timeout=20).decode("utf-8", "replace"), TODAY, False), named, check=False), None
    except Exception as e:  # noqa: BLE001
        why = f"the bureau's list did not answer ({type(e).__name__})"
    listed = f"{TW_COPY[:4]}-{TW_COPY[4:6]}-{TW_COPY[6:8]}"
    if held and not again and all(r.get("listed") == listed for r in held):
        return list(held), f"{why}; kept the cameras from the Internet Archive's copy of {listed}, none of which could be checked"
    text = get(f"http://web.archive.org/web/{TW_COPY}id_/{TW_LIST}", tries=3, timeout=60).decode("utf-8", "replace")
    rows = pick(tw_parse(text, listed, True), named, check=False)
    return rows, f"{why}; cameras taken from the Internet Archive's copy of {listed}, none of which could be checked"


def cams_caltrans(spots):
    found = []
    for d in CALTRANS_DISTRICTS:
        for o in json.loads(get(f"https://cwwp2.dot.ca.gov/data/d{d}/cctv/cctvStatusD{d:02d}.json"))["data"]:
            c = o["cctv"]
            loc, img = c["location"], c["imageData"]
            url = img["static"]["currentImageURL"]
            if c.get("inService") != "true" or not url.startswith("https://"):
                continue
            name = re.sub(r"^\w+ -- ", "", loc["locationName"]).replace(" : ", ": ") + (f" ({loc['nearbyPlace']})" if loc.get("nearbyPlace") else "")
            row = dict(k="cam", id="ca-" + url.rsplit("/", 1)[-1].rsplit(".", 1)[0], name=name, kind="img", url=url, page="https://quickmap.dot.ca.gov/", src=CALTRANS)
            if str(img.get("streamingVideoURL", "")).startswith("https://"):
                row["hls"] = img["streamingVideoURL"]
            found.append((float(loc["latitude"]), float(loc["longitude"]), row))
    return pick(found, spots)


def cams_oregon(spots):
    text = get("https://tripcheck.com/Scripts/map/data/cctvinventory.js").decode("utf-8", "replace")
    found = []
    for f in json.loads(text[text.index("{"):text.rindex("}") + 1])["features"]:
        a = f["attributes"]
        row = dict(k="cam", id=f"or-{a['cameraId']}", name=re.sub(r"\s+", " ", a["title"]).strip(), kind="img", url="https://tripcheck.com/RoadCams/cams/" + urllib.parse.quote(a["filename"]),
                   page="https://tripcheck.com/", src=OREGON)
        found.append((float(a["latitude"]), float(a["longitude"]), row))
    return pick(found, spots, apart=0.4)


def cams_austin(spots):
    found = []
    for c in json.loads(get("https://data.austintexas.gov/resource/b4k4-adkb.json?$limit=5000&camera_status=TURNED_ON")):
        if not str(c.get("screenshot_address", "")).startswith("https://") or not c.get("location") or c.get("location_type", "ROADWAY") != "ROADWAY":
            continue
        lon, lat = c["location"]["coordinates"]
        row = dict(k="cam", id=f"atx-{c['camera_id']}", name=re.sub(r"\s+", " ", c["location_name"]).strip().title(), kind="img", url=c["screenshot_address"],
                   page="https://data.austintexas.gov/d/b4k4-adkb", src=AUSTIN)
        found.append((float(lat), float(lon), row))
    return pick(found, spots, apart=0.4)


def cams_hongkong(spots):
    text = get("https://static.data.gov.hk/td/traffic-snapshot-images/code/Traffic_Camera_Locations_En.xml").decode("utf-8", "replace")
    found = []
    for piece in re.findall(r"<image>(.*?)</image>", text, re.S):
        f = dict(re.findall(r"<(\w+)>([^<]*)</\1>", piece))
        if not f.get("url", "").startswith("https://"):
            continue
        row = dict(k="cam", id=f"hk-{f['key']}", name=re.sub(r"\s*\[[^\]]*\]\s*$", "", f["description"]).replace("&amp;", "&").strip(), kind="img", url=f["url"],
                   page="https://www.hkemobility.gov.hk/en/traffic-information/live/cctv", src=HK)
        found.append((float(f["latitude"]), float(f["longitude"]), row))
    return pick(found, spots, apart=0.4)


CAM_SOURCES = [(SG, cams_singapore), (TW, cams_taiwan), (CALTRANS, cams_caltrans), (OREGON, cams_oregon), (AUSTIN, cams_austin), (HK, cams_hongkong)]


def fetch_cams(was, out, again=False):
    """Cameras from each publisher in turn. One that cannot be read keeps the cameras it had."""
    had = {}
    for o in was.get("cam", []):
        had.setdefault(o.get("src"), []).append(o)
    try:
        spots = targets([o for o in fetch.old(out / "fabs.json") if o.get("k") == "fab"])
    except Exception as e:  # noqa: BLE001
        spots = list(SPOTS)
        print("cams: the plant list could not be read, so only the named places are used:", type(e).__name__, e)
    rows, failed = [], []
    for src, fn in CAM_SOURCES:
        try:
            got, note = fn(spots, had.get(src, []), again) if fn is cams_taiwan else (fn(spots), None)
            if not got:
                raise ValueError("no camera answered")
            if note:
                failed.append(f"{src}: {note}")
        except Exception as e:  # noqa: BLE001
            got = [r for r in had.get(src, []) if r.get("kind") != "page"]
            failed.append(f"{src}: {type(e).__name__} {e}" + (f", kept the {len(got)} cameras already held" if got else ""))
        for r in got:
            r.setdefault("c", CAM_COUNTRY[src])   # rows kept from a file written before the country was recorded
        rows += got
        by = {}
        for r in got:
            by[r["place"]] = by.get(r["place"], 0) + 1
        print(f"cams: {src}: {len(got)}", " ".join(f"{p}:{n}" for p, n in by.items()))
    return {"cam": rows + [dict(r) for r in LINKS]}, failed


# ---------------------------------------------------------------- water and power

# Taiwan's reservoirs behind the science parks. Name in the water agency's table: (id, name, what it supplies, latitude, longitude of the dam).
# What a reservoir supplies is given by city or county; the positions are to about a hundredth of a degree.
RESERVOIRS = {
    "石門水庫": ("shihmen", "Shihmen Reservoir", "Taoyuan, New Taipei and Hsinchu", 24.811, 121.245),
    "寶山水庫": ("baoshan", "Baoshan Reservoir", "Hsinchu", 24.716, 121.043),
    "寶山第二水庫": ("baoshan2", "Baoshan Second Reservoir", "Hsinchu", 24.704, 121.066),
    "永和山水庫": ("yongheshan", "Yongheshan Reservoir", "Miaoli and Hsinchu", 24.657, 120.922),
    "明德水庫": ("mingde", "Mingde Reservoir", "Miaoli", 24.586, 120.887),
    "鯉魚潭水庫": ("liyutan", "Liyutan Reservoir", "Taichung and Miaoli", 24.336, 120.776),
    "德基水庫": ("deji", "Deji Reservoir", "Taichung", 24.254, 121.167),
    "曾文水庫": ("zengwen", "Zengwen Reservoir", "Tainan and Chiayi", 23.247, 120.535),
    "烏山頭水庫": ("wushantou", "Wushantou Reservoir", "Tainan", 23.205, 120.373),
    "南化水庫": ("nanhua", "Nanhua Reservoir", "Tainan and Kaohsiung", 23.080, 120.550),
    "阿公店水庫": ("agongdian", "Agongdian Reservoir", "Kaohsiung", 22.808, 120.357),
}
# The agency's own table of reservoir conditions. Its open-data files do not answer from outside Taiwan; this page does.
WRA_TABLE = "https://www.wra.gov.tw/ReservoirWarningTable.aspx?n=46046"
HIST_MOST = 800   # points of history kept for a figure that this file gathers itself, one a run


def _text(page):
    """A web page as plain text: no scripts, no tags, single spaces."""
    page = re.sub(r"(?is)<(script|style)[^>]*>.*?</\1>", " ", page)
    return re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", page)))


def _num(x):
    try:
        v = float(str(x).replace(",", ""))
        return v if v == v else None
    except ValueError:
        return None


def reservoirs(was):
    """Each reservoir's share of the water it can usefully hold, as Taiwan's Water Resources Agency states it in its table of
    reservoir conditions: name, water stored (in units of 10,000 cubic metres), level, percentage, time of the reading.
    The table has today's reading only, so one point of history is added each run. Dates are in the Republic's calendar."""
    text = _text(get(WRA_TABLE, headers=fetch.BROWSER).decode("utf-8", "replace"))
    held, out, today = {o["id"]: o for o in was}, [], date.today()
    for zh, (rid, name, serves, lat, lon) in RESERVOIRS.items():
        # a row may carry a remark between the name and its figures, but never another reservoir's name
        m = re.search(re.escape(zh) + r"(?:(?!水庫).){0,60}?\s([\d,]+(?:\.\d+)?)\s+([\d,]+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s*%\s+(\d{2,3})-(\d{1,2})-(\d{1,2})\b", text)
        if not m:
            continue
        try:
            at = date(int(m.group(4)) + 1911, int(m.group(5)), int(m.group(6)))
        except ValueError:
            continue
        pct = float(m.group(3))
        if not 0 <= pct <= 100 or not timedelta(days=-1) <= today - at <= timedelta(days=10):
            continue   # a reading that is out of range or days old is no reading
        hist = [p for p in held.get(rid, {}).get("hist", []) if p[0] != at.isoformat()] + [[at.isoformat(), pct]]
        out.append(dict(k="reservoir", id=rid, name=name, zh=zh, c="TWN", serves=serves, lat=lat, lon=lon, pct=pct, at=at.isoformat(), stored_mcm=round(_num(m.group(1)) / 100, 2),
                        level_m=_num(m.group(2)), src=SOURCES["reservoir"], page=WRA_TABLE, hist=sorted(hist)[-HIST_MOST:]))
    if len(out) < 6:
        raise ValueError(f"only {len(out)} of {len(RESERVOIRS)} reservoirs were found in the agency's table")
    return out


TAIPOWER = "https://service.taipower.com.tw/data/opendata/apply/file/{}/001.csv"


def power(was):
    """Taiwan's operating reserve at each day's peak, as Taipower publishes it: this year's file, the file for earlier years
    and the week it expects next. The reserve is what could still be generated over what was being used. Taipower's server
    stalls on one request and answers the next, so each file is asked for several times with a short wait."""
    held = {o.get("c"): o for o in was}.get("TWN", {})
    pct = {p[0]: p[1] for p in held.get("hist", [])}

    def table(name, tries):
        for line in csv.reader(io.StringIO(get(TAIPOWER.format(name), tries=tries, timeout=15, mark=False).decode("utf-8-sig"))):
            if len(line) >= 3 and re.fullmatch(r"\d{8}", line[0].strip()):
                yield f"{line[0][:4]}-{line[0][4:6]}-{line[0][6:8]}", line

    if len(pct) < 400:   # the file for earlier years is needed once: after that its days are already held
        try:
            pct.update({d: v for d, line in table("d006004", 3) if (v := _num(line[2])) is not None})
        except Exception as e:  # noqa: BLE001
            print("power: the file for earlier years could not be read, using what was held:", type(e).__name__, e)
    now = {d: (_num(line[2]), _num(line[1])) for d, line in table("d006002", 5)}
    now = {d: v for d, v in now.items() if v[0] is not None}
    if not now:
        raise ValueError("no day in this year's file")
    pct.update({d: v[0] for d, v in now.items()})
    at = max(now)
    row = dict(k="power", c="TWN", name="Taiwan grid", reserve_pct=now[at][0], at=at, src=SOURCES["power"], hist=[[d, pct[d]] for d in sorted(pct)][-730:])
    if now[at][1] is not None:
        row["reserve_mw"] = round(now[at][1] * 10)   # the file counts in units of ten megawatts
    try:
        row["ahead"] = [[d, v] for d, line in table("d006007", 2) if (v := _num(line[3])) is not None]
    except Exception as e:  # noqa: BLE001
        print("power: the week ahead could not be read:", type(e).__name__, e)
    return [row]


def usbr(site):
    """A reservoir's daily height from the Bureau of Reclamation: [[date, feet above sea level]]."""
    text = get(f"https://www.usbr.gov/uc/water/hydrodata/reservoir_data/{site}/csv/49.csv").decode("utf-8", "replace")
    pts = [[d, round(v, 2)] for d, x in (line.split(",")[:2] for line in text.splitlines()[1:] if "," in line) if (v := _num(x)) is not None]
    if not pts or pts[-1][0] < (date.today() - timedelta(days=30)).isoformat():
        raise ValueError("no recent day")
    return pts


def texas(lake):
    """A Texas reservoir's daily share of the water it can usefully hold, from the state's water board: [[date, percent]]."""
    text = get(f"https://www.waterdatafortexas.org/reservoirs/individual/{lake}.csv", timeout=60).decode("utf-8", "replace")
    lines = [line for line in text.splitlines() if line.strip() and not line.startswith("#")]
    names = None if lines and lines[0].startswith("date") else ["date", "water_level", "surface_area", "reservoir_storage", "conservation_storage", "percent_full"]
    pts = [[r["date"], v] for r in csv.DictReader(lines, fieldnames=names) if (v := _num(r.get("percent_full"))) is not None]
    if not pts or pts[-1][0] < (date.today() - timedelta(days=30)).isoformat():
        raise ValueError("no recent day")
    return pts


def drought(county):
    """The share of a county in drought (moderate or worse) on each weekly map of the US Drought Monitor: [[date, percent]]."""
    day = date.today()
    url = ("https://usdmdataservices.unl.edu/api/CountyStatistics/GetDroughtSeverityStatisticsByAreaPercent?aoi=" + county
           + f"&startdate=1/1/{day.year - 3}&enddate={day.month}/{day.day}/{day.year}&statisticsType=1")
    pts = sorted([r["ValidStart"], v] for r in csv.DictReader(io.StringIO(get(url).decode("utf-8-sig"))) if (v := _num(r.get("D1"))) is not None and r.get("ValidStart"))
    if not pts:
        raise ValueError("no map")
    return pts


# id: (name, what it supplies, latitude, longitude, unit, who publishes it, how to read it, how the history is thinned)
USBR, TWDB, USDM = "US Bureau of Reclamation", "Texas Water Development Board", "US Drought Monitor (National Drought Mitigation Center, USDA and NOAA)"
WATERS = {
    "mead": ("Lake Mead", "Arizona, Nevada and California (Colorado River)", 36.016, -114.737, "feet above sea level", USBR, lambda: usbr(921), 7),
    "powell": ("Lake Powell", "The Colorado River above Lake Mead", 36.937, -111.484, "feet above sea level", USBR, lambda: usbr(919), 7),
    "travis": ("Lake Travis", "Austin", 30.392, -97.907, "% of usable storage", TWDB, lambda: texas("travis"), 7),
    "drought-maricopa": ("Drought, Maricopa County", "Phoenix and Chandler", 33.35, -112.49, "% of the county in drought", USDM, lambda: drought("04013"), 1),
    "drought-travis": ("Drought, Travis County", "Austin", 30.33, -97.78, "% of the county in drought", USDM, lambda: drought("48453"), 1),
    "drought-washington-or": ("Drought, Washington County", "Hillsboro", 45.56, -123.10, "% of the county in drought", USDM, lambda: drought("41067"), 1),
    "drought-santa-clara": ("Drought, Santa Clara County", "San Jose and Santa Clara", 37.23, -121.70, "% of the county in drought", USDM, lambda: drought("06085"), 1),
    "drought-dallas": ("Drought, Dallas County", "Dallas and Richardson", 32.77, -96.78, "% of the county in drought", USDM, lambda: drought("48113"), 1),
}
# The heights at which the United States declares a shortage on the lower Colorado, which cuts Arizona's share first.
MARKS = {"mead": [[1075, "shortage, tier 1"], [1050, "tier 2"], [1025, "tier 3"]]}


def fetch_water(was):
    """Reservoirs, other water figures and power, each on its own. One that cannot be read keeps the row it had."""
    rows, failed = {"reservoir": [], "water": [], "power": []}, []
    for kind, label, fn in (("reservoir", "Taiwan's reservoirs (Water Resources Agency)", reservoirs), ("power", "Taiwan's operating reserve (Taipower)", power)):
        try:
            rows[kind] = fn(was.get(kind, []))
        except Exception as e:  # noqa: BLE001
            rows[kind] = was.get(kind, [])
            failed.append(f"{label}: {type(e).__name__} {e}" + (", kept the rows already held" if rows[kind] else ""))
    held = {o["id"]: o for o in was.get("water", [])}
    for wid, (name, serves, lat, lon, unit, src, read, step) in WATERS.items():
        try:
            pts = read()
            row = dict(k="water", id=wid, name=name, c="USA", serves=serves, lat=lat, lon=lon, value=pts[-1][1], unit=unit, at=pts[-1][0], src=src, hist=thin(pts[-1500:], step))
            if wid in MARKS:
                row["marks"] = MARKS[wid]
            rows["water"].append(row)
        except Exception as e:  # noqa: BLE001
            failed.append(f"{name}: {type(e).__name__} {e}" + (", kept the row already held" if wid in held else ""))
            if wid in held:
                rows["water"].append(held[wid])
    for kind, got in rows.items():
        print(f"water: {kind}:", " ".join(f"{o.get('id', o.get('c'))}={o.get('pct', o.get('value', o.get('reserve_pct')))}@{o['at']}" for o in got) or "none")
    return rows, failed


# ---------------------------------------------------------------- materials: US Geological Survey, UN Comtrade

# Each material: where it sits in the Survey's yearly table of every commodity (chapter, commodity, which production figure,
# which price), the customs group its trade is counted under, and what chip-making uses it for.
MATERIALS = [
    dict(id="helium", name="Helium", chapter="HELIUM AND RARE GASES", commodity="Helium", made=r"Helium Production", hs="280429",
         hs_note="customs group 280429 is every rare gas other than argon: helium, neon, krypton and xenon together",
         why="Cools wafers during processing, carries other gases and is used to find leaks in vacuum equipment. It is drawn from a few natural-gas fields and cannot be made."),
    dict(id="neon", name="Neon, krypton and xenon", chapter="HELIUM AND RARE GASES", commodity="Neon", made=r"Rare gases production.*", hs="280429", flows="helium",
         hs_note="customs group 280429 is every rare gas other than argon, so its trade is shown once, under helium; the production figures are for neon alone",
         why="Neon is the main gas in the deep-ultraviolet lasers that print most circuit patterns onto wafers; krypton and xenon are used in the same lasers and in etching."),
    dict(id="gallium", name="Gallium", chapter="GALLIUM", commodity="Gallium", made=r"Primary production", price=r"Price, average unit value of imports.*", hs="811292",
         hs_note="customs group 811292 also takes in unwrought germanium, indium, niobium and vanadium, and the scrap and powder of all of them",
         why="Made into gallium arsenide and gallium nitride, the materials of radio chips, power electronics, LEDs and lasers."),
    dict(id="germanium", name="Germanium", chapter="GERMANIUM", commodity="Germanium", made=None, price=r"Price, annual average.*Germanium metal", hs="811292", flows="gallium",
         hs_note="customs group 811292 also takes in unwrought gallium, indium, niobium and vanadium, and the scrap and powder of all of them, so its trade is shown once, under gallium",
         why="Alloyed with silicon in fast transistors, and used in fibre optics, infrared optics and the solar cells of satellites."),
    dict(id="fluorspar", name="Fluorspar", chapter="FLUORSPAR", commodity="Fluorspar", made=r"Mine production", price=r"Price.*Acid grade", hs="252922",
         hs_note="customs group 252922 is acid-grade fluorspar, the grade made into hydrofluoric acid; the production figures cover every grade",
         why="The source of fluorine: hydrofluoric acid etches and cleans wafers, and fluorine gases etch circuits and clean the chambers that films are grown in."),
    dict(id="tungsten", name="Tungsten", chapter="TUNGSTEN", commodity="Tungsten", made=r"Mine production", price=r"Price, concentrate.*", hs="8101",
         hs_note="customs group 8101 is tungsten metal and things made of it, scrap included; ores and tungsten chemicals are counted elsewhere",
         why="Fills the contacts that join transistors to the wiring above them, laid down from tungsten hexafluoride gas."),
    dict(id="palladium", name="Palladium", chapter="PLATINUM-GROUP METALS", commodity="Palladium", made=r"Mine production: Palladium", price=r"Price.*Palladium", hs="711021",
         hs_note="customs group 711021 is palladium unwrought or as powder",
         why="Coats the bonding wire and lead frames of chip packages, and goes into some ceramic capacitors."),
    dict(id="quartz", name="High-purity quartz", chapter="QUARTZ (High-purity and Industrial Cultured CRYSTAL)", commodity="", made=None, hs="250610",
         hs_note="customs group 250610 is all quartz other than natural sands, of which high-purity quartz is a small part",
         why="Made into the crucibles that silicon crystals are grown in and the quartz parts inside chip-making furnaces. The purest deposits known are at Spruce Pine, North Carolina."),
    dict(id="silicon", name="Silicon metal", chapter="SILICON", commodity="Silicon", made=r"Silicon metal", price=r"Price.*Silicon metal", hs="280469",
         hs_note="customs group 280469 is silicon under 99.99% pure; purer silicon (polysilicon) is 280461",
         why="The raw material of polysilicon, which is purified and grown into the crystals that wafers are cut from."),
    dict(id="tantalum", name="Tantalum", chapter="TANTALUM", commodity="Tantalum", made=r"Mine production", price=r"Price, tantalite.*", hs="810320",
         hs_note="customs group 810320 is unwrought tantalum and tantalum powder",
         why="Lines the copper wiring inside chips as a barrier, and makes tantalum capacitors."),
    dict(id="cobalt", name="Cobalt", chapter="COBALT", commodity="Cobalt", made=r"Mine production", price=r"Price.*U\.S\. spot, cathode", hs="810520",
         hs_note="customs group 810520 is unwrought cobalt, cobalt powder and the half-refined products they are made from; most of it goes into batteries",
         why="Lines and caps the copper wiring of advanced chips and forms some of their smallest contacts. Most cobalt goes into batteries."),
    dict(id="rare-earths", name="Rare earths", chapter="RARE EARTHS", commodity="Rare Earths", made=r"Mine production", price=r"Price.*Neodymium-praseodymium.*", hs="2846",
         hs_note="customs group 2846 is the compounds of rare-earth metals, the form most are traded in; the metals themselves are 280530",
         why="Cerium oxide polishes wafers flat, yttrium oxide coats the insides of etching chambers, and rare-earth magnets drive the motors of chip-making machines."),
]
USGS_ITEM = "696a75d5d4be0228872d3bf8"   # the 2026 release, used if the catalogue search finds nothing newer
# The Survey's name for a country -> the three-letter code the map uses
USGS_NAMES = {
    "Afghanistan": "AFG", "Algeria": "DZA", "Angola": "AGO", "Argentina": "ARG", "Armenia": "ARM", "Australia": "AUS", "Austria": "AUT", "Azerbaijan": "AZE", "Bahrain": "BHR",
    "Belarus": "BLR", "Belgium": "BEL", "Bhutan": "BTN", "Bolivia": "BOL", "Botswana": "BWA", "Brazil": "BRA", "Bulgaria": "BGR", "Burma": "MMR", "Burundi": "BDI", "Cameroon": "CMR",
    "Canada": "CAN", "Chile": "CHL", "China": "CHN", "Colombia": "COL", "Congo (Kinshasa)": "COD", "Cuba": "CUB", "Cyprus": "CYP", "Czechia": "CZE", "Côte d’Ivoire": "CIV",
    "Denmark": "DNK", "Ecuador": "ECU", "Egypt": "EGY", "Estonia": "EST", "Ethiopia": "ETH", "Finland": "FIN", "France": "FRA", "Gabon": "GAB", "Georgia": "GEO", "Germany": "DEU",
    "Ghana": "GHA", "Greece": "GRC", "Greenland": "GRL", "Guatemala": "GTM", "Guinea": "GIN", "Hungary": "HUN", "Iceland": "ISL", "India": "IND", "Indonesia": "IDN", "Iran": "IRN",
    "Ireland": "IRL", "Israel": "ISR", "Italy": "ITA", "Jamaica": "JAM", "Japan": "JPN", "Jordan": "JOR", "Kazakhstan": "KAZ", "Kenya": "KEN", "Korea, North": "PRK",
    "Korea, Republic of": "KOR", "Kuwait": "KWT", "Kyrgyzstan": "KGZ", "Laos": "LAO", "Latvia": "LVA", "Lesotho": "LSO", "Lithuania": "LTU", "Madagascar": "MDG", "Malaysia": "MYS",
    "Mali": "MLI", "Mauritania": "MRT", "Mexico": "MEX", "Mongolia": "MNG", "Morocco": "MAR", "Mozambique": "MOZ", "Namibia": "NAM", "Netherlands": "NLD", "New Caledonia": "NCL",
    "New Zealand": "NZL", "Nigeria": "NGA", "Norway": "NOR", "Oman": "OMN", "Pakistan": "PAK", "Papua New Guinea": "PNG", "Peru": "PER", "Philippines": "PHL", "Poland": "POL",
    "Portugal": "PRT", "Qatar": "QAT", "Russia": "RUS", "Rwanda": "RWA", "Saudi Arabia": "SAU", "Senegal": "SEN", "Serbia": "SRB", "Sierra Leone": "SLE", "Slovakia": "SVK",
    "South Africa": "ZAF", "Spain": "ESP", "Sri Lanka": "LKA", "Sweden": "SWE", "Syria": "SYR", "Tajikistan": "TJK", "Tanzania": "TZA", "Thailand": "THA", "Togo": "TGO",
    "Trinidad and Tobago": "TTO", "Tunisia": "TUN", "Turkey": "TUR", "Turkmenistan": "TKM", "Uganda": "UGA", "Ukraine": "UKR", "United Arab Emirates": "ARE", "United Kingdom": "GBR",
    "United States": "USA", "Uzbekistan": "UZB", "Venezuela": "VEN", "Vietnam": "VNM", "Zambia": "ZMB", "Zimbabwe": "ZWE"}
# Countries the globe's other files do not place: code: (name shown, latitude, longitude)
MORE_WHERE = {
    "QAT": ("Qatar", 25.3, 51.2), "RUS": ("Russia", 60.0, 90.0), "DZA": ("Algeria", 28.0, 2.6), "UKR": ("Ukraine", 49.0, 31.4), "KAZ": ("Kazakhstan", 48.0, 67.0),
    "MNG": ("Mongolia", 46.9, 103.8), "COD": ("DR Congo", -2.9, 23.7), "RWA": ("Rwanda", -2.0, 29.9), "NGA": ("Nigeria", 9.6, 8.1), "ZWE": ("Zimbabwe", -19.0, 29.9),
    "BOL": ("Bolivia", -16.7, -64.7), "MMR": ("Myanmar", 21.0, 96.5), "MDG": ("Madagascar", -19.4, 46.7), "CUB": ("Cuba", 21.6, -79.0), "PNG": ("Papua New Guinea", -6.5, 145.0),
    "BTN": ("Bhutan", 27.4, 90.4), "IRN": ("Iran", 32.6, 54.3), "PAK": ("Pakistan", 29.9, 69.3), "TJK": ("Tajikistan", 38.5, 71.0), "ETH": ("Ethiopia", 8.6, 39.6),
    "MOZ": ("Mozambique", -17.3, 35.5), "BDI": ("Burundi", -3.4, 29.9), "GRL": ("Greenland", 72.0, -40.0), "TZA": ("Tanzania", -6.3, 34.8), "PRK": ("North Korea", 40.2, 127.2),
    "UZB": ("Uzbekistan", 41.8, 63.1), "PER": ("Peru", -9.2, -75.0), "ARG": ("Argentina", -35.4, -65.2), "ZMB": ("Zambia", -13.5, 27.8), "LAO": ("Laos", 18.5, 103.8),
    "NAM": ("Namibia", -22.1, 17.2), "BGR": ("Bulgaria", 42.8, 25.2), "OMN": ("Oman", 20.6, 56.1), "KWT": ("Kuwait", 29.3, 47.6), "BHR": ("Bahrain", 26.0, 50.5),
    "EGY": ("Egypt", 26.6, 29.8), "TUN": ("Tunisia", 34.1, 9.6), "GEO": ("Georgia", 42.2, 43.5), "ARM": ("Armenia", 40.3, 44.9), "KGZ": ("Kyrgyzstan", 41.5, 74.5),
    "SRB": ("Serbia", 44.2, 20.8), "LKA": ("Sri Lanka", 7.6, 80.7), "NCL": ("New Caledonia", -21.3, 165.7), "GHA": ("Ghana", 7.9, -1.2), "TTO": ("Trinidad and Tobago", 10.5, -61.3),
    "BLR": ("Belarus", 53.5, 28.0), "UGA": ("Uganda", 1.3, 32.4), "SLE": ("Sierra Leone", 8.5, -11.8), "GAB": ("Gabon", -0.6, 11.8), "CIV": ("Côte d'Ivoire", 7.6, -5.6),
    "SEN": ("Senegal", 14.4, -14.5), "VEN": ("Venezuela", 7.1, -66.2), "ECU": ("Ecuador", -1.4, -78.4), "GTM": ("Guatemala", 15.7, -90.3), "JAM": ("Jamaica", 18.1, -77.3),
    "JOR": ("Jordan", 31.3, 36.8), "BWA": ("Botswana", -22.2, 23.8), "LSO": ("Lesotho", -29.6, 28.2), "AGO": ("Angola", -12.3, 17.5), "CMR": ("Cameroon", 5.7, 12.7),
    "GIN": ("Guinea", 10.4, -10.9), "MLI": ("Mali", 17.3, -3.5), "MRT": ("Mauritania", 20.3, -10.3), "TGO": ("Togo", 8.5, 1.0), "AZE": ("Azerbaijan", 40.3, 47.7),
    "TKM": ("Turkmenistan", 39.1, 59.4), "AFG": ("Afghanistan", 33.8, 66.0), "SYR": ("Syria", 35.0, 38.5), "KEN": ("Kenya", 0.5, 37.9), "CYP": ("Cyprus", 35.0, 33.2),
    "BHS": ("Bahamas", 24.7, -78.0), "BIH": ("Bosnia and Herzegovina", 44.2, 17.8), "BRN": ("Brunei", 4.5, 114.7), "COG": ("Congo", -0.7, 15.2), "MAC": ("Macao", 22.17, 113.55),
    "MKD": ("North Macedonia", 41.6, 21.7), "HRV": ("Croatia", 45.1, 15.2), "ALB": ("Albania", 41.1, 20.1), "MDA": ("Moldova", 47.2, 28.5), "MNE": ("Montenegro", 42.7, 19.3),
    "MLT": ("Malta", 35.9, 14.4), "DOM": ("Dominican Republic", 18.9, -70.5), "PAN": ("Panama", 8.5, -80.1), "HND": ("Honduras", 14.8, -86.6), "NIC": ("Nicaragua", 12.9, -85.0),
    "SLV": ("El Salvador", 13.7, -88.9), "URY": ("Uruguay", -32.8, -56.0), "PRY": ("Paraguay", -23.2, -58.4), "GUY": ("Guyana", 4.8, -58.9), "SUR": ("Suriname", 4.1, -55.9),
    "BGD": ("Bangladesh", 23.7, 90.3), "NPL": ("Nepal", 28.2, 84.0), "KHM": ("Cambodia", 12.6, 104.9), "LBN": ("Lebanon", 33.9, 35.9), "IRQ": ("Iraq", 33.0, 43.8),
    "LBY": ("Libya", 27.0, 17.0), "SDN": ("Sudan", 15.6, 30.0), "NER": ("Niger", 17.4, 9.4), "BFA": ("Burkina Faso", 12.3, -1.7), "LBR": ("Liberia", 6.4, -9.4),
    "MWI": ("Malawi", -13.2, 34.3), "SWZ": ("Eswatini", -26.5, 31.5), "MUS": ("Mauritius", -20.3, 57.6), "FJI": ("Fiji", -17.8, 178.0)}
WHERE = {**MORE_WHERE, **fetch_eye.WHERE}


def _tidy(v):
    return int(v) if float(v).is_integer() else round(v, 3)


def usgs_table():
    """The newest 'Mineral Commodity Summaries <year> Data Release' in the Survey's catalogue and its one table of every
    commodity -> (year of the release, how the Survey asks to be cited, rows)."""
    this = date.today().year
    found = None
    for y in (this + 1, this, this - 1):
        title = f"Mineral Commodity Summaries {y} Data Release"
        try:
            items = json.loads(get("https://www.sciencebase.gov/catalog/items?format=json&max=20&fields=title,files,citation&q=" + urllib.parse.quote(title)))["items"]
        except Exception as e:  # noqa: BLE001
            print("materials: the catalogue search failed:", type(e).__name__, e)
            break
        for it in items:
            f = next((f for f in it.get("files") or [] if f.get("name") == f"MCS{y}_Commodities_Data.csv"), None)
            if it.get("title", "").strip().lower() == title.lower() and f:
                found = (y, it.get("citation") or title, f["url"])
        if found:
            break
    if not found:
        it = json.loads(get(f"https://www.sciencebase.gov/catalog/item/{USGS_ITEM}?format=json"))
        f = next(f for f in it["files"] if re.fullmatch(r"MCS\d{4}_Commodities_Data\.csv", f["name"]))
        found = (int(f["name"][3:7]), it.get("citation") or it["title"], f["url"])
    raw = get(found[2], timeout=90)
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252")   # how the 2026 table is written
    rows = list(csv.DictReader(io.StringIO(text)))
    if len(rows) < 1000 or "Statistics_detail" not in rows[0]:
        raise ValueError(f"the table is not as expected ({len(rows)} rows)")
    return found[0], re.sub(r"\s+", " ", found[1]).strip(), rows


def material_rows(release, cite, table, was):
    """One row for each material: every producing country's share of the newest year in the Survey's table, the three largest
    added together, and the yearly price where the Survey prints one. A material the Survey gives no world table for has no shares."""
    held, out, unknown = {o["id"]: o for o in was}, [], set()
    for m in MATERIALS:
        row = dict(k="material", id=m["id"], name=m["name"], why=m["why"], hs=m["hs"], hs_note=m["hs_note"])
        if m.get("flows"):
            row["flows"] = m["flows"]
        mine = [r for r in table if r["MCS chapter"] == m["chapter"]]
        made = [r for r in mine if m["made"] and r["Section"].startswith("World") and r["Statistics"] == "Production" and r["Commodity"].strip() == m["commodity"]
                and re.fullmatch(m["made"] + r"(\s*[:,]\s*rounded)?", r["Statistics_detail"].strip())]
        years = sorted({r["Year"] for r in made if re.fullmatch(r"\d{4}", r["Year"])})
        if years:
            year = years[-1]
            rows = [r for r in made if r["Year"] == year]
            parts = [(r["Country"].strip(), _num(r["Value"])) for r in rows if r["Country"].strip() != "World total"]
            parts = [(c, v) for c, v in parts if v]
            total = sum(v for _, v in parts)
            world = next((r for r in rows if r["Country"].strip() == "World total"), None)
            if total and len(parts) >= 2:
                shares = []
                for c, v in sorted(parts, key=lambda p: (p[0] == "Other countries", -p[1])):
                    code = "OTH" if c == "Other countries" else USGS_NAMES.get(c, "")
                    if not code:
                        unknown.add(c)
                    shares.append(dict(c=code, name="Other countries" if code == "OTH" else WHERE.get(code, (c,))[0], share=round(100 * v / total, 1)))
                row.update(y=int(year), producers=shares, unit=rows[0]["Unit"].strip(), total=_tidy(total))
                named = [s["share"] for s in shares if s["c"] != "OTH"]
                if len(named) >= 3:
                    row["top3"] = round(sum(sorted(named, reverse=True)[:3]), 1)
                notes = []
                if world is not None and "stimated" in world["Notes"]:
                    notes.append(f"{year} is the Survey's estimate")
                hidden = [r["Country"].strip() for r in rows if r["Value"].strip() == "W"]
                if hidden:
                    notes.append("the Survey withholds the figure for " + " and ".join(hidden) + ", which is left out of the shares")
                if len(named) < 3:
                    notes.append("the Survey names too few countries for a three-largest share")
                if notes:
                    row["note"] = "; ".join(notes)
        elif m["made"] is None:
            row["note"] = "the Survey publishes no table of world production for this material"
        if m.get("price"):
            cost = [r for r in mine if r["Statistics"] == "Price" and re.fullmatch(m["price"], r["Statistics_detail"].strip())]
            pts = sorted([int(r["Year"]), _tidy(v)] for r in cost if re.fullmatch(r"\d{4}", r["Year"]) and (v := _num(r["Value"])) is not None)
            if len(pts) >= 2:
                # a material's earlier years come from earlier releases: keep what the file already holds and let the newest release overwrite
                before = {p[0]: p[1] for p in held.get(m["id"], {}).get("price", {}).get("pts", [])} if held.get(m["id"], {}).get("price", {}).get("what") == cost[0]["Statistics_detail"].strip() else {}
                before.update(dict(pts))
                row["price"] = dict(unit=cost[0]["Unit"].strip(), what=cost[0]["Statistics_detail"].strip(), pts=[[y, before[y]] for y in sorted(before)])
                said = re.sub(r"^Estimated\.\s*(--\s*)?", "", max(cost, key=lambda r: r["Year"])["Notes"].strip())   # where the Survey says the price comes from
                if said:
                    row["price"]["note"] = said[:300]
        row["src"] = f"US Geological Survey, Mineral Commodity Summaries {release} data release" + (f", {link.group(0)}" if (link := re.search(r"https://doi\.org/[^\s,;]+[^\s,;.]", cite)) else "")
        out.append(row)
    for c in sorted(unknown):
        print("materials: no code for the Survey's country name", repr(c))
    if sum(1 for r in out if r.get("producers")) < 5:
        raise ValueError("fewer than five materials were found in the table")
    return out


IMPORTERS = ["TWN", "KOR", "JPN", "CHN", "USA", "SGP", "MYS", "DEU", "NLD", "IRL", "ISR"]
TRADE = ("https://comtradeapi.un.org/public/v1/preview/C/A/HS?reporterCode={codes}&period={year}&cmdCode={hs}&flowCode=M")
SUPPLIERS = 8   # a country's largest suppliers kept for one material and year, and never one under a hundredth of its imports
ENOUGH = 4      # importers that must have reported a year before it is shown


def partner_codes():
    """The UN's number for each country -> its three-letter code. The UN lists Taiwan as 490, 'Other Asia, not elsewhere specified'."""
    out = {n: iso for n, iso in fetch.PLACES.items()} | {n: iso for iso, n in fetch_eye.REPORTER.items()}
    try:
        for r in json.loads(get("https://comtradeapi.un.org/files/v1/app/reference/partnerAreas.json"))["results"]:
            iso = str(r.get("PartnerCodeIsoAlpha3") or "").strip()
            if re.fullmatch(r"[A-Z]{3}", iso) and not r.get("isGroup") and "(..." not in str(r.get("text", "")) and iso not in ("SUN", "SCG"):
                out.setdefault(int(r["id"]), iso)
    except Exception as e:  # noqa: BLE001
        print("materials: the UN's list of countries could not be read, so only the countries the map already knows are kept:", type(e).__name__, e)
    out[490] = "TWN"
    return out


def flows_from(raw, mid, hs, year, codes):
    """One answer from Comtrade -> mflow rows: for each importer its total (o="WLD") and its main suppliers, $bn."""
    by = {}
    for r in raw:
        if r.get("partner2Code", 0) not in (0, None) or r.get("motCode", 0) not in (0, None) or r.get("customsCode", "C00") != "C00":
            continue
        if r.get("flowCode", "M") != "M" or str(r.get("cmdCode", hs)) != hs or str(r.get("period", year)) != str(year):
            continue
        d, v = codes.get(r.get("reporterCode")), r.get("primaryValue")
        o = "WLD" if r.get("partnerCode") == 0 else codes.get(r.get("partnerCode"))
        if d in IMPORTERS and o and o != d and isinstance(v, (int, float)) and v > 0:
            by.setdefault(d, {})[o] = max(by.get(d, {}).get(o, 0), v)
    out = []
    for d in IMPORTERS:
        got = by.get(d, {})
        total = got.pop("WLD", None) or sum(got.values())
        if not total:
            continue
        out.append(dict(k="mflow", id=mid, y=year, o="WLD", d=d, v=round(total / 1e9, 4)))   # 0.0 for an importer that reported next to nothing: it has still reported
        for o, v in sorted(got.items(), key=lambda x: -x[1])[:SUPPLIERS]:
            if v >= 0.01 * total and round(v / 1e9, 4) > 0:
                out.append(dict(k="mflow", id=mid, y=year, o=o, d=d, v=round(v / 1e9, 4)))
    return out


def flows_plan(held, asked, this, today, turn):
    """(material, year) pairs to ask Comtrade for, the most useful first. held is {(material, year): importers with a figure}
    and asked {"material:year": the day it was last asked}.

    Never asked: the three years before this one, newest first (a year's figures start to arrive the spring after it ends), and
    the year before those for a material whose newest year too few importers have reported, so that three years can still be
    shown. Asked a week or more ago and still short of an importer: the two newest years. And one pair a run in turn, so that
    revisions reach the file in the end."""
    ids = [m["id"] for m in MATERIALS if not m.get("flows")]
    days = lambda k: (date.fromisoformat(today) - date.fromisoformat(asked[k])).days if k in asked else None  # noqa: E731
    new = [(i, y) for y in (this - 1, this - 2, this - 3) for i in ids if f"{i}:{y}" not in asked]
    new += [(i, this - 4) for i in ids if f"{i}:{this - 4}" not in asked and f"{i}:{this - 1}" in asked and len(held.get((i, this - 1), ())) < ENOUGH]
    late = [(i, y) for y in (this - 1, this - 2) for i in ids if (days(f"{i}:{y}") or 0) >= 7 and len(held.get((i, y), ())) < len(IMPORTERS)]
    every = [(i, y) for i in ids for y in (this - 1, this - 2, this - 3)]
    again = [every[turn % len(every)]] if every else []
    return fetch_eye._unique(new + late + again)


def fetch_flows(was, asked, budget):
    """What the file already holds is kept and only the pairs in the plan above are asked for, slowly, because the free service
    is rationed. Asking stops when the time allowed runs out; the next run carries on from there."""
    have = {}
    for o in was:
        have.setdefault((o["id"], o["y"]), []).append(o)
    hs = {m["id"]: m["hs"] for m in MATERIALS}
    this, began, clock, failed, codes, left, row = date.today().year, time.monotonic(), {"at": time.monotonic(), "n": 0}, [], None, 0, 0
    asked = dict(asked)
    numbers = {iso: n for n, iso in fetch.PLACES.items()} | fetch_eye.REPORTER

    def ask(mid, year, who):
        time.sleep(max(0.0, fetch_eye.GAP - (time.monotonic() - clock["at"])))
        clock["n"] += 1
        try:
            raw = json.loads(fetch.get(TRADE.format(codes=",".join(str(numbers[c]) for c in who), year=year, hs=hs[mid]), ASK, tries=1, timeout=90)).get("data") or []
        finally:
            clock["at"] = time.monotonic()
        if len(raw) >= fetch_eye.CAP and len(who) > 1:  # the answer was cut off, so ask for half the countries at a time
            return ask(mid, year, who[:len(who) // 2]) + ask(mid, year, who[len(who) // 2:])
        return raw

    todo = flows_plan({k: {r["d"] for r in v} for k, v in have.items()}, asked, this, TODAY, date.today().toordinal())
    if todo:
        print(f"flows: {len(todo)} to ask for:", " ".join(f"{i}:{y}" for i, y in todo))
        codes = partner_codes()
    for mid, year in todo:
        if time.monotonic() - began > budget or row >= 3:
            left += 1
            continue
        try:
            raw = ask(mid, year, IMPORTERS)
            got = flows_from(raw, mid, hs[mid], year, codes)
            asked[f"{mid}:{year}"] = TODAY
            if got:
                have[(mid, year)] = got
            print(f"flows: {mid} {year}: {len({r['d'] for r in got})} importers, {len(got)} rows kept of {len(raw)}")
            row = 0
        except Exception as e:  # noqa: BLE001
            failed.append(f"{mid} {year}: {type(e).__name__} {e}" + (", kept what was held" if (mid, year) in have else ""))
            row += 1
            if isinstance(e, urllib.error.HTTPError) and e.code == 429:
                time.sleep(60)
    if left:
        failed.append(("three requests in a row failed, so asking stopped" if row >= 3 else "ran out of time") + f" with {left} not asked for; the next run asks for them")
    rows = []
    for mid in hs:   # the three newest years that enough importers have reported
        for year in sorted({y for (i, y) in have if i == mid and len({r["d"] for r in have[(i, y)]}) >= ENOUGH}, reverse=True)[:3][::-1]:
            rows += have[(mid, year)]
    print(f"flows: asked {clock['n']} times in {time.monotonic() - began:.0f} seconds, {len(rows)} rows")
    return rows, {k: v for k, v in asked.items() if int(k.rsplit(":", 1)[1]) >= this - 5}, failed


def fetch_materials(was, asked, budget):
    rows, failed = {}, []
    try:
        release, cite, table = usgs_table()
        rows["material"] = material_rows(release, cite, table, was.get("material", []))
        for r in rows["material"]:
            print(f"materials: {r['id']}: {r.get('y', '-')}", " ".join(f"{p['c'] or p['name']}:{p['share']}" for p in r.get("producers", [])[:4]), f"top3={r.get('top3', '-')}",
                  f"price {len(r['price']['pts'])} years" if r.get("price") else "no price")
    except Exception as e:  # noqa: BLE001
        rows["material"] = was.get("material", [])
        failed.append(f"US Geological Survey: {type(e).__name__} {e}" + (", kept the rows already held" if rows["material"] else ""))
    try:
        rows["mflow"], asked, bad = fetch_flows(was.get("mflow", []), asked, budget)
        failed += [f"UN Comtrade: {b}" for b in bad]
    except Exception as e:  # noqa: BLE001
        rows["mflow"] = was.get("mflow", [])
        failed.append(f"UN Comtrade: {type(e).__name__} {e}" + (", kept the rows already held" if rows["mflow"] else ""))
    return rows, failed, asked


# ---------------------------------------------------------------- sea lanes, single points of failure and export controls

# Compiled from public record. Each is a place where a closure or an accident would stop something chip-making needs.
EIA = "https://www.eia.gov/international/analysis/special-topics/World_Oil_Transit_Chokepoints"
CHOKES = [
    dict(id="taiwan-strait", name="Taiwan Strait", lat=24.5, lon=119.6, src="https://en.wikipedia.org/wiki/Taiwan_Strait",
         why="The sea lane between Taiwan and mainland China, one of the world's busiest, on the route between north-east Asia's ports and south-east Asia, the Middle East and Europe. Most of the world's most advanced chips are made on its eastern shore."),
    dict(id="luzon-strait", name="Luzon Strait", lat=20.5, lon=121.5, src="https://en.wikipedia.org/wiki/Luzon_Strait",
         why="The passage between Taiwan and the Philippines that ships take to stay out of the Taiwan Strait, and the path of many of the undersea cables that join east and south-east Asia to each other and to North America. Earthquakes here in December 2006 cut several of them at once."),
    dict(id="malacca", name="Strait of Malacca", lat=2.5, lon=101.4, src=EIA,
         why="The shortest sea route between the Indian Ocean and east Asia, past Singapore and Malaysia's chip assembly and test plants. Oil and gas for Taiwan, South Korea and Japan come through it."),
    dict(id="hormuz", name="Strait of Hormuz", lat=26.6, lon=56.3, src=EIA,
         why="The only way out of the Gulf by sea. Qatar, one of the two largest producers of helium, ships it out through this strait, and about a fifth of the world's oil and much of its liquefied natural gas pass through it too."),
    dict(id="bab-el-mandeb", name="Bab el-Mandeb", lat=12.6, lon=43.4, src=EIA,
         why="The southern gate of the Red Sea, on the sea route between Asia and Europe. Attacks on ships here from late 2023 sent much of that traffic round Africa instead."),
    dict(id="suez", name="Suez Canal", lat=30.5, lon=32.35, src=EIA,
         why="The canal between the Red Sea and the Mediterranean, the short sea route between Asia and Europe. A grounded container ship closed it for six days in March 2021."),
    dict(id="panama", name="Panama Canal", lat=9.12, lon=-79.75, src="https://pancanal.com/en/",
         why="The short sea route between east Asia and the east coast of the United States. It runs on fresh water from Gatun Lake, and drought in 2023 and 2024 cut the number of ships let through each day."),
    dict(id="spruce-pine", name="Spruce Pine quartz mines", lat=35.915, lon=-82.065, src="https://en.wikipedia.org/wiki/Spruce_Pine,_North_Carolina",
         why="Two companies mine here most of the world's supply of the very pure quartz used for the crucibles that silicon crystals are grown in. Hurricane Helene stopped the mines in September 2024."),
    dict(id="asml-veldhoven", name="Veldhoven, the Netherlands", lat=51.405, lon=5.415, src="https://www.asml.com/en/products/euv-lithography-systems",
         why="ASML, based here, is the only maker of the extreme-ultraviolet lithography machines that print the most advanced chips."),
]
METI, MOFCOM, NL = "https://www.meti.go.jp/english/", "https://www.mofcom.gov.cn/", "https://www.government.nl/"
# Compiled from public record; check the source before relying on a date. date is the day a measure took effect, or the day it was announced where the text says so.
CONTROLS = [
    dict(date="2019-07-04", end="2023-03-23", c="JPN", material="hydrogen fluoride, photoresist, fluorinated polyimide", src=METI,
         what="Japan's Ministry of Economy, Trade and Industry began to require a licence for each shipment to South Korea of hydrogen fluoride, photoresist and fluorinated polyimide (announced 1 July 2019). The requirement was lifted in March 2023."),
    dict(date="2022-10-07", c="USA", material="chip-making equipment", src="https://www.federalregister.gov/documents/2022/10/13/2022-21658/implementation-of-additional-export-controls-certain-advanced-computing-and-semiconductor",
         what="The US Bureau of Industry and Security restricted the export to China of equipment for making advanced logic and memory chips, of advanced computing chips, and of work by US persons in support of such plants (interim final rule, 87 FR 62186)."),
    dict(date="2023-07-23", c="JPN", material="chip-making equipment", src=METI,
         what="Japan's Ministry of Economy, Trade and Industry added 23 kinds of advanced chip-making equipment to the goods that need an export licence (ordinance issued 23 May 2023)."),
    dict(date="2023-08-01", c="CHN", material="gallium, germanium", ids=["gallium", "germanium"], src=MOFCOM,
         what="China's Ministry of Commerce and customs administration began to require an export licence for gallium and germanium and their compounds (Announcement No. 23 of 2023, issued 3 July 2023)."),
    dict(date="2023-09-01", c="NLD", material="chip-making equipment", src=NL,
         what="The Netherlands began to require an export licence for advanced chip-making equipment, among it the most advanced deep-ultraviolet immersion lithography machines (regulation published 30 June 2023)."),
    dict(date="2023-11-17", c="USA", material="chip-making equipment", src="https://www.federalregister.gov/documents/2023/10/25/2023-23049/export-controls-on-semiconductor-manufacturing-items",
         what="The US Bureau of Industry and Security widened the 2022 controls to more kinds of chip-making equipment and to more countries (Export Controls on Semiconductor Manufacturing Items, 88 FR 73424, published 25 October 2023)."),
    dict(date="2024-09-07", c="NLD", material="chip-making equipment",
         src="https://www.government.nl/latest/news/2024/09/06/the-netherlands-expands-export-control-measure-advanced-semiconductor-manufacturing-equipment",
         what="The Netherlands extended its licence requirement to older deep-ultraviolet immersion lithography machines (announced 6 September 2024)."),
    dict(date="2024-12-02", c="USA", material="chip-making equipment", src="https://www.federalregister.gov/documents/2024/12/05/2024-28270/foreign-produced-direct-product-rule-additions-and-refinements-to-controls-for-advanced-computing",
         what="The US Bureau of Industry and Security added controls on further chip-making equipment, on high-bandwidth memory and on software for making chips, extended them to equipment made abroad with US technology, and added about 140 companies, most of them Chinese, to its Entity List (89 FR 96790 and 89 FR 96830)."),
    dict(date="2024-12-03", c="CHN", material="gallium, germanium, antimony", ids=["gallium", "germanium"], src=MOFCOM,
         what="China's Ministry of Commerce banned the export to the United States of gallium, germanium, antimony and superhard materials (Announcement No. 46 of 2024). In November 2025 it suspended the ban until 27 November 2026; check the source for what holds now."),
    dict(date="2025-02-04", c="CHN", material="tungsten, tellurium, bismuth, molybdenum, indium", ids=["tungsten"], src=MOFCOM,
         what="China's Ministry of Commerce and customs administration began to require an export licence for tungsten, tellurium, bismuth, molybdenum and indium products (Announcement No. 10 of 2025)."),
    dict(date="2025-04-04", c="CHN", material="rare earths", ids=["rare-earths"], src=MOFCOM,
         what="China's Ministry of Commerce and customs administration began to require an export licence for seven medium and heavy rare earths: samarium, gadolinium, terbium, dysprosium, lutetium, scandium and yttrium (Announcement No. 18 of 2025)."),
    dict(date="2025-10-09", c="CHN", material="rare earths", ids=["rare-earths"], src=MOFCOM,
         what="China's Ministry of Commerce announced, on this day, wider export controls: on more rare earths, on the technology for processing them and on goods made abroad that contain them. In November 2025 it suspended them until 10 November 2026; check the source for what holds now."),
]


def fetch_static():
    return {"choke": [dict(k="choke", **c) for c in CHOKES], "control": [dict(k="control", **c) for c in sorted(CONTROLS, key=lambda c: c["date"])]}, []


# ---------------------------------------------------------------- run

SOURCES = {
    "cam": "Land Transport Authority of Singapore (data.gov.sg); Freeway Bureau, Taiwan; California Department of Transportation; Oregon Department of Transportation (TripCheck); "
           "City of Austin; Transport Department, Hong Kong",
    "reservoir": "Water Resources Agency, Taiwan",
    "water": "US Bureau of Reclamation; Texas Water Development Board; US Drought Monitor",
    "power": "Taiwan Power Company (Taipower)",
    "material": "US Geological Survey, Mineral Commodity Summaries",
    "mflow": "UN Comtrade",
    "choke": "compiled from public record",
    "control": "compiled from public record",
}
NOTE = (
    "cam rows: public traffic cameras near chip plants, headquarters and gateways. kind img is a still to ask for again every minute or so, mjpeg a moving picture an <img> shows, page a "
    "link and nothing more; live=sg means the picture's address changes, so ask https://api.data.gov.sg/v1/transport/traffic-images for the camera's current one; check=1 means nothing here "
    "could confirm that the picture plays (Taiwan's Freeway Bureau does not answer from outside Taiwan, and its list is the Internet Archive's copy of the date in listed); hls, where "
    "present, is the same camera as video. Every other still answered with a fresh picture when its publisher was last read, and failed names any publisher that could not be read "
    "today. Cameras: Land Transport Authority of Singapore through data.gov.sg; Freeway "
    "Bureau, Taiwan; California Department of Transportation; Oregon Department of Transportation (TripCheck); City of Austin; Transport Department, Hong Kong. "
    "reservoir rows: water stored as a percentage of what the reservoir can usefully hold, with the amount in millions of cubic metres and the level in metres, from the table of reservoir "
    "conditions on the site of Taiwan's Water Resources Agency (https://www.wra.gov.tw/ReservoirWarningTable.aspx?n=46046), which the agency marks as automatic readings not fully checked "
    "by hand; the table holds one reading, so hist gains one point a run; serves names the city or county, and positions are to about a hundredth of a degree. water rows: Lake Mead and Lake Powell in feet above sea level (US Bureau of Reclamation), with the "
    "heights at which a shortage is declared in marks; Lake Travis as a percentage of usable storage (Texas Water Development Board); and the share of a county in moderate drought or "
    "worse (US Drought Monitor: National Drought Mitigation Center, USDA and NOAA). power rows: Taiwan's operating reserve at each day's peak as a percentage of the load and in megawatts, "
    "with the week Taipower expects next in ahead; Taipower calls supply tight under 10% and gives a warning under 6%. zh, where present, is a name in Chinese. "
    "material rows: each country's share of world production in year y from the US Geological Survey's Mineral Commodity Summaries data release, the three largest named countries added "
    "in top3, c=OTH for the countries the Survey does not name, and price as the Survey prints it, which is often quoted from a trade publication it names; hs is the customs group the "
    "trade rows use and hs_note says where that group is wider than the material; flows names the material whose trade rows also stand for this one. mflow rows: imports of that customs "
    "group in year y by Taiwan, South Korea, Japan, China, the United States, Singapore, Malaysia, Germany, the Netherlands, Ireland and Israel, $bn, as the importer reports them to UN "
    "Comtrade: o=WLD is the total from all origins (0 is under $50,000), then up to eight of its largest suppliers; an importer missing from a year had not reported it when the file was "
    "made; places gives a name and a point for each country code. "
    "choke and control rows: compiled from public record; check the source before relying on a date. src is the issuing body's own notice where its address is known and otherwise the "
    "body's home page; end, where present, is the day a control was lifted. c on a row is the country it is in, or the country that issued it.")


ORDER = ["cam", "reservoir", "water", "power", "material", "mflow", "choke", "control"]


def save(path, rows, failed, asked):
    """Writes the file as it stands. Called after every part, so that a run cut short keeps what it had got."""
    body = [o for k in ORDER for o in rows.get(k, [])]
    if not body:
        return
    used = {o.get("c") for o in body} | {o["o"] for o in rows.get("mflow", [])} | {o["d"] for o in rows.get("mflow", [])}   # every country code a row carries
    used = (used | {p["c"] for o in rows.get("material", []) for p in o.get("producers", [])}) - {"WLD", "OTH", "", None}
    places = {c: dict(name=WHERE[c][0], lat=WHERE[c][1], lon=WHERE[c][2]) for c in sorted(used) if c in WHERE}
    if used - set(WHERE):
        print("risk: no point for", " ".join(sorted(used - set(WHERE))))
    fetch.write(path, [dict(k="info", asof=TODAY, failed=failed, sources=SOURCES, unit_mflow="$bn a year", places=places, asked=asked, note=NOTE)] + body)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="docs/data")
    ap.add_argument("--only", default="")
    ap.add_argument("--budget", type=float, default=15, help="minutes allowed for asking Comtrade")
    ap.add_argument("--again", action="store_true", help="read afresh what is otherwise read once and kept: the archived list of Taiwan's cameras")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    path, only = out / "risk.json", [x for x in a.only.split(",") if x]
    was, before = {}, {}
    for o in fetch.old(path):
        if o.get("k") == "info":
            before = o
        else:
            was.setdefault(o.get("k"), []).append(o)
    asked = dict(before.get("asked", {}))
    # the part that asks Comtrade, slowly, goes last
    jobs = {"cams": lambda: fetch_cams(was, out, a.again), "water": lambda: fetch_water(was), "static": fetch_static, "materials": lambda: fetch_materials(was, asked, a.budget * 60)}
    rows = dict(was)
    failed = {name: [f for f in before.get("failed", []) if f.startswith(name + ": ")] for name in jobs}   # what was wrong with a part not run today is still wrong
    for name, fn in jobs.items():
        if only and name not in only:
            continue
        try:
            got = fn()
            rows.update(got[0])
            failed[name] = [f"{name}: {f}" for f in got[1]]
            if name == "materials":
                asked = got[2]
        except Exception as e:  # noqa: BLE001
            failed[name] = [f"{name}: {type(e).__name__} {e}, kept the rows already held"]
        save(path, rows, [f for fs in failed.values() for f in fs], asked)
    for fs in failed.values():
        for f in fs:
            print("FAILED risk:", f)
    print("risk:", " ".join(f"{k}:{len(rows.get(k, []))}" for k in ORDER))
    if not any(rows.get(k) for k in ORDER):
        print("FAILED risk: nothing came back and nothing was held, no file written")


if __name__ == "__main__":
    main()
