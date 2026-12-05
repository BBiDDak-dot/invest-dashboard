"""AI 사이클 지표 수집 → macro 테이블(series_id 접두어 AI:).

- OpenRouter 토큰 사용량: 공식 Data API(rankings-daily, 2025-01-01부터, 상위 50개 모델+기타의 일별 토큰).
  OPENROUTER_API_KEY(무료 계정 키도 됨)가 있어야 함. 날마다 최근 7일 합계(롤링)로 저장해 어제까지 매일 갱신.
    AI:OR_TOKENS          날짜별 최근 7일 총 토큰(조 토큰)
    AI:OR_SHARE:{개발사}   최근 7일 토큰 점유율(%), OpenAI·Anthropic·Google + 최근 8주 상위 순 총 7곳 + 기타
  매번 2025-01-01부터 통째로 다시 계산함(요청 2~3번).
- 하이퍼스케일러 설비투자(CAPEX): SEC companyfacts의 유형자산 취득(현금흐름표). 분기 보고서는 연초부터 누적이라 빼서 분기값을 만듦.
    AI:CAPEX:{티커}  분기 CAPEX(십억$), AI:CAPEX:TOTAL 5사 합계(같은 달력 분기로 묶음)
- TSMC 월매출: 대만 공시시스템(MOPS) 월별 상장사 매출 표에서 2330 행. 단위 십억 대만달러.
    AI:TSMC_REV  월매출, AI:TSMC_YOY 전년 같은 달 대비 %
- Ramp AI Index(Ramp Economics Lab, 미국 기업 카드·청구서 결제 데이터): ramp.com/data/ai-index 페이지에 내장된
  월간 이력(2023-07~)과 같은 페이지가 부르는 토큰 데이터 JSON(token-data/tokenVolumes·tokenPrices, 2025-01~ 주간).
    AI:RAMP_ADOPT            AI 유료 도입 기업 비율(%)  / AI:RAMP_ADOPT:{개발사} 개발사별
    AI:RAMP_SPEND_SHARE      AI 지출 ÷ 급여 제외 전체 지출(%)
    AI:RAMP_PEPM:{MEDIAN|TOP10|TOP1}  AI 쓰는 기업의 직원 1인당 월 AI 지출($), 중앙값·상위 10%·상위 1%
    AI:RAMP_TSPEND / AI:RAMP_TVOL     기업 API 토큰 지출·사용량 지수(Ramp 자체 지수, 상대값)
    AI:RAMP_TSPEND_SHARE:{개발사} / AI:RAMP_TVOL_SHARE:{개발사}  개발사별 점유율(%)
    AI:RAMP_MODEL:{순위-모델}  모델별 토큰 사용량 지수(최근 4주 상위 8개 + 99-other)
    AI:RAMP_PRICE:{blend|openai|anthropic}  100만 토큰당 평균 단가($, 입력·출력·캐시 합산, 주 평균)
"""

import datetime as dt
import json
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


def collect_capex() -> None:
    total: dict[str, float] = defaultdict(float)
    count: dict[str, int] = defaultdict(int)
    for ticker, cik, name in CAPEX_COS:
        print(f"[CAPEX] {ticker} 받는 중", flush=True)
        r = requests.get(f"https://data.sec.gov/api/xbrl/companyfacts/CIK{cik:010d}.json", headers=SEC_HEADERS, timeout=(10, 60))
        r.raise_for_status()
        gaap = r.json()["facts"].get("us-gaap", {})
        q: dict[dt.date, float] = {}
        for tag in CAPEX_TAGS:  # 앞 태그를 우선, 빈 분기만 뒤 태그로 채움
            for end, v in _quarters(gaap.get(tag, {}).get("units", {}).get("USD", [])).items():
                q.setdefault(end, v)
        q = {e: v for e, v in q.items() if e >= CAPEX_FROM}
        if not q:
            print(f"[CAPEX] {ticker} 값 없음")
            continue
        pts = {}
        for e, v in q.items():
            cq = _cal_quarter(e)
            pts[cq] = v / 1e9
            total[cq] += v / 1e9
            count[cq] += 1
        _save(f"AI:CAPEX:{ticker}", "SEC", f"{name} CAPEX", "십억$", pts)
        print(f"[CAPEX] {ticker}: {len(pts)}분기, 최근 {max(pts)} {pts[max(pts)]:.1f}")
    n = len(CAPEX_COS)
    _save("AI:CAPEX:TOTAL", "SEC", "빅테크 5사 CAPEX 합계", "십억$", {k: v for k, v in total.items() if count[k] == n})


# ---------- TSMC 월매출 ----------

