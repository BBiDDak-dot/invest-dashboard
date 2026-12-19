"""하이퍼스케일러·네오클라우드 부도 위험(주가 기반 Merton 부도거리) → macro 테이블 AI:DD:{티커}, AI:PD:{티커}.

CDS는 무료 출처가 없어(Bloomberg·ICE·S&P 유료) 대신 주가로 계산하는 '부도거리(Distance to Default)'를 씀.
Moody's KMV와 같은 원리(회사 자산가치가 부채 아래로 떨어질 확률)를 Bharath & Shumway(2008)의 단순화 공식으로 계산:
    E = 시가총액, F = 단기 차입 + 장기 차입×0.5 (KMV 부도 기준점, 금융리스 포함)
    σE = 최근 1년 일간 주가 변동성(연율), σD = 0.05 + 0.25·σE
    σV = E/(E+F)·σE + F/(E+F)·σD
    DD = [ln((E+F)/F) + (r − σV²/2)] / σV   (r = 최근 1년 주가 수익률, 기간 1년)
    PD = N(−DD)  (1년 부도 확률, 실제 확률이 아니라 위험 순위용 지표)
- 주가: Yahoo v8 chart(분할 수정 종가). 주식 수·차입금: SEC companyfacts(공시일 기준으로 그날 알 수 있던 값만 씀).
- 최근 3년 일별을 매번 다시 계산해 덮어씀(수집기 "부도 위험", 전체 수집 때).
"""

import datetime as dt
import math
from collections import defaultdict

import requests

import db

SEC_HEADERS = {"User-Agent": "invest-dashboard admin@example.com"}
YAHOO = "https://query1.finance.yahoo.com/v8/finance/chart/{}?range=6y&interval=1d&events=split"
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36"}

# (티커, CIK, 이름, 묶음)
COMPANIES = [
    ("CRWV", 1769628, "코어위브", "neo"),
    ("NBIS", 1513845, "네비우스", "neo"),
    ("ORCL", 1341439, "오라클", "hyper"),
    ("META", 1326801, "메타", "hyper"),
    ("MSFT", 789019, "마이크로소프트", "hyper"),
    ("AMZN", 1018724, "아마존", "hyper"),
    ("GOOGL", 1652044, "알파벳", "hyper"),
]
SERIES_IDS = [f"AI:{k}:{t}" for t, *_ in COMPANIES for k in ("DD", "PD")]
KEEP_YEARS = 3
MIN_DAYS = 120  # 상장 직후는 최소 이 거래일 수가 쌓인 뒤부터

# 앞 태그 우선. 'lease'=True면 금융리스가 이미 포함된 태그
CURRENT_TAGS = [("LongTermDebtAndCapitalLeaseObligationsCurrent", True), ("DebtCurrent", False), ("LongTermDebtCurrent", False),
                ("ConvertibleNotesPayableCurrent", False)]
NONCURRENT_TAGS = [("LongTermDebtAndCapitalLeaseObligations", True), ("LongTermDebtNoncurrent", False), ("DebtNoncurrent", False),
                   ("ConvertibleDebtNoncurrent", False), ("ConvertibleNotesPayable", False), ("LongTermNotesPayable", False),
                   ("SeniorLongTermNotes", False)]
EXTRA_CURRENT = ["CommercialPaper", "ShortTermBorrowings"]  # LongTermDebtCurrent를 쓸 때만 더함(DebtCurrent엔 보통 포함)


def _instants(gaap: dict, tag: str) -> list[tuple[str, str, float]]:
    """[(공시일, 기준일, 값)] 같은 기준일은 가장 늦게 공시된 값"""
    best: dict[str, list] = {}  # 기준일 → [처음 공시일, 마지막 공시일, 마지막 값]
    for unit, facts in gaap.get(tag, {}).get("units", {}).items():
        if unit != "USD":
            continue
        for f in facts:
            if f.get("start") or not f.get("end") or not f.get("filed"):
                continue
            if f.get("form", "") not in ("10-Q", "10-K", "10-Q/A", "10-K/A", "20-F", "20-F/A", "6-K", "40-F"):
                continue
            e, fl = f["end"], f["filed"]
            # 기준일 값은 처음 공시된 날부터 알 수 있음 → 공시일은 가장 이른 것, 값은 가장 늦은 정정값
            b = best.setdefault(e, [fl, fl, float(f["val"])])
            b[0] = min(b[0], fl)
            if fl >= b[1]:
                b[1], b[2] = fl, float(f["val"])
    return sorted((b[0], e, b[2]) for e, b in best.items())


