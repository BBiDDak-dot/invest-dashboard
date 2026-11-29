"""CPI·Core CPI(전년 대비) 발표 전 시장 예상치(컨센서스) 수집.

출처: Nasdaq 경제 캘린더 api.nasdaq.com/api/calendar/economicevents?date=YYYY-MM-DD (무료, 2023년 이전 이력도 있음)
- 응답 날짜가 하루 밀려 있음: date=발표일+1 로 불러야 그 발표일 행이 나옴 (못 찾으면 발표일 그대로 다시 시도)
- "CPI"·"Core CPI" 이름으로 전월 대비(m/m)와 전년 대비(y/y) 행이 같이 옴 → 'previous'가 우리 YoY 직전 달 값과 가장 가까운 행을 y/y로 봄
- 발표일은 FRED release/dates(CPI=release 10), 기준 달=발표일 전달
저장: macro 테이블 CONS:CPIAUCSL / CONS:CPILFESL (date=기준 달 1일). 화면에서 실제 CPI 차트에 점선으로 겹침.
"""

import datetime as dt
import os

import requests

import db

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
      "Accept": "application/json, text/plain, */*", "Origin": "https://www.nasdaq.com", "Referer": "https://www.nasdaq.com/"}
# (Nasdaq 이벤트 이름, FRED id, 이름)
EVENTS = [("CPI", "CPIAUCSL", "미국 CPI 시장 예상치"), ("Core CPI", "CPILFESL", "미국 Core CPI 시장 예상치")]
SERIES_IDS = [f"CONS:{fid}" for _, fid, _ in EVENTS]
BACKFILL_FROM = dt.date(2023, 1, 1)


def _pct(s: str | None) -> float | None:
    s = (s or "").strip().rstrip("%")
    try:
        return float(s)
    except ValueError:
        return None


def _release_dates(since: dt.date, until: dt.date) -> list[dt.date]:
    r = requests.get("https://api.stlouisfed.org/fred/release/dates", timeout=30, params={
        "release_id": 10, "api_key": os.environ["FRED_API_KEY"], "file_type": "json",
        "realtime_start": since.isoformat(), "include_release_dates_with_no_data": "true", "limit": 1000})
    r.raise_for_status()
    dates = [dt.date.fromisoformat(d["date"]) for d in r.json().get("release_dates", [])]
    return [d for d in dates if since <= d <= until]


def _rows(day: dt.date) -> list[dict]:
    for q in (day + dt.timedelta(days=1), day):
        r = requests.get(f"https://api.nasdaq.com/api/calendar/economicevents?date={q.isoformat()}", headers=UA, timeout=30)
        r.raise_for_status()
        rows = [x for x in ((r.json().get("data") or {}).get("rows") or []) if x.get("country") == "United States"]
        if any(x.get("eventName", "").strip() in ("CPI", "Core CPI") for x in rows):
            return rows
    return []


def _month_before(d: dt.date, n: int = 1) -> str:
    y, m = d.year, d.month - n
    while m < 1:
        y, m = y - 1, m + 12
    return f"{y:04d}-{m:02d}-01"


def collect() -> None:
    if not os.environ.get("FRED_API_KEY"):
        print("FRED_API_KEY 없음, CPI 예상치 건너뜀")
        return
    today = dt.date.today()
    # 실제 YoY(우리 계산) — m/m·y/y 행 구분용
    actual = {fid: {o["date"]: o["value"] for o in db.select("macro_observations", f"select=date,value&series_id=eq.FRED:{fid}")}
              for _, fid, _ in EVENTS}
    have = db.select("macro_observations", "select=date&series_id=eq.CONS:CPILFESL")
    since = BACKFILL_FROM if len(have) < 12 else today - dt.timedelta(days=45)  # 처음엔 2023년부터, 이후엔 최근 것만
    dates = _release_dates(since, today + dt.timedelta(days=10))
    out = {fid: [] for _, fid, _ in EVENTS}
    for day in dates:
        rows = _rows(day)
        if not rows:
            continue
        ref, prev_ref = _month_before(day), _month_before(day, 2)
        for name, fid, _ in EVENTS:
            cands = [x for x in rows if x.get("eventName", "").strip() == name and _pct(x.get("consensus")) is not None]
            prev_yoy = actual[fid].get(prev_ref)
            if not cands or prev_yoy is None:
                continue
            best = min(cands, key=lambda x: abs((_pct(x.get("previous")) or 99) - prev_yoy))
            if abs((_pct(best.get("previous")) or 99) - prev_yoy) > 0.3:  # y/y 행이 없는 날(m/m만)
                continue
            out[fid].append({"series_id": f"CONS:{fid}", "date": ref, "value": _pct(best["consensus"])})
    for name, fid, label in EVENTS:
        db.upsert("macro_series", [{"series_id": f"CONS:{fid}", "source": "Nasdaq", "name": label, "unit": "%", "country": "US"}])
        if out[fid]:
            db.upsert("macro_observations", out[fid])
        last = out[fid][-1] if out[fid] else None
        print(f"[CPI 예상치] {name}: 발표일 {len(dates)}개 중 {len(out[fid])}개" + (f", 최근 {last['date'][:7]} 예상 {last['value']}%" if last else ""))


def probe() -> None:
    """시험용: 미래 CPI 전망 출처 응답 모양 출력 (저장 안 함)."""
    import io, json
    import pandas as pd
    h = {"User-Agent": UA["User-Agent"]}
    r = requests.get("https://www.clevelandfed.org/-/media/files/webcharts/inflationnowcasting/nowcast_month.json?sc_lang=en", headers=h, timeout=30)
    j = r.json()
    print("clev type", type(j).__name__, len(j))
    first = j[0] if isinstance(j, list) else j
    def shape(o, d=0):
        if isinstance(o, dict):
            return {k: shape(v, d + 1) if d < 3 else type(v).__name__ for k, v in list(o.items())[:12]}
        if isinstance(o, list):
            return [f"list{len(o)}", shape(o[0], d + 1) if o else None]
        return o if isinstance(o, (int, float)) or (isinstance(o, str) and len(o) < 60) else type(o).__name__
    print(json.dumps(shape(first), ensure_ascii=False)[:2500])
    last = j[-1] if isinstance(j, list) else None
    print("clev last", json.dumps(last, ensure_ascii=False)[:2500] if last else "")
    base = "https://www.philadelphiafed.org/-/media/FRBP/Assets/Surveys-And-Data/survey-of-professional-forecasters/historical-data/"
    for f in ("medianLevel.xlsx", "medianGrowth.xlsx"):
        r = requests.get(base + f, headers=h, timeout=60)
        print(f, r.status_code, r.headers.get("content-type"), len(r.content))
        try:
            xl = pd.ExcelFile(io.BytesIO(r.content))
            print(" sheets", xl.sheet_names)
            for sh in xl.sheet_names:
                if "CPI" in sh.upper():
                    df = xl.parse(sh)
                    print(" ", sh, df.shape, list(df.columns)); print(df.tail(3).to_string())
        except Exception as e:
            print(" 오류", e)