def _mops_month(y: int, m: int) -> tuple[float, float] | None:
    """(당월 매출, 전년 같은 달 매출) 천 대만달러"""
    r = requests.get(MOPS_URL.format(roc=y - 1911, m=m), headers={"User-Agent": "Mozilla/5.0"}, timeout=(10, 15))
    if r.status_code != 200:
        print(f"MOPS {y}-{m:02d}: HTTP {r.status_code}", flush=True)
        return None
    r.encoding = "big5"
    row = re.search(r"<td[^>]*>\s*2330\s*</td>(.*?)</tr>", r.text, re.S)
    if not row:
        print(f"MOPS {y}-{m:02d}: 2330 행 없음 ({len(r.text)}자) {r.text[:150]!r}", flush=True)
        return None
    cells = [re.sub(r"<[^>]+>|&nbsp;|,|\s", "", c) for c in re.findall(r"<td[^>]*>(.*?)</td>", row[1], re.S)]
    # [회사명, 당월, 전월, 전년 같은 달, 전월 대비%, 전년 대비%, 누적, 전년 누적, 누적 증감%, 비고]
    try:
        return float(cells[1]), float(cells[3])
    except (ValueError, IndexError):
        return None


def collect_tsmc() -> None:
    have = {r["date"] for r in db.select("macro_observations", "select=date&series_id=eq.AI:TSMC_REV")}
    today = dt.date.today()
    rev, yoy, misses = {}, {}, 0
    y, m = today.year, today.month
    for _ in range(TSMC_MONTHS):
        m, y = (m - 1, y) if m > 1 else (12, y - 1)
        key = dt.date(y, m, 1).isoformat()
        if key in have and len(have) > 12 and key < (today - dt.timedelta(days=70)).isoformat():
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
        rev[key] = got[0] / 1e6  # 천 대만달러 → 십억 대만달러
        if got[1]:
            yoy[key] = (got[0] / got[1] - 1) * 100
    if not rev and not have:
        raise RuntimeError("MOPS 월매출 표를 못 읽음")
    _save("AI:TSMC_REV", "MOPS", "TSMC 월매출", "십억 대만달러", rev, replace=False)
    _save("AI:TSMC_YOY", "MOPS", "TSMC 월매출 YoY", "%", yoy, replace=False)
    print(f"TSMC 월매출 {len(rev)}개월 저장")


# ---------- Ramp AI Index ----------

RAMP_PAGE = "https://ramp.com/data/ai-index"
RAMP_TOKEN = "https://ramp.com/data/ai-index/token-data/{}"
RAMP_HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
                "Accept-Language": "en-US,en;q=0.9"}
RAMP_VENDORS = {"OpenAI": "openai", "Anthropic": "anthropic", "xAI": "xai", "DeepSeek": "deepseek", "Mistral AI": "mistral"}
RAMP_TOP_MODELS = 8  # 모델별 차트에 따로 그릴 모델 수(나머지는 기타)
RAMP_MAKERS = {"anthropic": "Anthropic", "openai": "OpenAI", "google": "Google", "xai": "xAI"}  # 나머지는 기타


def _ramp_payload() -> str:
    """페이지 HTML의 Next.js RSC 조각(self.__next_f.push)을 풀어 한 문자열로"""
    r = requests.get(RAMP_PAGE, headers=RAMP_HEADERS, timeout=(10, 60))
    r.raise_for_status()
    parts = re.findall(r'self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)', r.text)
    text = "".join(json.loads(p) for p in parts)
    if "adoptionOverall" not in text:
        raise RuntimeError(f"Ramp 페이지에 데이터 없음 (HTML {len(r.text)}자, 조각 {len(parts)}개) {r.text[:200]!r}")
    return text


def _ramp_array(text: str, key: str, first_field: str) -> list[dict]:
    i = text.find(f'"{key}":[{{"{first_field}"')
    if i < 0:
        raise RuntimeError(f"Ramp 데이터 {key} 없음")
    arr, _ = json.JSONDecoder().raw_decode(text, i + len(key) + 3)
    return arr


def _num(v) -> float | None:
    return float(v) if isinstance(v, (int, float)) else None


def _week_end(d: dt.date) -> dt.date:
    """Ramp 주간은 토~금 → 그 주 금요일"""
    return d + dt.timedelta(days=(4 - d.weekday()) % 7)


