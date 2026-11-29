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


# ── 미래 전망 (FCST:{FRED id}) ──
# 1) 클리블랜드 연은 인플레이션 나우캐스트: 이번 달(아직 발표 전) 전월 대비 → 전년 대비로 환산
# 2) 필라델피아 연은 SPF(전문가 전망 조사, 분기마다) 중간값: 이번 분기~4분기 뒤 분기 물가상승률(연율) → 분기 평균 지수로 이어 붙여 전년 대비로 환산
#    날짜는 분기 가운데 달(1분기=2월). 약 1년 뒤까지.
FCST_IDS = [f"FCST:{fid}" for _, fid, _ in EVENTS]
SPF_URL = "https://www.philadelphiafed.org/-/media/FRBP/Assets/Surveys-And-Data/survey-of-professional-forecasters/historical-data/medianLevel.xlsx"
NOWCAST_URL = "https://www.clevelandfed.org/-/media/files/webcharts/inflationnowcasting/nowcast_month.json?sc_lang=en"
SPF_SHEET = {"CPIAUCSL": "CPI", "CPILFESL": "CORECPI"}
NOWCAST_NAME = {"CPIAUCSL": "CPI Inflation", "CPILFESL": "Core CPI Inflation"}


def _fred_index(fid: str) -> dict[str, float]:
    r = requests.get("https://api.stlouisfed.org/fred/series/observations", timeout=30, params={
        "series_id": fid, "api_key": os.environ["FRED_API_KEY"], "file_type": "json", "observation_start": "2023-01-01"})
    r.raise_for_status()
    return {o["date"]: float(o["value"]) for o in r.json()["observations"] if o["value"] != "."}


def _add_months(d: str, n: int) -> str:
    y, m = int(d[:4]), int(d[5:7]) + n
    y, m = y + (m - 1) // 12, (m - 1) % 12 + 1
    return f"{y:04d}-{m:02d}-01"


def _nowcast() -> dict[str, tuple[str, float]]:
    """{fid: (대상 달, 전월 대비 %)} — 가장 최근 대상 달의 마지막 나우캐스트 값"""
    j = requests.get(NOWCAST_URL, headers={"User-Agent": UA["User-Agent"]}, timeout=30).json()
    last = j[-1]
    month = last["chart"]["subcaption"][:7] + "-01"
    out = {}
    for fid, name in NOWCAST_NAME.items():
        ds = next((d for d in last.get("dataset", []) if d.get("seriesname") == name), None)
        vals = [float(x["value"]) for x in (ds or {}).get("data", []) if str(x.get("value", "")).strip() not in ("", "None")]
        if vals:
            out[fid] = (month, vals[-1])
    return out


def _spf() -> tuple[tuple[int, int], dict[str, list[float]]]:
    """최근 조사 (연도, 분기), {fid: [이번 분기, +1, +2, +3, +4 분기] 연율 %}"""
    import io

    import pandas as pd
    r = requests.get(SPF_URL, headers={"User-Agent": UA["User-Agent"]}, timeout=60)
    r.raise_for_status()
    xl = pd.ExcelFile(io.BytesIO(r.content))
    out, survey = {}, None
    for fid, sh in SPF_SHEET.items():
        df = xl.parse(sh).dropna(subset=[f"{sh}2"])
        row = df.iloc[-1]
        survey = (int(row["YEAR"]), int(row["QUARTER"]))
        out[fid] = [float(row[f"{sh}{k}"]) for k in range(2, 7)]
    return survey, out


def _quarter(d: str) -> tuple[int, int]:
    return int(d[:4]), (int(d[5:7]) - 1) // 3 + 1


def _qnext(q: tuple[int, int], n: int = 1) -> tuple[int, int]:
    i = q[0] * 4 + q[1] - 1 + n
    return i // 4, i % 4 + 1


def collect_forecast() -> None:
    survey, spf = _spf()
    try:
        now = _nowcast()
    except Exception as e:
        print(f"[CPI 전망] 나우캐스트 실패: {e}")
        now = {}
    for name, fid, label in EVENTS:
        idx = _fred_index(fid)
        last = max(idx)
        rows = []
        # 나우캐스트: 마지막 실제 다음 달이면 그 달 지수를 만들어 전년 대비 계산
        nm = now.get(fid)
        if nm and nm[0] == _add_months(last, 1) and _add_months(nm[0], -12) in idx:
            idx_n = idx[last] * (1 + nm[1] / 100)
            rows.append((nm[0], round((idx_n / idx[_add_months(nm[0], -12)] - 1) * 100, 2), "nowcast"))
        # SPF: 분기 평균 지수. 3달이 다 있는 분기만 실제로 쓰고, 그 뒤는 전망 연율로 이어 붙임
        qavg: dict[tuple[int, int], list[float]] = {}
        for d, v in idx.items():
            qavg.setdefault(_quarter(d), []).append(v)
        level = {q: sum(v) / 3 for q, v in qavg.items() if len(v) == 3}
        lastq = max(level)
        rates = {_qnext(survey, k): r for k, r in enumerate(spf[fid])}
        q = _qnext(lastq)
        while q in rates:
            level[q] = level[_qnext(q, -1)] * (1 + rates[q] / 100) ** 0.25
            prev = _qnext(q, -4)
            if prev in level:
                mid = f"{q[0]:04d}-{(q[1] - 1) * 3 + 2:02d}-01"
                if not rows or mid > rows[-1][0]:
                    rows.append((mid, round((level[q] / level[prev] - 1) * 100, 2), f"SPF {survey[0]}Q{survey[1]}"))
            q = _qnext(q)
        sid = f"FCST:{fid}"
        db.upsert("macro_series", [{"series_id": sid, "source": "Cleveland Fed·SPF", "name": label.replace("시장 예상치", "전망"), "unit": "%", "country": "US"}])
        db.delete("macro_observations", f"series_id=eq.{sid}")  # 전망은 매번 새로 씀 (지난 전망은 안 남김)
        if rows:
            db.upsert("macro_observations", [{"series_id": sid, "date": d, "value": v} for d, v, _ in rows])
        print(f"[CPI 전망] {name}: 실제 마지막 {last[:7]}, " + ", ".join(f"{d[:7]} {v}%({src})" for d, v, src in rows))
