"""CPI·Core CPI 발표 전 시장 예상치(컨센서스) 수집."""

import requests

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36",
      "Accept": "application/json, text/plain, */*"}


def _try(name, url, headers=None):
    try:
        r = requests.get(url, headers={**UA, **(headers or {})}, timeout=30)
        print(f"[{name}] {r.status_code} {r.headers.get('content-type')} len={len(r.text)}")
        print(r.text[:1500].replace("\n", " "))
        return r
    except Exception as e:
        print(f"[{name}] 오류 {e}")


def check() -> None:
    """시험용: Nasdaq 경제 캘린더에서 CPI 발표일의 미국 행 출력 (저장 안 함)."""
    import os
    key = os.environ.get("FRED_API_KEY")
    r = requests.get("https://api.stlouisfed.org/fred/release/dates", timeout=30, params={
        "release_id": 10, "api_key": key, "file_type": "json", "realtime_start": "2023-01-01",
        "include_release_dates_with_no_data": "true"})
    dates = [d["date"] for d in r.json().get("release_dates", [])]
    print("CPI 발표일", len(dates), dates[:3], dates[-4:])
    nasdaq = {"Origin": "https://www.nasdaq.com", "Referer": "https://www.nasdaq.com/"}
    import datetime as dt
    for d0 in [dates[0], dates[len(dates) // 2], *dates[-4:-1]]:
      for off in (0, 1):
        d = (dt.date.fromisoformat(d0) + dt.timedelta(days=off)).isoformat()
        rr = requests.get(f"https://api.nasdaq.com/api/calendar/economicevents?date={d}", headers={**UA, **nasdaq}, timeout=30)
        rows = ((rr.json().get("data") or {}).get("rows")) or []
        print(d0, d, rr.status_code, len(rows))
        us = [x for x in rows if x.get("country") == "United States" and ("CPI" in x["eventName"] or "Price" in x["eventName"] or "nflation" in x["eventName"])]
        print([(x["gmt"], x["eventName"], x["actual"], x["consensus"], x["previous"]) for x in us])
