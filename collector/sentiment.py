"""심리 지표 수집: 공포탐욕지수(미국 CNN·자체 계산)와 신용융자 잔고(금융투자협회).

- 미국(S&P 500): CNN Fear & Greed 지수를 그대로 받음.
- NASDAQ·KOSPI·KOSDAQ: 공개된 지수가 없어 CNN 방식을 따라 직접 계산함 (fear_greed 참고).
  공통: 모멘텀(125일선 괴리), 강도(52주 범위 위치), 변동성(VXN·실현 변동성의 50일 평균 대비), 안전자산 선호(20일 주식−국채 수익률)
  NASDAQ: + 정크본드 수요(하이일드 스프레드). KOSPI·KOSDAQ: + 신용융자 20일 증가율, 외국인+기관 20일 순매수.
- 신용융자 잔고: 금융투자협회 종합통계(freesis) 유가증권·코스닥 신용거래융자, 조원.
  2026-12-07부터 kofia.or.kr 전체가 GitHub Actions(해외 IP)에서 접속 시간 초과 → 공공데이터포털
  금융위원회_금융투자협회종합통계정보 getGrantingOfCreditBalanceInfo로 대신 받음(DATA_GO_KR_KEY, 활용신청 필요).
- 4대 지수 MDD: S&P 500·NASDAQ·KOSPI·KOSDAQ 종가가 그때까지의 사상 최고 종가보다 몇 % 아래인지 (0이면 신고가).
"""

import datetime as dt
import io
import math
import os
import urllib.parse

import pandas as pd
import requests
import yfinance as yf

import db

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}

CNN_ID = "CNN:FEAR_GREED"
# (시리즈 id, 이름, Yahoo 지수, 변동성 지수 또는 None=실현 변동성)
OWN_INDEXES = [
    ("FG:NASDAQ", "NASDAQ 공포탐욕지수 (자체 계산)", "^IXIC", "^VXN"),
    ("FG:KOSPI", "KOSPI 공포탐욕지수 (자체 계산)", "^KS11", None),
    ("FG:KOSDAQ", "KOSDAQ 공포탐욕지수 (자체 계산)", "^KQ11", None),
]
CREDIT = [("KOFIA:CREDIT_KOSPI", "KOSPI 신용융자 잔고"), ("KOFIA:CREDIT_KOSDAQ", "KOSDAQ 신용융자 잔고")]
# 고점 대비 하락률(MDD). 공포탐욕에 쓰는 4대 지수
MDD_INDEXES = [
    ("MDD:SPX", "S&P 500", "^GSPC", "US"),
    ("MDD:NASDAQ", "NASDAQ", "^IXIC", "US"),
    ("MDD:KOSPI", "KOSPI", "^KS11", "KR"),
    ("MDD:KOSDAQ", "KOSDAQ", "^KQ11", "KR"),
]
SERIES_IDS = [CNN_ID] + [s[0] for s in OWN_INDEXES] + [s[0] for s in CREDIT] + [s[0] for s in MDD_INDEXES]


def _save(series_id: str, name: str, unit: str, country: str, points: dict[str, float]) -> None:
    db.upsert("macro_series", [{"series_id": series_id, "source": series_id.split(":")[0], "name": name, "unit": unit, "country": country}])
    db.upsert("macro_observations", [{"series_id": series_id, "date": d, "value": v} for d, v in sorted(points.items())])


