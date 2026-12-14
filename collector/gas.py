"""(작업 중) 천연가스·리그·셰일 지표 출처 탐색."""

import io
import os
import re

import requests

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"}
BR = {**UA, "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8", "Accept-Language": "en-US,en;q=0.9"}


def _get(url, **kw):
    try:
        r = requests.get(url, headers=kw.pop("headers", UA), timeout=60, **kw)
        print(f"== {r.status_code} {url} {r.headers.get('content-type')} {len(r.content)}B")
        return r
    except Exception as e:
        print(f"== ERR {url} {e}")


def _text(r, n=700):
    t = re.sub(r"<script.*?</script>|<style.*?</style>", "", r.text, flags=re.S)
    t = re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", t))
    print("  ", t[:n])


def probe() -> None:
    for u in ["https://rigcount.bakerhughes.com/na-rig-count", "https://bakerhughesrigcount.gcs-web.com/na-rig-count"]:
        r = _get(u, headers=BR)
        if r is not None and r.ok:
            for m in re.finditer(r'<a[^>]+href="([^"]*static-files[^"]*)"[^>]*>(.*?)</a>', r.text, re.S):
                print("  link", m[1], re.sub(r"<[^>]+>|\s+", " ", m[2]).strip()[:120])
    r = _get("https://www.eia.gov/dnav/pet/pet_crd_drill_s1_m.htm")
    if r is not None and r.ok:
        _text(r, 3000)
        for m in re.finditer(r'href="([^"]*hist/[^"]*)"', r.text):
            print("  hist", m[1])
    for u in ["https://www.eia.gov/petroleum/drilling/xls/dpr-data.xlsx", "https://www.eia.gov/outlooks/steo/archives/Dec21_base.xlsx",
              "https://www.eia.gov/outlooks/steo/archives/dec21_base.xlsx", "https://www.eia.gov/outlooks/steo/archives/Dec17_base.xlsx"]:
        r = _get(u)
        if r is not None and r.ok and len(r.content) > 10000:
            import openpyxl
            wb = openpyxl.load_workbook(io.BytesIO(r.content), read_only=True, data_only=True)
            print("  sheets", wb.sheetnames[:40])
            for ws in wb.worksheets:
                for i, row in enumerate(ws.iter_rows(values_only=True)):
                    if i < 3 and (ws.title in ("4atab", "Permian Region", "Dates") or ws.title.startswith("Permian")):
                        print("  ", ws.title, i, list(row[:6]))
                    s = " | ".join(str(c) for c in row[:2] if c is not None)
                    if re.search(r"COPRPM|COPRBK|COPREF", s):
                        print("  ", ws.title, i, s, list(row[2:6]))
    r = _get("https://www.eia.gov/outlooks/steo/xls/STEO_m.xlsx")
    if r is not None and r.ok:
        import openpyxl
        wb = openpyxl.load_workbook(io.BytesIO(r.content), read_only=True, data_only=True)
        for i, row in enumerate(wb["Dates"].iter_rows(values_only=True)):
            if i < 15:
                print("  Dates", i, list(row[:6]))
    key = os.environ.get("FRED_API_KEY")
    for q in ["japan crude oil import price", "crude oil import price japan yen", "japan import price index petroleum"]:
        r = _get("https://api.stlouisfed.org/fred/series/search", params={"search_text": q, "api_key": key, "file_type": "json", "limit": 15})
        if r is not None and r.ok:
            for s in r.json().get("seriess", []):
                print("  fred", s["id"], s["title"][:90], s["frequency_short"], s["observation_end"])
    for u in ["https://www.paj.gr.jp/statis/", "https://www.customs.go.jp/toukei/info/index.htm"]:
        r = _get(u)
        if r is not None and r.ok:
            r.encoding = r.apparent_encoding
            for m in re.finditer(r'<a[^>]+href="([^"]+)"[^>]*>(.*?)</a>', r.text, re.S):
                t = re.sub(r"<[^>]+>|\s+", " ", m[2]).strip()
                if re.search(r"原油|価格|輸入|crude", t, re.I):
                    print("  link", m[1], t[:80])
