#!/usr/bin/env python3
"""Fetches the file the live globe reads for what can disrupt supply. Public sources only.

A first look at the sources: this version only reads what it is pointed at and prints what came
back, so the real fetch can be written against what each source actually sends.
"""
import argparse
import json
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

import fetch  # the weekly pipeline next to this file, for its helpers

TODAY = fetch.TODAY
ASK = fetch.CURL


def shape(o, depth=0, deep=6, wide=3, text=140):
    """A short picture of a parsed JSON answer: keys, types, the first few items."""
    pad = "  " * depth
    if isinstance(o, dict):
        if depth >= deep:
            return f"{pad}{{{len(o)} keys}}"
        out = []
        for k, v in list(o.items())[:60]:
            if isinstance(v, (dict, list)):
                out.append(f"{pad}{k}: {type(v).__name__}[{len(v)}]")
                out.append(shape(v, depth + 1, deep, wide, text))
            else:
                out.append(f"{pad}{k}: {json.dumps(v, ensure_ascii=False)[:text]}")
        return "\n".join(out)
    if isinstance(o, list):
        if depth >= deep:
            return f"{pad}[{len(o)} items]"
        out = []
        for v in o[:wide]:
            out.append(shape(v, depth + 1, deep, wide, text) if isinstance(v, (dict, list)) else f"{pad}- {json.dumps(v, ensure_ascii=False)[:text]}")
            out.append(f"{pad}--")
        return "\n".join(out)
    return f"{pad}{json.dumps(o, ensure_ascii=False)[:text]}"


def look(spec):
    """One address and how to show it: URL@@n=800@@grep=pattern@@ua=browser|me|curl@@first=4000@@post=body@@raw."""
    url, *opts = spec.split("@@")
    opt = dict(o.split("=", 1) if "=" in o else (o, "1") for o in opts)
    headers = dict({"browser": fetch.BROWSER, "me": fetch.ME}.get(opt.get("ua", ""), fetch.CURL))
    if "ref" in opt:
        headers["Referer"] = opt["ref"]
    if "origin" in opt:
        headers["Origin"] = opt["origin"]
    if "ctype" in opt:
        headers["Content-Type"] = opt["ctype"]
    data = opt["post"].encode() if "post" in opt else None
    n, t0 = int(opt.get("n", 700)), time.monotonic()
    print(f"\n===== {url}  {opts}")
    try:
        r = urllib.request.urlopen(urllib.request.Request(url, headers=headers, data=data), timeout=float(opt.get("timeout", 40)))
        body = r.read(int(opt["first"])) if "first" in opt else r.read()
        code, final, h = r.status, r.geturl(), r.headers
    except urllib.error.HTTPError as e:
        code, final, h = e.code, e.geturl(), e.headers
        try:
            body = e.read()
        except Exception:  # noqa: BLE001
            body = b""
    except Exception as e:  # noqa: BLE001
        print(f"ERROR {type(e).__name__}: {e} ({time.monotonic() - t0:.1f}s)")
        return None
    keep = ("content-type", "content-length", "access-control-allow-origin", "last-modified", "content-encoding", "content-disposition", "server", "location", "x-frame-options", "cache-control")
    print(f"HTTP {code} {len(body)} bytes {time.monotonic() - t0:.1f}s" + (f" -> {final}" if final != url else ""))
    print("  " + "; ".join(f"{k}={h[k]}" for k in keep if h.get(k)))
    if body[:2] == b"\x1f\x8b":
        import gzip
        try:
            body = gzip.decompress(body)
            print(f"  gunzipped to {len(body)} bytes")
        except Exception as e:  # noqa: BLE001
            print("  gunzip failed", e)
    if "raw" in opt or body[:4] in (b"\xff\xd8\xff\xe0", b"\xff\xd8\xff\xe1", b"\xff\xd8\xff\xdb", b"\x89PNG", b"PK\x03\x04", b"%PDF"):
        print("  first bytes:", body[:48])
        return body
    txt = body.decode(opt.get("enc", "utf-8"), "replace")
    if "grep" in opt:
        w = int(opt.get("w", 90))
        hits = list(re.finditer(opt["grep"], txt))
        print(f"  {len(hits)} matches of {opt['grep']!r}")
        for m in hits[:int(opt.get("max", 12))]:
            print("   ..." + txt[max(0, m.start() - w):m.end() + w].replace("\n", "\\n") + "...")
        return body
    if "noshape" not in opt and txt.lstrip()[:1] in "[{":
        try:
            print(shape(json.loads(txt), deep=int(opt.get("deep", 6)), wide=int(opt.get("wide", 2)))[:int(opt.get("n", 2500))])
            return body
        except Exception:  # noqa: BLE001
            pass
    print(txt[:n])
    return body


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", default="docs/data")
    ap.add_argument("--only", default="")
    a = ap.parse_args()
    out = Path(a.out)
    out.mkdir(parents=True, exist_ok=True)
    socket.setdefaulttimeout(60)
    for spec in os.environ.get("LOOK", "").split():
        look(spec)
    code = os.environ.get("TRY", "")
    if code.strip():
        exec(code, dict(globals()))  # noqa: S102  (a first look at the sources; goes when the fetch is written)
    if not os.environ.get("LOOK") and not code.strip():
        print("nothing to fetch yet")


if __name__ == "__main__":
    main()