def collect_cnn(start: dt.date) -> None:
    r = requests.get(
        f"https://production.dataviz.cnn.io/index/fearandgreed/graphdata/{start.isoformat()}",
        headers={**UA, "Referer": "https://edition.cnn.com/", "Origin": "https://edition.cnn.com"},
        timeout=30,
    )
    r.raise_for_status()
    d = r.json()
    points = {
        dt.datetime.fromtimestamp(p["x"] / 1000, dt.timezone.utc).date().isoformat(): round(p["y"], 1)
        for p in d["fear_and_greed_historical"]["data"]
    }
    now = d["fear_and_greed"]
    points[now["timestamp"][:10]] = round(now["score"], 1)
    _save(CNN_ID, "미국 공포탐욕지수 (CNN, S&P 500 기준)", "점", "US", points)
    first = db.select("macro_observations", f"select=date&series_id=eq.{CNN_ID}&order=date&limit=1") if db.URL else []
    if not first or first[0]["date"] > "2011-02-01":
        # CNN 서버는 최근 기간만 줌(옛 날짜로 요청하면 500) → 이전 이력은 공개 보관본으로 한 번 채움
        old = cnn_archive()
        old = _thin(old[old.index < dt.date.today() - dt.timedelta(days=DAILY_DAYS)])
        _save(CNN_ID, "미국 공포탐욕지수 (CNN, S&P 500 기준)", "점", "US", {d.isoformat(): round(float(v), 1) for d, v in old.items()})
        print(f"[CNN] 보관본 이력 {old.index[0]}~{old.index[-1]} {len(old)}개 저장")


# CNN 공식 이력 보관본: 2011-01~2021-01은 여러 사이트 수집본을 합친 값(정수), 2021-02~는 CNN 서버 값 그대로 (매 평일 갱신)
CNN_ARCHIVE = "https://raw.githubusercontent.com/whit3rabbit/fear-greed-data/main/fear-greed.csv"


def cnn_archive() -> pd.Series:
    df = pd.read_csv(io.StringIO(requests.get(CNN_ARCHIVE, timeout=60).text))
    s = pd.Series(df["Fear Greed"].astype(float).values, index=pd.to_datetime(df["Date"]).dt.date).dropna()
    return s[~s.index.duplicated(keep="last")].sort_index()


LONG_YEARS = 20  # 심리 지표 장기 이력 (MDD와 같음)
DAILY_DAYS = 1100  # 최근 3년은 일별, 그 전은 주별 마지막 거래일만 저장


def _thin(s: pd.Series) -> pd.Series:
    """주마다 마지막 거래일 값만 남김."""
    week = pd.Series(["%d-%02d" % d.isocalendar()[:2] for d in s.index], index=s.index)
    return s[~week.duplicated(keep="last")]


def _long_points(s: pd.Series) -> dict[str, float]:
    today = dt.date.today()
    s = s[s.index >= today - dt.timedelta(days=365 * LONG_YEARS + 5)]
    daily_since = today - dt.timedelta(days=DAILY_DAYS)
    s = pd.concat([_thin(s[s.index < daily_since]), s[s.index >= daily_since]])
    return {d.isoformat(): round(float(v), 1) for d, v in s.items()}


def _db_series(series_id: str) -> pd.Series:
    out, off = {}, 0
    while True:  # PostgREST는 한 번에 1000행까지
        rows = db.select("macro_observations", f"select=date,value&series_id=eq.{series_id}&order=date&limit=1000&offset={off}")
        out.update({dt.date.fromisoformat(r["date"]): r["value"] for r in rows if r["value"] is not None})
        if len(rows) < 1000:
            return pd.Series(out, dtype=float).sort_index()
        off += 1000


Z_WINDOW, Z_MIN = 756, 252  # 각 항목을 최근 3년과 비교 (이력이 짧으면 1년부터)


def _rank(x: pd.Series, window: int = Z_WINDOW) -> pd.Series:
    # 오늘 값이 최근 기간 값 중 몇 %보다 큰지 (0~100)
    return x.rolling(window, min(Z_MIN, window)).apply(lambda v: (v[:-1] < v[-1]).mean() * 100, raw=True)


def _z(x: pd.Series) -> pd.Series:
    # 평소(최근 3년 중앙값)보다 표준편차 몇 배 벗어났는지. 극단값 하나가 전체를 끌지 않게 ±3에서 자름
    m, sd = x.rolling(Z_WINDOW, Z_MIN).median(), x.rolling(Z_WINDOW, Z_MIN).std()
    return ((x - m) / sd).clip(-3, 3)


def _norm_cdf(z: pd.Series) -> pd.Series:
    return 0.5 * (1 + (z / math.sqrt(2)).map(math.erf))