def collect_ramp() -> None:
    text = _ramp_payload()
    src = "Ramp"

    overall = {x["date_month"]: x["adoption_rate_pct"] for x in _ramp_array(text, "adoptionOverall", "date_month") if _num(x.get("adoption_rate_pct")) is not None}
    _save("AI:RAMP_ADOPT", src, "AI 도입 기업 비율", "%", overall)
    vend: dict[str, dict] = defaultdict(dict)
    for x in _ramp_array(text, "adoptionVendor", "date_month"):
        if x.get("vendor") in RAMP_VENDORS and _num(x.get("adoption_rate_pct")) is not None:
            vend[x["vendor"]][x["date_month"]] = x["adoption_rate_pct"]
    for name, pts in vend.items():
        _save(f"AI:RAMP_ADOPT:{RAMP_VENDORS[name]}", src, name, "%", pts)

    share = {x["my_date"]: x["ai_share_of_tpv"] * 100 for x in _ramp_array(text, "overall", "my_date") if _num(x.get("ai_share_of_tpv")) is not None}
    _save("AI:RAMP_SPEND_SHARE", src, "AI 지출 비중(급여 제외)", "%", share)

    pepm = _ramp_array(text, "spendPerEmployee", "date_month")
    for sid, field, name in [("MEDIAN", "median_pepm", "중앙값 기업"), ("TOP10", "top_10_percent_median_pepm", "상위 10% 기업"),
                             ("TOP1", "top_1_percent_median_pepm", "상위 1% 기업")]:
        pts = {x["date_month"]: x[field] for x in pepm if _num(x.get(field)) is not None}
        _save(f"AI:RAMP_PEPM:{sid}", src, f"직원 1인당 월 AI 지출({name})", "$", pts)
    print(f"[Ramp] 월간: 도입률 {len(overall)}개월(최근 {max(overall)} {overall[max(overall)]:.1f}%), 개발사 {len(vend)}곳, "
          f"지출 비중 {len(share)}, 1인당 {len(pepm)}", flush=True)

    # 토큰: 개발사별 주간 지수 → 합계와 점유율
    rows = requests.get(RAMP_TOKEN.format("tokenVolumes"), headers=RAMP_HEADERS, timeout=(10, 90)).json()
    for metric, sid, label in [("token_spend", "TSPEND", "토큰 지출"), ("token_volume", "TVOL", "토큰 사용량")]:
        by: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
        for x in rows:
            if x.get("metric_key") == metric and x.get("dimension_type") == "maker" and _num(x.get("metric_value")) is not None:
                k = x["series_key"] if x["series_key"] in RAMP_MAKERS else "other"
                by[x["period_end"]][k] += x["metric_value"]
        weeks = sorted(by)
        if not weeks:
            raise RuntimeError(f"Ramp {metric} 없음")
        totals = {w: sum(by[w].values()) for w in weeks}
        _save(f"AI:RAMP_{sid}", src, f"기업 {label} 지수", "지수", totals)
        db.delete("macro_series", f"series_id=like.AI:RAMP_{sid}_SHARE:*")
        for key, name in [*RAMP_MAKERS.items(), ("other", "기타")]:
            _save(f"AI:RAMP_{sid}_SHARE:{key}", src, name, "%", {w: by[w].get(key, 0.0) / totals[w] * 100 for w in weeks if totals[w]})
        print(f"[Ramp] {label}: {len(weeks)}주 (~{weeks[-1]}), Anthropic {by[weeks[-1]]['anthropic'] / totals[weeks[-1]] * 100:.1f}%", flush=True)

    # 모델별 토큰 사용량 (Ramp "Top AI Models" 차트): 최근 4주 상위 모델 + 기타, 지수 그대로 저장(점유율은 화면에서 계산)
    model: dict[str, dict[str, float]] = defaultdict(lambda: defaultdict(float))
    for x in rows:
        if x.get("metric_key") == "token_volume" and x.get("dimension_type") == "model" and _num(x.get("metric_value")) is not None:
            model[x.get("series_label") or x["series_key"]][x["period_end"]] += x["metric_value"]
    mweeks = sorted({w for v in model.values() for w in v})
    if mweeks:
        recent4 = {m: sum(v.get(w, 0.0) for w in mweeks[-4:]) for m, v in model.items()}
        top = [m for m, _ in sorted(recent4.items(), key=lambda x: -x[1])][:RAMP_TOP_MODELS]
        db.delete("macro_series", "series_id=like.AI:RAMP_MODEL:*")
        for rank, m in enumerate(top):
            key = re.sub(r"[^a-z0-9]+", "-", m.lower()).strip("-")
            _save(f"AI:RAMP_MODEL:{rank:02d}-{key}", src, m, "지수", {w: model[m].get(w, 0.0) for w in mweeks})
        _save("AI:RAMP_MODEL:99-other", src, f"기타 {len(model) - len(top)}개", "지수",
              {w: sum(v.get(w, 0.0) for m, v in model.items() if m not in top) for w in mweeks})
        tot = [sum(v.get(w, 0.0) for v in model.values()) for w in mweeks[-2:]]
        print(f"[Ramp] 모델별 사용량: {len(model)}개 모델, {len(mweeks)}주, 상위 {', '.join(top)}; 최근 주 {(tot[-1] / tot[0] - 1) * 100:+.1f}%", flush=True)

    prices = requests.get(RAMP_TOKEN.format("tokenPrices"), headers=RAMP_HEADERS, timeout=(10, 90)).json()
    acc: dict[str, dict[str, list]] = defaultdict(lambda: defaultdict(list))
    for x in prices:
        if x.get("token_type") == "all_tokens" and _num(x.get("price_per_million")) is not None:
            w = _week_end(dt.date.fromisoformat(x["usage_date"][:10])).isoformat()
            acc[x["series_key"]][w].append(x["price_per_million"])
    names = {"blend": "전체(OpenAI·Anthropic)", "openai": "OpenAI", "anthropic": "Anthropic"}
    for key, weeks in acc.items():
        pts = {w: sum(v) / len(v) for w, v in weeks.items() if len(v) == 7}  # 다 찬 주만
        _save(f"AI:RAMP_PRICE:{key}", src, names.get(key, key), "$/100만 토큰", pts)
    print(f"[Ramp] 토큰 단가: {', '.join(acc)}", flush=True)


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
