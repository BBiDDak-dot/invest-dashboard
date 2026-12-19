"""AI 사이클 지표 수집 → macro 테이블(series_id 접두어 AI:).

- OpenRouter 토큰 사용량: 공식 Data API(rankings-daily, 2025-01-01부터, 상위 50개 모델+기타의 일별 토큰).
  OPENROUTER_API_KEY(무료 계정 키도 됨)가 있어야 함. 날마다 최근 7일 합계(롤링)로 저장해 어제까지 매일 갱신.
    AI:OR_TOKENS          날짜별 최근 7일 총 토큰(조 토큰)
    AI:OR_SHARE:{개발사}   최근 7일 토큰 점유율(%), OpenAI·Anthropic·Google + 최근 8주 상위 순 총 7곳 + 기타
  매번 2025-01-01부터 통째로 다시 계산함(요청 2~3번).
- 하이퍼스케일러 설비투자(CAPEX): SEC companyfacts의 유형자산 취득(현금흐름표). 분기 보고서는 연초부터 누적이라 빼서 분기값을 만듦.
    AI:CAPEX:{티커}  분기 CAPEX(십억$), AI:CAPEX:TOTAL 5사 합계(같은 달력 분기로 묶음)
  같은 파일에서 영업활동현금흐름(OCF)도 같이 저장. FCF(OCF−CAPEX)는 화면에서 계산.
    AI:OCF:{티커}    분기 OCF(십억$), AI:OCF:TOTAL 5사 합계
- TSMC 월매출: 대만 공시시스템(MOPS) 월별 상장사 매출 표에서 2330 행. 단위 십억 대만달러.
    AI:TSMC_REV  월매출, AI:TSMC_YOY 전년 같은 달 대비 %
- Ramp AI Index(Ramp Economics Lab, 미국 기업 API 결제 데이터): ramp.com/data/ai-index 페이지가 부르는 JSON
  (token-data/tokenVolumes·tokenPrices, 키 불필요, 2025-01~). 사용자 요청으로 두 차트만 수집.
    AI:RAMP_MODEL:{순위-모델}  모델별 기업 토큰 사용량 지수(토~금 주간, 최근 4주 상위 8개 + 99-other)
    AI:RAMP_PRICE:{blend|openai|anthropic}  100만 토큰당 평균 단가($, 입력·출력·캐시 합산, 일별)
"""

import datetime as dt
import os
import re
from collections import defaultdict

import requests

import db

OR_KEY = os.environ.get("OPENROUTER_API_KEY", "")
OR_URL = "https://openrouter.ai/api/v1/datasets/rankings-daily"
OR_START = dt.date(2025, 1, 1)
OR_TOP = 7  # 개발사 선 개수(기타 제외)
OR_ALWAYS = ["openai", "anthropic", "google"]  # 순위와 상관없이 항상 따로 보여줄 개발사
AUTHOR_NAMES = {
    "openai": "OpenAI", "anthropic": "Anthropic", "google": "Google", "x-ai": "xAI", "deepseek": "DeepSeek",
    "qwen": "Qwen(알리바바)", "meta-llama": "Meta", "mistralai": "Mistral", "moonshotai": "Moonshot(Kimi)",
    "z-ai": "Zhipu(GLM)", "minimax": "MiniMax", "tencent": "Tencent", "nvidia": "NVIDIA", "other": "기타",
}

SEC_HEADERS = {"User-Agent": "invest-dashboard admin@example.com"}
CAPEX_COS = [  # (티커, CIK, 이름)
    ("MSFT", 789019, "마이크로소프트"),
    ("GOOGL", 1652044, "알파벳"),
    ("AMZN", 1018724, "아마존"),
    ("META", 1326801, "메타"),
    ("ORCL", 1341439, "오라클"),
]
CAPEX_TAGS = ["PaymentsToAcquirePropertyPlantAndEquipment", "PaymentsToAcquireProductiveAssets"]
OCF_TAGS = ["NetCashProvidedByUsedInOperatingActivities", "NetCashProvidedByUsedInOperatingActivitiesContinuingOperations"]
CAPEX_FROM = dt.date(2020, 1, 1)

MOPS_URL = "https://mopsov.twse.com.tw/nas/t21/sii/t21sc03_{roc}_{m}_0.html"
TSMC_MONTHS = 60