def price_parts(close: pd.Series, vol: pd.Series, bond: pd.Series | None) -> dict[str, pd.Series]:
    """가격으로 만드는 항목. 값이 클수록 탐욕 쪽."""
    hi, lo = close.rolling(252).max(), close.rolling(252).min()
    parts = {
        "모멘텀": close / close.rolling(125).mean() - 1,  # CNN: S&P 500의 125일선 괴리
        "강도": (close - lo) / (hi - lo),  # CNN: 52주 신고가·신저가 종목 수 → 지수의 52주 범위 위치로 대신
        "변동성": -(vol / vol.rolling(50).mean() - 1),  # CNN: VIX의 50일 평균 대비. 높을수록 공포
    }
    if bond is not None and len(bond.dropna()) > 300:
        b = bond.reindex(close.index).ffill()
        parts["안전자산"] = close.pct_change(20) - b.pct_change(20)  # CNN: 20일 주식−국채 수익률 차
    return parts


def _combine(scores: pd.DataFrame, min_parts: int) -> pd.Series:
    return scores.mean(axis=1).where(scores.notna().sum(axis=1) >= min_parts).dropna()


def fear_greed(parts: dict[str, pd.Series], method: str = "rank3y", min_parts: int = 3) -> pd.Series:
    """항목마다 0~100 점수로 바꿔 평균 (CNN도 항목별 점수를 같은 비중으로 평균함).

    rank3y(채택): 최근 3년 중 오늘 값의 백분위. 분포가 한쪽으로 치우친 항목(급락은 짧고 상승은 긴 모멘텀 등)도 고르게 펴짐.
    rank1y: 최근 1년 백분위(예전 기간). z: 3년 중앙값 대비 표준편차 배수를 정규분포 백분위로.
    """
    if method == "z":
        scores = pd.concat({k: _norm_cdf(_z(v)) * 100 for k, v in parts.items()}, axis=1)
    else:
        w = 252 if method == "rank1y" else Z_WINDOW
        scores = pd.concat({k: _rank(v, w) for k, v in parts.items()}, axis=1)
    return _combine(scores, min_parts)


def fear_greed_v1(close: pd.Series, vol: pd.Series) -> pd.Series:
    """예전 방식(2026-11 이전, 비교용): 125일선 괴리·52주 위치·RSI14·변동성 수준을 1년 백분위로 바꿔 평균."""
    def rank(s: pd.Series) -> pd.Series:
        return s.rolling(252).apply(lambda x: (x[:-1] < x[-1]).mean() * 100, raw=True)
    ma = close.rolling(125).mean()
    hi, lo = close.rolling(252).max(), close.rolling(252).min()
    diff = close.diff()
    up = diff.clip(lower=0).ewm(alpha=1 / 14, adjust=False).mean()
    down = (-diff.clip(upper=0)).ewm(alpha=1 / 14, adjust=False).mean()
    parts = [rank(close / ma - 1), rank((close - lo) / (hi - lo)), rank(100 - 100 / (1 + up / down)), 100 - rank(vol)]
    return pd.concat(parts, axis=1).mean(axis=1, skipna=False).dropna()


def _closes(symbol: str, start: dt.date) -> pd.Series:
    df = yf.Ticker(symbol).history(start=start.isoformat(), auto_adjust=False)
    if df.empty:
        raise RuntimeError(f"Yahoo {symbol} 데이터 없음")
    s = df["Close"].dropna()
    s = s[~s.index.duplicated(keep="last")]
    s.index = s.index.date
    return s


def _try(name: str, fn):
    # 보조 항목은 출처가 막혀도 나머지 항목으로 계산
    try:
        s = fn()
        return s if s is not None and len(s.dropna()) else None
    except Exception as e:
        print(f"[공포탐욕] {name} 건너뜀: {e}")
        return None


