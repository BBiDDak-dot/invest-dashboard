"""시험용: Actions에서 EIA 접속 상태 점검 (only="EIA 점검"). 헤더·호스트별 응답 코드만 출력, 저장 안 함."""
import requests

CHROME = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
}
TESTS = [
    ("dnav 기존 UA", "https://www.eia.gov/dnav/ng/hist/nw2_epg0_swo_r48_bcfw.htm", {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"}),
    ("dnav 크롬 헤더", "https://www.eia.gov/dnav/ng/hist/nw2_epg0_swo_r48_bcfw.htm", CHROME),
    ("dnav python UA", "https://www.eia.gov/dnav/ng/hist/nw2_epg0_swo_r48_bcfw.htm", {}),
    ("STEO xlsx", "https://www.eia.gov/outlooks/steo/xls/STEO_m.xlsx", CHROME),
    ("ir 주간 가스 재고 json", "https://ir.eia.gov/ngs/wngsr.json", CHROME),
    ("ir 주간 가스 재고 html", "https://ir.eia.gov/ngs/ngs.html", CHROME),
    ("api 키 없이", "https://api.eia.gov/v2/natural-gas/stor/wkly/data/?frequency=weekly&data[0]=value&facets[series][]=NW2_EPG0_SWO_R48_BCF&length=3&sort[0][column]=period&sort[0][direction]=desc", {}),
    ("api DEMO_KEY", "https://api.eia.gov/v2/natural-gas/stor/wkly/data/?api_key=DEMO_KEY&frequency=weekly&data[0]=value&facets[series][]=NW2_EPG0_SWO_R48_BCF&length=3&sort[0][column]=period&sort[0][direction]=desc", {}),
]


def collect():
    for name, url, headers in TESTS:
        try:
            r = requests.get(url, headers=headers, timeout=40)
            body = r.text[:160].replace("\n", " ")
            print(f"[EIA 점검] {name}: {r.status_code} {r.headers.get('server', '')} | {body}", flush=True)
        except Exception as e:
            print(f"[EIA 점검] {name}: 오류 {e}", flush=True)
