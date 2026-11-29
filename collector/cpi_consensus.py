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
    """시험용: 출처별 응답 모양 출력 (저장 안 함)."""
    for eid in (733, 736):  # Investing.com 이벤트 (733=CPI YoY, 736=Core CPI YoY)
        _try(f"investing {eid}", f"https://sbcharts.investing.com/events_charts/us/{eid}.json")
    nasdaq = {"Origin": "https://www.nasdaq.com", "Referer": "https://www.nasdaq.com/"}
    _try("nasdaq", "https://api.nasdaq.com/api/calendar/economicevents?date=2026-11-13", nasdaq)
    _try("te guest", "https://api.tradingeconomics.com/calendar/country/united%20states/2026-09-01/2026-11-28?c=guest:guest&f=json")
    _try("ff week", "https://nfs.faireconomy.media/ff_calendar_thisweek.json")
    _try("te page", "https://tradingeconomics.com/united-states/core-inflation-rate")