def _save(series_id: str, source: str, name: str, unit: str, points: dict[str, float], replace=True) -> None:
    db.upsert("macro_series", [{"series_id": series_id, "source": source, "name": name, "unit": unit, "country": "US"}])
    if replace:
        db.delete("macro_observations", f"series_id=eq.{series_id}")
    db.upsert("macro_observations", [{"series_id": series_id, "date": d, "value": round(v, 4)} for d, v in sorted(points.items())])


# ---------- OpenRouter ----------

def _or_rows() -> list[dict]:
    rows, start, today = [], OR_START, dt.date.today()
    while start < today:
        end = min(start + dt.timedelta(days=365), today - dt.timedelta(days=1))
        r = requests.get(OR_URL, params={"start_date": start.isoformat(), "end_date": end.isoformat()},
                         headers={"Authorization": f"Bearer {OR_KEY}"}, timeout=60)
        if r.status_code != 200:
            raise RuntimeError(f"OpenRouter {r.status_code}: {r.text[:200]}")
        data = r.json().get("data") or []
        print(f"OpenRouter {start}~{end}: {len(data)}행", flush=True)
        rows += data
        start = end + dt.timedelta(days=1)
    return rows


def collect_openrouter() -> None:
    """일별 토큰을 받아 날마다 '최근 7일 합계'로 저장 (주간 합계를 기다리지 않고 어제까지 매일 갱신,
    요일 효과(주말 감소)는 7일 합으로 없어져 진행 중인 주가 작게 보이는 왜곡이 없음)"""
    if not OR_KEY:
        print("OPENROUTER_API_KEY 없음 → OpenRouter 토큰 건너뜀")
        return
    day_tok: dict[dt.date, float] = defaultdict(float)
    day_author: dict[dt.date, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for row in _or_rows():
        d = dt.date.fromisoformat(row["date"][:10])
        tok = float(row.get("total_tokens") or 0)
        slug = row.get("model_permaslug") or "other"
        author = slug.split("/")[0] if "/" in slug else "other"
        day_tok[d] += tok
        day_author[d][author] += tok
    # 앞 7일이 모두 있는 날만 (빠진 날이 끼면 합계가 작아짐)
    ends = sorted(d for d in day_tok if all(d - dt.timedelta(days=i) in day_tok for i in range(7)))
    if not ends:
        raise RuntimeError("OpenRouter 데이터 없음")
    win = lambda d: [d - dt.timedelta(days=i) for i in range(7)]  # noqa: E731
    roll_tok = {d: sum(day_tok[x] for x in win(d)) for d in ends}
    roll_author: dict[dt.date, dict[str, float]] = {}
    for d in ends:
        acc: dict[str, float] = defaultdict(float)
        for x in win(d):
            for a, t in day_author[x].items():
                acc[a] += t
        roll_author[d] = acc
    _save("AI:OR_TOKENS", "OpenRouter", "OpenRouter 최근 7일 토큰 사용량", "조 토큰/7일",
          {d.isoformat(): roll_tok[d] / 1e12 for d in ends})
    print(f"OpenRouter 7일 합계: {len(ends)}일, 최근 {ends[-1]} {roll_tok[ends[-1]] / 1e12:.2f}조", flush=True)

    recent: dict[str, float] = defaultdict(float)  # 최근 8주(56일)
    for d in ends[-56:]:
        for a, t in day_author[d].items():
            recent[a] += t
    ranked = [a for a, _ in sorted(recent.items(), key=lambda x: -x[1]) if a != "other"]
    total8 = sum(recent.values()) or 1
    print("OpenRouter 최근 8주 점유율: " + ", ".join(f"{a} {recent[a] / total8 * 100:.1f}%" for a in ranked[:12]), flush=True)
    top = [a for a in OR_ALWAYS if a in recent]
    top += [a for a in ranked if a not in top][: OR_TOP - len(top)]
    db.delete("macro_series", "series_id=like.AI:OR_SHARE:*")  # 순위가 바뀌면 빠진 개발사도 지움
    for a in top + ["other"]:
        pts = {}
        for d in ends:
            if a == "other":
                t = sum(v for k, v in roll_author[d].items() if k not in top)
            else:
                t = roll_author[d].get(a, 0.0)
            pts[d.isoformat()] = t / roll_tok[d] * 100
        _save(f"AI:OR_SHARE:{a}", "OpenRouter", AUTHOR_NAMES.get(a, a), "%", pts)


def collect_openrouter_if_new() -> None:
    """빠른 수집(1시간마다·주말 포함)용: 어제(UTC) 값이 아직 없을 때만 다시 계산"""
    last = db.select("macro_observations", "select=date&series_id=eq.AI:OR_TOKENS&order=date.desc&limit=1")
    yesterday = (dt.datetime.now(dt.timezone.utc).date() - dt.timedelta(days=1)).isoformat()
    if last and last[0]["date"] >= yesterday:
        print(f"OpenRouter: {last[0]['date']}까지 있음, 건너뜀")
        return
    collect_openrouter()


# ---------- 하이퍼스케일러 CAPEX ----------

def _quarters(facts: list[dict]) -> dict[dt.date, float]:
    """누적(YTD)·분기 값이 섞인 현금흐름 항목 → {분기말: 분기값}"""
    latest: dict[tuple, tuple] = {}  # (start, end) → (filed, val)  가장 늦게 제출된 값(정정 반영)
    for f in facts:
        if not f.get("start") or f.get("form") not in ("10-Q", "10-K", "10-Q/A", "10-K/A"):
            continue
        key = (f["start"], f["end"])
        if key not in latest or f["filed"] > latest[key][0]:
            latest[key] = (f["filed"], float(f["val"]))
    by_start: dict[str, list] = defaultdict(list)
    for (s, e), (_, v) in latest.items():
        by_start[s].append((e, v))
    out: dict[dt.date, float] = {}
    for s, items in by_start.items():
        items.sort()
        prev_end, prev_val = dt.date.fromisoformat(s) - dt.timedelta(days=1), 0.0
        for e, v in items:
            end = dt.date.fromisoformat(e)
            days = (end - prev_end).days
            if 80 <= days <= 100:  # 앞 누적값과 정확히 한 분기 차이일 때만
                out.setdefault(end, v - prev_val)
            prev_end, prev_val = end, v
    return out


def _cal_quarter(d: dt.date) -> str:
    """분기말 날짜를 달력 분기 마지막 달 1일로 (예: 오라클 2월말 → 3월, 마소 6월말 → 6월)"""
    m = ((d.month - 1) // 3 + 1) * 3
    return dt.date(d.year, m, 1).isoformat()


def _flow(gaap: dict, tags: list[str]) -> dict[str, float]:
    """현금흐름 항목 → {달력 분기: 십억$}. 앞 태그 우선, 빈 분기만 뒤 태그로 채움"""
    q: dict[dt.date, float] = {}
    for tag in tags:
        for end, v in _quarters(gaap.get(tag, {}).get("units", {}).get("USD", [])).items():
            q.setdefault(end, v)
    return {_cal_quarter(e): v / 1e9 for e, v in q.items() if e >= CAPEX_FROM}


def collect_capex() -> None:
    """빅테크 5사 CAPEX·OCF(분기). 회사별 + 5사 모두 값이 있는 분기만 합계"""
    items = [("CAPEX", CAPEX_TAGS, "CAPEX"), ("OCF", OCF_TAGS, "영업현금흐름")]
    total: dict[str, dict[str, float]] = {k: defaultdict(float) for k, _, _ in items}
    count: dict[str, dict[str, int]] = {k: defaultdict(int) for k, _, _ in items}
    for ticker, cik, name in CAPEX_COS:
        print(f"[CAPEX] {ticker} 받는 중", flush=True)
        r = requests.get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json", headers=SEC_HEADERS, timeout=(10, 60))
        r.raise_for_status()
        gaap = r.json()["facts"].get("us-gaap", {})
        for key, tags, label in items:
            pts = _flow(gaap, tags)
            if not pts:
                print(f"[{key}] {ticker} 값 없음")
                continue
            for cq, v in pts.items():
                total[key][cq] += v
                count[key][cq] += 1
            _save(f"AI:{key}:{ticker}", "SEC", f"{name} {label}", "십억$", pts)
            print(f"[{key}] {ticker}: {len(pts)}분기, 최근 {max(pts)} {pts[max(pts)]:.1f}")
    n = len(CAPEX_COS)
    for key, _, label in items:
        _save(f"AI:{key}:TOTAL", "SEC", f"빅테크 5사 {label} 합계", "십억$", {k: v for k, v in total[key].items() if count[key][k] == n})


# ---------- 대만 월매출(TSMC·난야·윈본드) ----------

# (종목코드, 시리즈 접두어, 이름) — 모두 상장(sii) 표에 있음. 난야·윈본드는 D램(윈본드는 NOR·NAND도) 업체라 메모리 가격을 가장 빨리 보여줌
TW_COS = [("2330", "AI:TSMC", "TSMC"), ("2408", "AI:TWREV:2408", "난야"), ("2344", "AI:TWREV:2344", "윈본드")]


def _mops_month(y: int, m: int) -> dict[str, tuple[float, float]] | None:
    """{종목코드: (당월 매출, 전년 같은 달 매출)} 천 대만달러"""
    r = requests.get(MOPS_URL.format(roc=y - 1911, m=m), headers={"User-Agent": "Mozilla/5.0"}, timeout=(10, 15))
    if r.status_code != 200:
        print(f"MOPS {y}-{m:02d}: HTTP {r.status_code}", flush=True)
        return None
    r.encoding = "big5"
    out = {}
    for code, *_ in TW_COS:
        row = re.search(rf"<td[^>]*>\s*{code}\s*</td>(.*?)</tr>", r.text, re.S)
        if not row:
            continue
        cells = [re.sub(r"<[^>]+>|&nbsp;|,|\s", "", c) for c in re.findall(r"<td[^>]*>(.*?)</td>", row[1], re.S)]
        # [회사명, 당월, 전월, 전년 같은 달, 전월 대비%, 전년 대비%, 누적, 전년 누적, 누적 증감%, 비고]
        try:
            out[code] = (float(cells[1]), float(cells[3]))
        except (ValueError, IndexError):
            pass
    if "2330" not in out:
        print(f"MOPS {y}-{m:02d}: 2330 행 없음 ({len(r.text)}자) {r.text[:150]!r}", flush=True)
        return None
    return out


def _rev_id(prefix: str) -> str:
    return f"{prefix}_REV" if prefix == "AI:TSMC" else f"{prefix}:REV"


def _yoy_id(prefix: str) -> str:
    return f"{prefix}_YOY" if prefix == "AI:TSMC" else f"{prefix}:YOY"


def collect_tsmc() -> None:
    # 회사마다 이미 받은 달. 셋 다 받은 과거 달에 닿으면 멈춤(새로 추가한 회사는 처음에 60개월 채움)
    have = {code: {r["date"] for r in db.select("macro_observations", f"select=date&series_id=eq.{_rev_id(p)}")} for code, p, _ in TW_COS}
    today = dt.date.today()
    rev: dict[str, dict] = {c: {} for c, *_ in TW_COS}
    yoy: dict[str, dict] = {c: {} for c, *_ in TW_COS}
    misses = 0
    y, m = today.year, today.month
    for _ in range(TSMC_MONTHS):
        m, y = (m - 1, y) if m > 1 else (12, y - 1)
        key = dt.date(y, m, 1).isoformat()
        if all(key in h and len(h) > 12 for h in have.values()) and key < (today - dt.timedelta(days=70)).isoformat():
            break  # 이미 받은 과거 달 (정정은 거의 없음)
        try:
            got = _mops_month(y, m)
        except requests.RequestException as e:
            print(f"MOPS {y}-{m:02d}: {e}", flush=True)
            got = None
        if not got:
            misses += 1
            if misses >= 3:  # 연달아 실패하면 접속 문제로 보고 그만
                break
            continue
        misses = 0
        for code, (cur, prev) in got.items():
            rev[code][key] = cur / 1e6  # 천 대만달러 → 십억 대만달러
            if prev:
                yoy[code][key] = (cur / prev - 1) * 100
    if not rev["2330"] and not have["2330"]:
        raise RuntimeError("MOPS 월매출 표를 못 읽음")
    for code, prefix, name in TW_COS:
        _save(_rev_id(prefix), "MOPS", f"{name} 월매출", "십억 대만달러", rev[code], replace=False)
        _save(_yoy_id(prefix), "MOPS", f"{name} 월매출 YoY", "%", yoy[code], replace=False)
        print(f"{name} 월매출 {len(rev[code])}개월 저장")


# ---------- Ramp AI Index ----------

RAMP_TOKEN = "https://ramp.com/data/ai-index/token-data/{}"
RAMP_HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
                "Accept-Language": "en-US,en;q=0.9"}
RAMP_TOP_MODELS = 8  # 모델별 차트에 따로 그릴 모델 수(나머지는 기타)
# 예전에 저장하던 Ramp 시리즈(도입률·지출 비중 등) → 사용자 요청으로 두 차트만 남기고 지움
RAMP_OLD = ["AI:RAMP_ADOPT*", "AI:RAMP_SPEND_SHARE", "AI:RAMP_PEPM:*", "AI:RAMP_TSPEND*", "AI:RAMP_TVOL*"]


def _num(v) -> float | None:
    return float(v) if isinstance(v, (int, float)) else None


def collect_ramp() -> None:
    src = "Ramp"
    for pat in RAMP_OLD:
        db.delete("macro_observations", f"series_id=like.{pat}")
        db.delete("macro_series", f"series_id=like.{pat}")

    # 모델별 토큰 사용량 (Ramp "Top AI Models"): 최근 4주 상위 모델 + 기타, 지수 그대로 저장(점유율은 화면에서 계산)
    rows = requests.get(RAMP_TOKEN.format("tokenVolumes"), headers=RAMP_HEADERS, timeout=(10, 90)).json()
    model: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for x in rows:
        if x.get("metric_key") == "token_volume" and x.get("dimension_type") == "model" and _num(x.get("metric_value")) is not None:
            model[x.get("series_label") or x["series_key"]][x["period_end"]] += x["metric_value"]
    weeks = sorted({w for v in model.values() for w in v})
    if not weeks:
        raise RuntimeError("Ramp 모델별 토큰 사용량 없음")
    recent4 = {m: sum(v.get(w, 0.0) for w in weeks[-4:]) for m, v in model.items()}
    top = [m for m, _ in sorted(recent4.items(), key=lambda x: -x[1])][:RAMP_TOP_MODELS]
    db.delete("macro_observations", "series_id=like.AI:RAMP_MODEL:*")
    db.delete("macro_series", "series_id=like.AI:RAMP_MODEL:*")  # 순위가 바뀌면 빠진 모델도 지움
    for rank, m in enumerate(top):
        key = re.sub(r"[^a-z0-9]+", "-", m.lower()).strip("-")
        _save(f"AI:RAMP_MODEL:{rank:02d}-{key}", src, m, "지수", {w: model[m].get(w, 0.0) for w in weeks})
    _save("AI:RAMP_MODEL:99-other", src, f"기타 {len(model) - len(top)}개", "지수",
          {w: sum(v.get(w, 0.0) for m, v in model.items() if m not in top) for w in weeks})
    tot = [sum(v.get(w, 0.0) for v in model.values()) for w in weeks[-2:]]
    print(f"[Ramp] 모델별 사용량: {len(model)}개 모델, {len(weeks)}주(~{weeks[-1]}), 상위 {', '.join(top)}; "
          f"최근 주 {(tot[-1] / tot[0] - 1) * 100:+.1f}%", flush=True)

    # 100만 토큰당 단가 (Ramp "Token Prices"): 입력·출력·캐시 합산 단가, 일별 그대로
    prices = requests.get(RAMP_TOKEN.format("tokenPrices"), headers=RAMP_HEADERS, timeout=(10, 90)).json()
    acc: dict[str, dict[str, float]] = defaultdict(dict)
    for x in prices:
        if x.get("token_type") == "all_tokens" and _num(x.get("price_per_million")) is not None:
            acc[x["series_key"]][x["usage_date"][:10]] = x["price_per_million"]
    names = {"blend": "OpenAI·Anthropic", "openai": "OpenAI", "anthropic": "Anthropic"}
    for key, pts in acc.items():
        _save(f"AI:RAMP_PRICE:{key}", src, names.get(key, key), "$/100만 토큰", pts)
    last = {k: max(v) for k, v in acc.items()}
    print(f"[Ramp] 토큰 단가(일별): " + ", ".join(f"{k} {len(v)}일 ~{last[k]} ${v[last[k]]:.3f}" for k, v in acc.items()), flush=True)


def collect() -> None:
    failed = []
    for name, job in [("OpenRouter", collect_openrouter), ("CAPEX", collect_capex), ("TSMC", collect_tsmc), ("Ramp", collect_ramp)]:
        print(f"[AI 지표 {name}] 시작", flush=True)
        try:
            job()
        except Exception as e:
            print(f"[AI 지표 {name}] 실패: {e}")
            failed.append(name)
    if failed:
        raise RuntimeError(f"AI 지표 실패: {', '.join(failed)}")