def _fred(series: str, start: dt.date) -> pd.Series:
    key = os.environ.get("FRED_API_KEY")
    if not key:
        raise RuntimeError("FRED_API_KEY 없음")
    r = requests.get(
        "https://api.stlouisfed.org/fred/series/observations",
        params={"series_id": series, "api_key": key, "file_type": "json", "observation_start": start.isoformat()},
        timeout=30,
    )
    r.raise_for_status()
    obs = [(dt.date.fromisoformat(o["date"]), float(o["value"])) for o in r.json()["observations"] if o["value"] != "."]
    return pd.Series(dict(obs)).sort_index()


def _credit_series(market: str) -> pd.Series:
    # 신용융자 수집(collect_credit)이 먼저 저장한 값을 씀
    return _db_series(CREDIT[{"KOSPI": 0, "KOSDAQ": 1}[market]][0])


def _flows_series(market: str) -> pd.Series:
    rows = db.select("market_flows", f"select=date,foreigner,institution&market=eq.{market}&order=date.desc&limit=2000")
    s = pd.Series({dt.date.fromisoformat(r["date"]): (r["foreigner"] or 0) + (r["institution"] or 0) for r in rows})
    return s.sort_index()


def own_inputs(symbol: str, vol_symbol: str | None, start: dt.date) -> dict[str, pd.Series]:
    """지수 하나의 공포탐욕 항목 전부. start는 계산용으로 충분히 앞(5년 이상)."""
    close = _closes(symbol, start)
    if vol_symbol:
        vol = _closes(vol_symbol, start).reindex(close.index).ffill()
    else:  # 한국은 공개 변동성 지수(VKOSPI)를 받을 곳이 없어 20일 실현 변동성
        vol = close.pct_change().rolling(20).std()
    korea = symbol.startswith("^K")
    # 국채: 미국은 IEF(7~10년물 ETF), 한국은 KOSEF 국고채10년 ETF
    bond = _try("국채 ETF", lambda: _closes("148070.KS" if korea else "IEF", start))
    parts = price_parts(close, vol, bond)
    if korea:
        market = "KOSPI" if symbol == "^KS11" else "KOSDAQ"
        credit = _try("신용융자", lambda: _credit_series(market))
        if credit is not None:
            parts["신용융자"] = credit.reindex(close.index).ffill().pct_change(20)  # 빚내서 사는 돈이 빨리 늘면 탐욕
        flows = _try("수급", lambda: _flows_series(market))
        if flows is not None:
            parts["수급"] = flows.reindex(close.index).rolling(20, min_periods=15).sum()  # 외국인+기관 20일 순매수(억원)
    else:
        # CNN: 정크본드 수요. 하이일드 스프레드(BAMLH0A0HYM2)는 FRED가 최근 3년만 줘서(ICE 라이선스)
        # 1986년부터 있는 무디스 Baa 회사채−10년물 금리차로 대신함. 스프레드가 좁을수록 탐욕
        cs = _try("회사채 스프레드", lambda: _fred("BAA10Y", start))
        if cs is not None:
            parts["회사채"] = -cs.reindex(close.index).ffill()
    return {k: v.reindex(close.index) for k, v in parts.items()} | {"_close": close, "_vol": vol}


OWN_DAYS = 1100  # 비교(compare) 기본 기간
FETCH_START = dt.date(1995, 1, 1)  # 20년 저장 + 3년 백분위 + 52주 범위를 계산할 만큼 앞에서부터


def collect_own(start: dt.date) -> None:
    # 계산 방식이 바뀌어도 화면 전체가 같은 방식이 되게 매번 20년치를 다시 저장
    for series_id, name, symbol, vol_symbol in OWN_INDEXES:
        inp = own_inputs(symbol, vol_symbol, FETCH_START)
        parts = {k: v for k, v in inp.items() if not k.startswith("_")}
        score = fear_greed(parts)
        starts = ", ".join(f"{k} {v.dropna().index[0]}" for k, v in parts.items() if len(v.dropna()))
        print(f"[공포탐욕] {name}: 항목 시작일 {starts} / 점수 {score.index[0]}~ / 현재 {score.iloc[-1]:.1f}")
        points = _long_points(score)
        # 예전에 일별로 저장된 3년 이전 값은 지우고 주별로 다시 씀
        db.delete("macro_observations", f"series_id=eq.{series_id}&date=lt.{(dt.date.today() - dt.timedelta(days=DAILY_DAYS)).isoformat()}")
        _save(series_id, name, "점", "KR" if "KOS" in series_id else "US", points)


