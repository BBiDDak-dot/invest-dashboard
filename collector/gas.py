"""(작업 중) 천연가스·리그·셰일 지표 출처 탐색."""

import io
import re

import requests

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"}


def _get(url, **kw):
    try:
        r = requests.get(url, headers=UA, timeout=60, **kw)
        print(f"== {r.status_code} {url} {r.headers.get('content-type')} {len(r.content)}B")
        return r
    except Exception as e:
        print(f"== ERR {url} {e}")


def probe() -> None:
    for u in ["https://rigcount.bakerhughes.com/na-rig-count", "https://rigcount.bakerhughes.com/intl-rig-count", "https://rigcount.bakerhughes.com/rig-count-overview"]:
        r = _get(u)
        if r is not None and r.ok:
            for m in re.finditer(r'<a[^>]+href="([^"]*static-files[^"]*)"[^>]*>(.*?)</a>', r.text, re.S):
                print("  link", m[1], re.sub(r"<[^>]+>|\s+", " ", m[2]).strip()[:120])
    for u in ["https://www.eia.gov/dnav/ng/hist/nw2_epg0_swo_r48_bcfw.htm", "https://www.eia.gov/dnav/ng/hist/n9140us2m.htm",
              "https://www.eia.gov/dnav/ng/hist/n3045us2m.htm", "https://www.eia.gov/dnav/ng/hist/n9070us2m.htm",
              "https://www.eia.gov/dnav/pet/hist/LeafHandler.ashx?n=PET&s=MCREXJA1&f=M", "https://ir.eia.gov/ngs/wngsr.json"]:
        r = _get(u)
        if r is not None and r.ok:
            t = re.sub(r"<script.*?</script>|<style.*?</style>", "", r.text, flags=re.S)
            t = re.sub(r"<[^>]+>", " ", t)
            t = re.sub(r"\s+", " ", t)
            print("  ", t[:600])
            print("  ...", t[-800:])
    r = _get("https://www.eia.gov/outlooks/steo/xls/STEO_m.xlsx")
    if r is not None and r.ok:
        import openpyxl
        wb = openpyxl.load_workbook(io.BytesIO(r.content), read_only=True, data_only=True)
        print("  sheets", wb.sheetnames)
        for ws in wb.worksheets:
            for i, row in enumerate(ws.iter_rows(values_only=True)):
                s = " | ".join(str(c) for c in row[:3] if c is not None)
                if i < 4 and ws.title.startswith("10"):
                    print("  ", ws.title, i, [c for c in row[:8]], "...", [c for c in row[-4:]])
                if re.search(r"permian|bakken|eagle ford|japan", s, re.I):
                    print("  ", ws.title, i, s[:150], [c for c in row[-30:-24]])
    for u in ["https://www.customs.go.jp/toukei/info/index.htm", "https://www.paj.gr.jp/statis/"]:
        r = _get(u)
        if r is not None and r.ok:
            r.encoding = r.apparent_encoding
            for m in re.finditer(r'href="([^"]+)"[^>]*>([^<]*原油[^<]*)<', r.text):
                print("  link", m[1], m[2][:80])
