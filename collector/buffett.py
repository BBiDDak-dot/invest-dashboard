"""버핏지수(주식시장 시가총액 / 명목 GDP × 100) → macro 테이블 VAL:BUFFETT_US·VAL:BUFFETT_KR.

- 미국: Wilshire 5000 Full Cap 지수(Yahoo ^W5000, 1포인트 ≈ 시총 10억$) ÷ 미국 명목 GDP(FRED GDP, 분기 연율, 10억$).
  날짜마다 그 날이 속한 분기 GDP(아직 발표 전이면 가장 최근 분기)를 씀. 20년치, 3년 이전은 주별.
- 한국: KOSPI+KOSDAQ 상장 보통주·우선주 시가총액 합(네이버 시총 순위 전체) ÷ 명목 GDP 최근 4개 분기 합
  (FRED NGDPSAXDCKRQ, 한국은행 계절조정 분기 명목 GDP, 백만원). 매 수집 때 오늘 시총 합을 저장.
  과거는 처음 한 번만 종목별 수정주가(네이버 fchart) × 지금 주식 수로 거꾸로 계산(10년, 3년 이전은 주별).
  상장폐지 종목은 빠지고 주식 수 변화(증자·소각)는 반영 못 하는 근사치.
"""

import datetime as dt
import os
import re
import threading
from concurrent.futures import ThreadPoolExecutor

import requests

import db

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36"}
US_ID, KR_ID = "VAL:BUFFETT_US", "VAL:BUFFETT_KR"
SERIES_IDS = [US_ID, KR_ID]
US_YEARS, KR_YEARS = 20, 10
DAILY_DAYS = 1100  # 이보다 오래된 값은 주마다 마지막 거래일만


def _fred(sid: str) -> dict[str, float]:
    r = requests.get("https://api.stlouisfed.org/fred/series/observations",
                     params={"series_id": sid, "api_key": os.environ["FRED_API_KEY"], "file_type": "json"}, timeout=30)
    r.raise_for_status()
    return {o["date"]: float(o["value"]) for o in r.json()["observations"] if o["value"] != "."}


def _gdp_at(gdp: dict[str, float], day: str) -> float | None:
    """day가 속한 분기(또는 그 전 가장 최근 분기)의 값. gdp 키는 분기 첫날."""
    keys = [k for k in gdp if k <= day]
    return gdp[max(keys)] if keys else None


def _thin(points: dict[str, float], today: dt.date) -> dict[str, float]:
    """DAILY_DAYS 이전은 주(ISO 주)마다 마지막 날만 남김."""
    cut = (today - dt.timedelta(days=DAILY_DAYS)).isoformat()
    out, week_last = {}, {}
    for d in sorted(points):
        if d >= cut:
            out[d] = points[d]
        else:
            week_last[dt.date.fromisoformat(d).isocalendar()[:2]] = d
    out.update({d: points[d] for d in week_last.values()})
    return dict(sorted(out.items()))


def _save(series_id: str, name: str, country: str, points: dict[str, float]) -> None:
    db.upsert("macro_series", [{"series_id": series_id, "source": "VAL", "name": name, "unit": "%", "country": country}])
    db.upsert("macro_observations", [{"series_id": series_id, "date": d, "value": v} for d, v in sorted(points.items())])


# ---------- 미국 ----------

def _yahoo(symbol: str, rng: str, interval: str) -> dict[str, float]:
    r = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{symbol}", params={"range": rng, "interval": interval}, headers=UA, timeout=30)
    r.raise_for_status()
    res = r.json()["chart"]["result"][0]
    closes = res["indicators"]["quote"][0]["close"]
    return {dt.datetime.utcfromtimestamp(t).date().isoformat(): c for t, c in zip(res["timestamp"], closes) if c}


def collect_us() -> None:
    today = dt.date.today()
    gdp = _fred("GDP")
    w5000 = _yahoo("^W5000", "max", "1wk")  # 주간 (Yahoo 주봉 날짜는 주 시작일)
    w5000.update(_yahoo("^W5000", "5y", "1d"))
    since = (today - dt.timedelta(days=365 * US_YEARS + 7)).isoformat()
    points = {}
    for d, v in w5000.items():
        g = _gdp_at(gdp, d)
        if d >= since and g:
            points[d] = round(v / g * 100, 1)
    points = _thin(points, today)
    last = max(points)
    print(f"[버핏지수] 미국 {len(points)}개 {min(points)}~{last}, 최근 {points[last]}% (W5000 {w5000[last]:.0f} / GDP {max(gdp)} {gdp[max(gdp)]:.0f}십억$)")
    _save(US_ID, "미국 버핏지수 (시총/GDP)", "US", points)