def _stats(s: pd.Series) -> str:
    return f"현재 {s.iloc[-1]:5.1f} | 평균 {s.mean():4.1f} 표준편차 {s.std():4.1f} | 25↓ {(s <= 25).mean() * 100:3.0f}% 75↑ {(s >= 75).mean() * 100:3.0f}%"


def compare(_start: dt.date | None = None) -> None:
    """시험용(only="공포탐욕 비교"): 계산 결과를 출력만 하고 저장하지 않음.

    S&P 500에 같은 계산을 해 CNN 지수(2011~ 보관본)와 얼마나 비슷한지(상관계수·평균 차이)를 최근 3년·전체로 봄.
    """
    cnn = _try("CNN", cnn_archive)
    since3 = dt.date.today() - dt.timedelta(days=OWN_DAYS)
    for name, symbol, vol_symbol in [("S&P 500", "^GSPC", "^VIX")] + [(n.split()[0], s, v) for _, n, s, v in OWN_INDEXES]:
        inp = own_inputs(symbol, vol_symbol, FETCH_START)
        parts = {k: v for k, v in inp.items() if not k.startswith("_")}
        print(f"\n== {name} (항목: {', '.join(f'{k} {v.dropna().index[0]}~' for k, v in parts.items() if len(v.dropna()))}) ==")
        for m in ["rank3y", "rank1y"]:
            v = fear_greed(parts, m)
            for label, since in [("최근 3년", since3), ("2011~", dt.date(2011, 1, 1)), ("전체", dt.date(1900, 1, 1))]:
                sr = v[v.index >= since]
                line = f"  {m} {label:6s} ({sr.index[0]}~): {_stats(sr)}"
                if name == "S&P 500" and cnn is not None:
                    j = pd.concat([sr, cnn], axis=1, join="inner").dropna()
                    line += f" | CNN 대비 상관 {j.iloc[:, 0].corr(j.iloc[:, 1]):.2f}, 평균 차이 {(j.iloc[:, 0] - j.iloc[:, 1]).abs().mean():.1f}점"
                print(line)
        if name == "S&P 500" and cnn is not None:
            print(f"  CNN 2011~: {_stats(cnn)}")
        # 큰 하락장 저점 근처 값 (장기 이력이 말이 되는지)
        v = fear_greed(parts)
        for d in ["2008-10-10", "2011-08-08", "2015-08-24", "2018-12-24", "2020-03-16", "2022-06-16", "2022-10-12", "2025-04-08"]:
            x = v[v.index <= dt.date.fromisoformat(d)]
            if len(x):
                c = cnn[cnn.index <= dt.date.fromisoformat(d)].iloc[-1] if name == "S&P 500" and cnn is not None and cnn.index[0] <= dt.date.fromisoformat(d) else None
                print(f"    {d}: {x.iloc[-1]:5.1f}" + (f" (CNN {c:.0f})" if c is not None else ""))


def _freesis_rows(start: dt.date) -> dict[str, tuple[float, float]]:
    """금융투자협회 freesis. {날짜: (KOSPI, KOSDAQ) 조원}"""
    out = {}
    s = start
    while s <= dt.date.today():  # 한 번에 1년씩 나눠 요청
        e = min(s + dt.timedelta(days=365), dt.date.today())
        r = requests.post(
            "https://freesis.kofia.or.kr/meta/getMetaDataList.do",
            headers={**UA, "Content-Type": "application/json", "Referer": "https://freesis.kofia.or.kr/"},
            json={"dmSearch": {"tmpV40": "1000000", "tmpV41": "1", "tmpV1": "D", "tmpV45": s.strftime("%Y%m%d"), "tmpV46": e.strftime("%Y%m%d"), "OBJ_NM": "STATSCU0100000070BO"}},
            timeout=(10, 60),  # 막혀 있을 때 오래 기다리지 않게 접속은 10초
        )
        r.raise_for_status()
        for x in r.json().get("ds1") or []:
            d = x["TMPV1"]
            # 원 자료 단위는 백만원 → 조원
            out[f"{d[:4]}-{d[4:6]}-{d[6:]}"] = (round((x.get("TMPV3") or 0) / 1e6, 2), round((x.get("TMPV4") or 0) / 1e6, 2))
        s = e + dt.timedelta(days=1)
    return out