def _debt_points(gaap: dict) -> list[tuple[str, float]]:
    """[(공시일, 부도 기준점 F)] 기준일마다 하나"""
    cur = {t: {e: (f, v) for f, e, v in _instants(gaap, t)} for t, _ in CURRENT_TAGS}
    non = {t: {e: (f, v) for f, e, v in _instants(gaap, t)} for t, _ in NONCURRENT_TAGS}
    extra = {t: {e: v for _, e, v in _instants(gaap, t)} for t in EXTRA_CURRENT}
    lease_c = {e: v for _, e, v in _instants(gaap, "FinanceLeaseLiabilityCurrent")}
    lease_n = {e: v for _, e, v in _instants(gaap, "FinanceLeaseLiabilityNoncurrent")}
    ends = sorted({e for d in list(cur.values()) + list(non.values()) for e in d})
    out = []
    for e in ends:
        filed, c, n = None, 0.0, 0.0
        for t, has_lease in CURRENT_TAGS:
            if e in cur[t]:
                filed, c = cur[t][e]
                if not has_lease:
                    c += lease_c.get(e, 0.0)
                if t == "LongTermDebtCurrent":
                    c += sum(extra[x].get(e, 0.0) for x in EXTRA_CURRENT)
                break
        for t, has_lease in NONCURRENT_TAGS:
            if e in non[t]:
                f2, n = non[t][e]
                filed = min(filed, f2) if filed else f2
                if not has_lease:
                    n += lease_n.get(e, 0.0)
                break
        F = c + 0.5 * n
        if filed and F > 0:
            out.append((filed, F))
    return sorted(out)


def _shares(facts: dict) -> list[tuple[str, str, float]]:
    """[(공시일, 기준일, 보통주 수)]. 표지의 발행주식 수(dei) → 없으면 재무제표 발행주식 수 → 가중평균 주식 수(기본).
    종류주가 여러 개인 회사(메타·알파벳 등)는 dei 값이 클래스별(차원)이라 companyfacts에 안 실려 뒤 태그로 감."""
    by_accn: dict[str, list] = defaultdict(list)
    for f in facts.get("dei", {}).get("EntityCommonStockSharesOutstanding", {}).get("units", {}).get("shares", []):
        by_accn[f["accn"]].append(f)
    out = []
    for fs in by_accn.values():
        end = max(f["end"] for f in fs)
        same = [f for f in fs if f["end"] == end]
        out.append((min(f["filed"] for f in same), end, sum(float(f["val"]) for f in same)))
    if out:
        return sorted(out)
    gaap = facts.get("us-gaap", {})
    for tag in ("CommonStockSharesOutstanding", "WeightedAverageNumberOfSharesOutstandingBasic"):
        best: dict[str, tuple[str, float]] = {}
        for f in gaap.get(tag, {}).get("units", {}).get("shares", []):
            if f.get("form", "") not in ("10-Q", "10-K", "10-Q/A", "10-K/A", "20-F", "6-K"):
                continue
            if f.get("start") and not 60 <= (dt.date.fromisoformat(f["end"]) - dt.date.fromisoformat(f["start"])).days <= 100:
                continue  # 가중평균은 분기 값만
            e = f["end"]
            if e not in best or f["filed"] < best[e][0]:
                best[e] = (f["filed"], float(f["val"]))
        if best:
            return sorted((fl, e, v) for e, (fl, v) in best.items())
    return []