# ---------- 한국 ----------

def _kr_stocks() -> list[dict]:
    """KOSPI·KOSDAQ 상장 주식(ETF·ETN 제외) 전체: 코드, 종가, 시총(원), 기준일."""
    out = []
    for market in ("KOSPI", "KOSDAQ"):
        page = 1
        while True:
            r = requests.get(f"https://m.stock.naver.com/api/stocks/marketValue/{market}", params={"page": page, "pageSize": 100}, headers=UA, timeout=20)
            r.raise_for_status()
            stocks = r.json().get("stocks") or []
            if not stocks:
                break
            for s in stocks:
                if s.get("stockEndType") == "stock" and s.get("marketValueRaw") and s.get("closePriceRaw"):
                    out.append({"code": s["itemCode"], "close": float(s["closePriceRaw"]), "cap": float(s["marketValueRaw"]),
                                "date": (s.get("localTradedAt") or "")[:10]})
            page += 1
    return out


def _kr_gdp() -> dict[str, float]:
    """분기 첫날 → 최근 4개 분기 명목 GDP 합(원)."""
    q = _fred("NGDPSAXDCKRQ")
    keys = sorted(q)
    return {k: sum(q[x] for x in keys[i - 3:i + 1]) * 1e6 for i, k in enumerate(keys) if i >= 3}


def _closes(code: str, days: int) -> dict[str, float]:
    r = requests.get("https://fchart.stock.naver.com/sise.nhn", params={"symbol": code, "timeframe": "day", "count": days, "requestType": 0}, headers=UA, timeout=30)
    return {f"{d[:4]}-{d[4:6]}-{d[6:]}": float(close) for d, *_, close, _vol in (x.split("|") for x in re.findall(r'data="([^"]+)"', r.text))}


def _has_history() -> bool:
    if not db.URL:
        return False
    sid = requests.utils.quote(KR_ID, safe="")
    return len(db.select("macro_observations", f"select=date&series_id=eq.{sid}&limit=60")) >= 60


def backfill_kr(stocks: list[dict], gdp: dict[str, float], today: dt.date) -> dict[str, float]:
    """종목별 수정주가 × 지금 주식 수의 날짜별 합 → 버핏지수. 상장 전 날짜엔 값이 없어 신규 상장이 과거를 부풀리지 않음."""
    days = 250 * KR_YEARS + 20
    totals: dict[str, float] = {}
    lock = threading.Lock()
    failed = []

    def one(s):
        try:
            closes = _closes(s["code"], days)
        except requests.RequestException:
            failed.append(s["code"])
            return
        shares = s["cap"] / s["close"]
        with lock:
            for d, c in closes.items():
                totals[d] = totals.get(d, 0.0) + shares * c

    with ThreadPoolExecutor(8) as ex:
        list(ex.map(one, stocks))
    # 삼성전자 거래일만 (fchart가 일부 종목에 이상한 날짜를 주는 경우 대비)
    cal = set(_closes("005930", days))
    points = {}
    for d, cap in totals.items():
        g = _gdp_at(gdp, d)
        if d in cal and g:
            points[d] = round(cap / g * 100, 1)
    print(f"[버핏지수] 한국 과거 {len(points)}일 계산 (종목 {len(stocks) - len(failed)}개, 실패 {len(failed)}), "
          f"2020-12 말 {next((points[d] for d in sorted(points, reverse=True) if d <= '2020-12-31'), None)}% (참고: World Bank 2020 132.9%)")
    return _thin(points, today)


def collect_kr() -> None:
    today = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(hours=9)).date()
    stocks = _kr_stocks()
    gdp = _kr_gdp()
    total = sum(s["cap"] for s in stocks)
    day = max(s["date"] for s in stocks if s["date"]) or today.isoformat()
    g = _gdp_at(gdp, day)
    now = round(total / g * 100, 1)
    print(f"[버핏지수] 한국 {day} 시총 {total / 1e12:,.0f}조원({len(stocks)}종목) / GDP {max(gdp)} 4분기 합 {gdp[max(gdp)] / 1e12:,.0f}조원 = {now}%")
    points = {} if _has_history() else backfill_kr(stocks, gdp, today)
    points[day] = now
    _save(KR_ID, "한국 버핏지수 (시총/GDP)", "KR", points)


def collect() -> None:
    failed = []
    for name, job in [("미국", collect_us), ("한국", collect_kr)]:
        try:
            job()
        except Exception as e:
            print(f"[버핏지수 {name}] 실패: {e}")
            failed.append(name)
    if failed:
        raise RuntimeError(f"버핏지수 실패: {', '.join(failed)}")


if __name__ == "__main__":
    collect()