def _to_trillion(v: float) -> float:
    """단위가 문서에 안 나와서 크기로 판단: 신용융자 잔고는 시장별 수 조~수십 조원."""
    for div in (1e12, 1e6, 1e4, 1):  # 원, 백만원, 억원, 조원
        if 0.3 <= v / div < 300:
            return round(v / div, 2)
    return float("nan")


def _datago_rows(start: dt.date) -> dict[str, tuple[float, float]]:
    """공공데이터포털 금융위원회_금융투자협회종합통계정보 신용공여잔고추이. {날짜: (KOSPI, KOSDAQ) 조원}"""
    key = urllib.parse.unquote(os.environ.get("DATA_GO_KR_KEY", ""))
    if not key:
        raise RuntimeError("DATA_GO_KR_KEY 없음")
    out, page = {}, 1
    while True:
        r = requests.get(
            "https://apis.data.go.kr/1160100/service/GetKofiaStatisticsInfoService/getGrantingOfCreditBalanceInfo",
            params={"serviceKey": key, "resultType": "json", "numOfRows": 1000, "pageNo": page, "beginBasDt": start.strftime("%Y%m%d")},
            timeout=60,
        )
        if "SERVICE_KEY_IS_NOT_REGISTERED" in r.text:
            raise RuntimeError("공공데이터포털에서 '금융위원회_금융투자협회종합통계정보' 활용신청이 안 된 키")
        r.raise_for_status()
        body = r.json()["response"]["body"]
        items = (body.get("items") or {}).get("item") or []
        if isinstance(items, dict):
            items = [items]
        if page == 1 and items:
            print(f"[신용융자] 공공데이터 항목: {items[0]}")
        for x in items:
            # 신용거래융자 유가증권·코스닥 칸 (이름에 Scrs/Kosdaq). 전체(Whl)·대주(Lndr)는 안 씀
            fing = {k: v for k, v in x.items() if k.lower().startswith("crdtrfing")}
            kospi = next((v for k, v in fing.items() if "scrs" in k.lower() or "kospi" in k.lower() or "stk" in k.lower()), None)
            kosdaq = next((v for k, v in fing.items() if "kosdaq" in k.lower() or "ksdq" in k.lower()), None)
            if kospi is None or kosdaq is None:
                raise RuntimeError(f"공공데이터 신용융자 칸을 못 찾음: {sorted(x)}")
            d = str(x["basDt"])
            out[f"{d[:4]}-{d[4:6]}-{d[6:8]}"] = (_to_trillion(float(kospi)), _to_trillion(float(kosdaq)))
        if page * 1000 >= int(body.get("totalCount") or 0):
            return out
        page += 1


def _credit_rows(start: dt.date) -> dict[str, tuple[float, float]]:
    """금융투자협회 freesis 먼저, 안 되면 공공데이터포털."""
    errors = []
    for name, fn in [("금융투자협회", _freesis_rows), ("공공데이터포털", _datago_rows)]:
        try:
            rows = fn(start)
            if rows:
                return rows
            errors.append(f"{name}: 데이터 없음")
        except Exception as e:
            errors.append(f"{name}: {str(e)[:200]}")
            print(f"[신용융자] {name} 실패 → 다음 출처: {str(e)[:200]}")
    raise RuntimeError(" / ".join(errors))


CREDIT_STALE_DAYS = 30  # 출처가 막혀도 저장된 값이 이만큼 최근이면 전체 수집을 실패로 만들지 않음


