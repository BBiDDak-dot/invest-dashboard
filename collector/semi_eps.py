"""삼성전자·SK하이닉스 12M Fwd EPS → macro 테이블 AI:FEPS:{종목코드}.

- 오늘 값: 와이즈리포트(네이버 증권 기업정보) Financial Summary 연간 EPS 추정치(cF1001)를
  지수 밸류에이션과 같은 방식(valuation.fwd_12m)으로 12개월 가중(올해 결산·내년 결산을 남은 기간 비율로).
  매 수집 때 그날(KST) 값으로 저장해 일별로 쌓음.
- 과거 값: 와이즈리포트 '컨센서스 추이'(cF5002)가 결산연도별 EPS 추정치의 월말 평균을 줌.
  처음 한 번(저장된 이력이 짧을 때) 그 값으로 월말 12M Fwd EPS를 다시 계산해 채움.
"""

import datetime as dt
import json
import time

import requests

import db
from valuation import UA, _annual, fwd_12m

STOCKS = [("005930", "삼성전자"), ("000660", "SK하이닉스")]
SERIES_IDS = [f"AI:FEPS:{c}" for c, _ in STOCKS]
EPS_ACC = "312000"


def _kst_today() -> dt.date:
    return (dt.datetime.utcnow() + dt.timedelta(hours=9)).date()


def _retry(fn, tries: int = 3):
    """와이즈리포트가 가끔 접속 시간 초과 → 잠깐 쉬고 다시."""
    for i in range(tries):
        try:
            return fn()
        except requests.RequestException:
            if i == tries - 1:
                raise
            time.sleep(5 * (i + 1))


def _consensus(code: str, yymm: str, at: dt.date) -> dict[str, float]:
    """결산 yymm EPS 추정치의 월말 평균 {날짜: 값} (at 기준 지난 1년)."""
    r = _retry(lambda: requests.get(
        "https://navercomp.wisereport.co.kr/v2/company/ajax/cF5002.aspx",
        params={"cmp_cd": code, "dt": at.strftime("%Y%m%d"), "yymm": yymm, "frq": "Y", "acc_cd": EPS_ACC, "fingubun": "MAIN", "chartType": "svg"},
        headers={**UA, "Referer": f"https://navercomp.wisereport.co.kr/v2/company/c1050001.aspx?cmp_cd={code}"},
        timeout=20,
    ))
    try:
        c = json.loads(json.loads(r.text)["chart1"])
    except (ValueError, KeyError, TypeError):
        return {}
    return {d.replace("/", "-"): float(v) for d, v in zip(c.get("categories") or [], c.get("avg") or []) if v is not None}


def _history(code: str, today: dt.date, years: int = 2) -> dict[str, float]:
    """지난 years년 월말 12M Fwd EPS. dt를 1년씩 당겨 불러 이어 붙임. 2026-12 확인 기준 2025-01 이전은 비어 있음(약 2년만 공개)."""
    hist: dict[str, dict[str, float]] = {}  # 결산일 → {월말: EPS}
    for back in range(years):
        at = today.replace(year=today.year - back)
        for y in range(at.year - 1, at.year + 2):  # 그 1년 동안 FY1·FY2가 될 수 있는 결산
            got = _consensus(code, f"{y}12", at)
            hist.setdefault(f"{y}-12-31", {}).update(got)
    months = sorted({m for v in hist.values() for m in v if m < today.isoformat()})
    out = {}
    for m in months:
        annual = {e: {"eps": v.get(m), "est": True} for e, v in hist.items()}
        f = fwd_12m(annual, "eps", dt.date.fromisoformat(m))
        if f is not None:
            out[m] = round(f, 1)
    return out


def collect() -> None:
    today = _kst_today()
    db.upsert("macro_series", [{"series_id": f"AI:FEPS:{c}", "source": "WISEREPORT", "name": f"{n} 12M Fwd EPS", "unit": "원", "country": "KR"}
                               for c, n in STOCKS])
    for code, name in STOCKS:
        sid = f"AI:FEPS:{code}"
        annual = _retry(lambda: _annual(code))
        fe = fwd_12m(annual, "eps", today)
        if fe is None:
            raise RuntimeError(f"{name} 연간 EPS 추정치 없음: {annual}")
        rows = [{"series_id": sid, "date": today.isoformat(), "value": round(fe, 1)}]
        est = ", ".join(f"{e[:4]} {v['eps']:,.0f}" for e, v in sorted(annual.items()) if v["est"] and v.get("eps") is not None)
        have = db.select("macro_observations", f"select=date&series_id=eq.{requests.utils.quote(sid, safe='')}&limit=10") if db.URL else []
        if len(have) < 10:  # 처음: 월말 과거 이력 채움
            past = _history(code, today)
            rows += [{"series_id": sid, "date": d, "value": v} for d, v in past.items()]
            print(f"[반도체 Fwd EPS] {name} 과거 {len(past)}개월 채움 {dict(list(past.items())[:2])}~", flush=True)
        db.upsert("macro_observations", rows)
        print(f"[반도체 Fwd EPS] {name} {today} {fe:,.0f}원 (추정 {est})", flush=True)


def probe() -> None:
    """컨센서스 추이가 얼마나 과거까지 나오는지 출력만 함."""
    today = _kst_today()
    for back in (0, 1, 2):
        at = today.replace(year=today.year - back)
        got = _consensus("005930", f"{at.year}12", at)
        print(f"[EPS 점검] dt={at} yymm={at.year}12 → {len(got)}개 {list(got.items())[:3]} ... {list(got.items())[-2:]}", flush=True)
    print(f"[EPS 점검] 삼성 월말 12M Fwd 이력: {_history('005930', today)}", flush=True)
