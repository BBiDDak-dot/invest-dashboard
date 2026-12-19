"""AI 인프라 회사채 수익률(프랑크푸르트 거래소 시세) → macro 테이블 AI:BOND:{key}(수익률 %), AI:BONDSPR:{key}(국채 대비 bp).

- 회사채 체결가(FINRA TRACE)는 웹 로그인·약관이 걸려 있어, 같은 채권이 상장된 프랑크푸르트 거래소(Deutsche Börse) 종목 화면의
  공개 데이터(마지막 가격 기준 만기수익률)를 하루 두 번 기록함. 시장조성자 호가 기반이라 거래가 없는 날도 값이 나옴.
- 과거 이력은 무료 경로가 없어 기록 시작(2026-12) 뒤로 쌓임.
- 국채 대비 스프레드 = 수익률 − 만기가 가장 가까운 미 국채(FRED DGS3·5·7·10) 금리.
"""

import datetime as dt
import os

import requests

import db

URL = "https://api.live.deutsche-boerse.com/v1/bonds/api/v1/data_for_datasheet?isin={}"
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
           "Origin": "https://live.deutsche-boerse.com", "Referer": "https://live.deutsche-boerse.com/", "Accept": "application/json"}

# (key, ISIN, 이름, 만기연도)
BONDS = [
    ("CRWV31", "USU2069EAB66", "코어위브 9% 2031", 2031),
    ("ORCL32", "US68389XDK81", "오라클 2032", 2032),
    ("ORCL35", "US68389XDM48", "오라클 2035", 2035),
]
TREASURY = {3: "DGS3", 5: "DGS5", 7: "DGS7", 10: "DGS10"}
SERIES_IDS = [f"AI:{p}:{k}" for k, *_ in BONDS for p in ("BOND", "BONDSPR")]


def _treasury() -> dict[int, float]:
    key = os.environ.get("FRED_API_KEY")
    out = {}
    if not key:
        return out
    for yrs, sid in TREASURY.items():
        try:
            r = requests.get("https://api.stlouisfed.org/fred/series/observations",
                             params={"series_id": sid, "api_key": key, "file_type": "json", "sort_order": "desc", "limit": 10}, timeout=30)
            r.raise_for_status()
            v = next((float(o["value"]) for o in r.json()["observations"] if o["value"] != "."), None)
            if v is not None:
                out[yrs] = v
        except Exception as e:
            print(f"[회사채 수익률] {sid}: {e}")
    return out


def collect() -> None:
    today = (dt.datetime.utcnow() + dt.timedelta(hours=1)).date()  # 프랑크푸르트 날짜
    tsy = _treasury()
    series, rows, got = [], [], []
    for key, isin, name, mat in BONDS:
        try:
            r = requests.get(URL.format(isin), headers=HEADERS, timeout=30)
            r.raise_for_status()
            y = r.json().get("yieldLastPrice")
        except Exception as e:
            print(f"[회사채 수익률] {name}: {e}")
            continue
        if y is None:
            print(f"[회사채 수익률] {name}: 수익률 없음")
            continue
        series.append({"series_id": f"AI:BOND:{key}", "source": "Deutsche Börse", "name": f"{name} 수익률", "unit": "%", "country": "US"})
        rows.append({"series_id": f"AI:BOND:{key}", "date": today.isoformat(), "value": round(float(y), 3)})
        msg = f"{name} {float(y):.2f}%"
        if tsy:
            left = mat - today.year
            yrs = min(tsy, key=lambda n: abs(n - left))
            spr = (float(y) - tsy[yrs]) * 100
            series.append({"series_id": f"AI:BONDSPR:{key}", "source": "Deutsche Börse·FRED", "name": f"{name} 국채 {yrs}년물 대비", "unit": "bp", "country": "US"})
            rows.append({"series_id": f"AI:BONDSPR:{key}", "date": today.isoformat(), "value": round(spr, 1)})
            msg += f" (국채 {yrs}년 대비 {spr:.0f}bp)"
        got.append(msg)
    if not rows:
        raise RuntimeError("회사채 수익률을 하나도 못 읽음(주소·차단?)")
    db.upsert("macro_series", series)
    db.upsert("macro_observations", rows)
    print("[회사채 수익률] " + ", ".join(got), flush=True)