def collect_credit(start: dt.date) -> None:
    stored = db.select("macro_observations", f"select=date&series_id=eq.{CREDIT[0][0]}&order=date&limit=1") if db.URL else []
    if not stored or stored[0]["date"] > (dt.date.today() - dt.timedelta(days=365 * LONG_YEARS - 30)).isoformat():
        # 장기 이력이 비어 있으면 출처가 주는 만큼 20년 전부터 요청 (출처가 막혀 있으면 아래에서 실패 처리)
        start = min(start, dt.date.today() - dt.timedelta(days=365 * LONG_YEARS))
    try:
        rows = _credit_rows(start)
    except Exception as e:
        last = db.select("macro_observations", f"select=date&series_id=eq.{CREDIT[0][0]}&order=date.desc&limit=1") if db.URL else []
        last_day = dt.date.fromisoformat(last[0]["date"]) if last else None
        if last_day and (dt.date.today() - last_day).days <= CREDIT_STALE_DAYS:
            print(f"[신용융자] 경고: 받지 못함, 저장된 마지막 값 {last_day} 유지 ({CREDIT_STALE_DAYS}일 넘으면 실패 처리): {e}")
            return
        raise
    for i, (series_id, name) in enumerate(CREDIT):
        points = {d: v[i] for d, v in rows.items() if v[i] and v[i] == v[i]}
        _save(series_id, name, "조원", "KR", points)
    print(f"[신용융자] {len(rows)}일 저장, 마지막 {max(rows)}")


# Yahoo 이력 시작 전의 사상 최고 종가. KOSDAQ은 Yahoo가 2000-10부터라 닷컴 고점(2000-03-10)이 빠져 있음
PRIOR_PEAK = {"^KQ11": 2834.40}


def drawdown(close: pd.Series, prior_peak: float = 0) -> pd.Series:
    """사상 최고 종가 대비 하락률(%). 0 = 신고가."""
    return (close / close.cummax().clip(lower=prior_peak) - 1) * 100


MDD_YEARS = 20  # 장기 흐름을 보려고 20년치 저장 (최근 3년은 일별, 그 전은 주별 마지막 날)


def collect_mdd(start: dt.date) -> None:
    today = dt.date.today()
    since, daily_since = today - dt.timedelta(days=365 * MDD_YEARS + 5), today - dt.timedelta(days=1100)
    for series_id, name, symbol, country in MDD_INDEXES:
        # 고점은 전체 이력에서 찾아야 해서 상장 이후 전부 받음
        df = yf.Ticker(symbol).history(period="max", auto_adjust=False)
        if df.empty:
            raise RuntimeError(f"Yahoo {symbol} 데이터 없음")
        close = df["Close"].dropna()
        close = close[close > 0]
        close.index = close.index.date
        dd = drawdown(close, PRIOR_PEAK.get(symbol, 0))
        dd = dd[dd.index >= since]
        old = dd[dd.index < daily_since]
        week = pd.Series(["%d-%02d" % d.isocalendar()[:2] for d in old.index], index=old.index)
        old = old[~week.duplicated(keep="last")]  # 주마다 마지막 거래일
        dd = pd.concat([old, dd[dd.index >= daily_since]])
        print(f"[MDD] {name}: Yahoo 이력 {close.index[0]}~, 최고 {max(close.max(), PRIOR_PEAK.get(symbol, 0)):.2f}, 현재 {dd.iloc[-1]:.1f}%, 20년 최저 {dd.min():.1f}%({dd.idxmin()}), {len(dd)}개")
        _save(series_id, f"{name} 고점 대비 하락률(MDD)", "%", country, {d.isoformat(): round(float(v), 2) for d, v in dd.items()})


def collect(start: dt.date) -> None:
    failed = []
    for name, job in [("CNN", collect_cnn), ("신용융자", collect_credit), ("자체 공포탐욕", collect_own), ("MDD", collect_mdd)]:
        try:
            job(start)
        except Exception as e:  # 한 출처가 막혀도 나머지는 저장
            print(f"[심리 지표 {name}] 실패: {e}")
            failed.append(name)
    if failed:
        raise RuntimeError(f"심리 지표 실패: {', '.join(failed)}")