def _yahoo(ticker: str) -> tuple[list[tuple[str, float]], dict[str, float]]:
    r = requests.get(YAHOO.format(ticker), headers=UA, timeout=30)
    r.raise_for_status()
    res = r.json()["chart"]["result"][0]
    closes = res["indicators"]["quote"][0]["close"]
    days = [(dt.datetime.utcfromtimestamp(t).date().isoformat(), c) for t, c in zip(res["timestamp"], closes) if c]
    splits = {dt.datetime.utcfromtimestamp(int(s["date"])).date().isoformat(): s["numerator"] / s["denominator"]
              for s in (res.get("events", {}).get("splits", {}) or {}).values()}
    return days, splits


def _ncdf(x: float) -> float:
    return 0.5 * math.erfc(-x / math.sqrt(2))


def compute(days: list[tuple[str, float]], splits: dict[str, float], shares: list, debt: list) -> dict[str, tuple[float, float]]:
    """{날짜: (DD, PD%)}"""
    out = {}
    rets = [math.log(days[i][1] / days[i - 1][1]) for i in range(1, len(days))]
    since = (dt.date.today() - dt.timedelta(days=365 * KEEP_YEARS)).isoformat()
    si = di = 0
    cur_sh = cur_F = None
    for i in range(len(days)):
        d, px = days[i]
        while si < len(shares) and shares[si][0] <= d:
            _, end, n = shares[si]
            cur_sh = n * math.prod(r for sd, r in splits.items() if sd > end)  # 기준일 뒤 분할만큼 맞춤
            si += 1
        while di < len(debt) and debt[di][0] <= d:
            cur_F = debt[di][1]
            di += 1
        if d < since or i < MIN_DAYS or not cur_sh or not cur_F:
            continue
        win = rets[max(0, i - 252):i]
        mean = sum(win) / len(win)
        sig_e = math.sqrt(sum((x - mean) ** 2 for x in win) / (len(win) - 1) * 252)
        r = px / days[max(0, i - 252)][1] - 1
        E, F = px * cur_sh, cur_F
        V = E + F
        sig_v = E / V * sig_e + F / V * (0.05 + 0.25 * sig_e)
        dd = (math.log(V / F) + (r - 0.5 * sig_v ** 2)) / sig_v
        out[d] = (round(dd, 3), round(_ncdf(-dd) * 100, 4))
    return out


def collect() -> None:
    fails = []
    for ticker, cik, name, _ in COMPANIES:
        try:
            r = requests.get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json", headers=SEC_HEADERS, timeout=(10, 60))
            r.raise_for_status()
            facts = r.json()["facts"]
            gaap = facts.get("us-gaap", {})
            debt, shares = _debt_points(gaap), _shares(facts)
            if not debt or not shares:
                raise RuntimeError(f"차입금 {len(debt)}개·주식 수 {len(shares)}개(SEC 태그 없음)")
            days, splits = _yahoo(ticker)
            pts = compute(days, splits, shares, debt)
            if not pts:
                raise RuntimeError("계산된 날 없음")
            for key, idx, label, unit in (("DD", 0, "부도거리", "σ"), ("PD", 1, "1년 부도확률(Merton)", "%")):
                sid = f"AI:{key}:{ticker}"
                db.upsert("macro_series", [{"series_id": sid, "source": "SEC·Yahoo", "name": f"{name} {label}", "unit": unit, "country": "US"}])
                db.delete("macro_observations", f"series_id=eq.{sid}")
                db.upsert("macro_observations", [{"series_id": sid, "date": d, "value": v[idx]} for d, v in sorted(pts.items())])
            last = max(pts)
            print(f"[부도 위험] {ticker}: {len(pts)}일 {min(pts)}~{last}, DD {pts[last][0]}, PD {pts[last][1]}% "
                  f"(F {debt[-1][1] / 1e9:.1f}십억$, 주식 {shares[-1][2] / 1e6:.0f}백만)", flush=True)
        except Exception as e:
            print(f"[부도 위험] {ticker} 실패: {e}", flush=True)
            fails.append(ticker)
    if len(fails) == len(COMPANIES):
        raise RuntimeError("모든 회사 계산 실패")
