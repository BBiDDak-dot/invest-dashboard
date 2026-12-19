"""주간 종목 전수 스캔 → stock_scan·scan_runs 테이블, 텔레그램.

1) 대상: 코스피·코스닥(최근 실적 공시가 있는 종목, 시총 1천억 이상) + 미국(최근 분기 매출 1억$ 이상).
   이미 관심종목·보유 종목은 뺌(새 후보 찾기용. 보유 종목 변화는 이벤트 딥다이브가 담당).
2) 종목마다 사이트 DB의 사실(최근 2개 분기 YoY, 30일 시그널 공시, 20일 외국인·기관 순매수)을 한 줄로 만들어
   무료 Gemini(Flash-Lite)가 60종목씩 읽고 투자자 전략에 맞는지 0~100점을 매김.
3) 상위 30종목에 주가 흐름·최근 뉴스 제목을 붙여 Claude Opus 5.5(웹 검색 최대 10회)가 최종 20개를 고르고 보고서를 씀.
사용법: main.py --only "종목 전수 스캔" (scan.yml이 매주 토요일 아침 실행)
"""

import datetime as dt
import html
import os
import re
from concurrent.futures import ThreadPoolExecutor

import requests

import db
import llm
from alerts import SITE, send

KST = dt.timezone(dt.timedelta(hours=9))
UA = {"User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)"}
KR_MIN_CAP = 1000  # 억원
US_MIN_REVENUE = 100  # 백만$ (분기)
BATCH = 60
MAX_GEMINI_CALLS = int(os.environ.get("SCAN_MAX_CALLS", "150"))
FINALISTS = 30
TOP = 20
KEEP_GEMINI = 300  # 화면에 남길 Gemini 점수 상위 수

GEMINI_SYSTEM = """너는 한국 개인 투자자의 리서치센터에서 종목 1차 선별을 맡은 애널리스트임.
아래 [투자자 전략]에 비춰 각 종목을 0~100점으로 채점함.
- 전략 적합도 50점: 투자자가 노리는 산업·테마·투자 논리와 얼마나 맞는지 (전략에 없는 산업이면 낮게)
- 실적 모멘텀 30점: 최근 분기 매출·영업이익·순이익 YoY와 그 전 분기 대비 가속 여부. 흑자전환은 가점, 기저효과로 보이는 급증(전년 이익이 아주 작음)은 감점
- 촉매 20점: 수주·공급계약·자사주·내부자 매수 공시, 외국인·기관 순매수
깐깐하게: 60종목 중 70점 이상은 5개 안팎. 자료가 빈약하면 40점 이하.
답은 JSON 배열만: [{"t":"티커","s":점수,"r":"한 줄 이유(40자 이내, ~음 체)"}] — 받은 종목 전부."""

CLAUDE_SYSTEM = """너는 개인 투자자 한 명을 위한 리서치센터장임. 1차 선별(Gemini)을 통과한 후보 30종목을 검토해 이번 주 상위 20종목을 고름.
답은 한국어, 개조식, 문장은 "~음/~함" 체. 숫자는 받은 자료나 웹 검색으로 확인한 것만 쓰고, 추정은 "(추정)"으로 밝힘. 매수 지시가 아니라 판단 재료를 줌.
웹 검색은 최대 10번: 순위를 가를 만큼 중요한데 자료가 부족한 종목(최근 수주·가이던스·업황)에만 씀.
기준: 투자자 전략과의 궁합 > 실적 성장의 질(일회성 제외, 지속성) > 촉매 > 밸류에이션·주가 위치(이미 급등한 종목은 근거 없으면 감점).
출력 형식(마크다운):
## 이번 주 총평 — 후보군에서 보인 공통 흐름 3줄, 전략에 주는 시사점
## 상위 20
### 1. 종목명 (티커 · 시장) — 점수/100 · 판정(채택 후보/관찰/보류)
- 투자 논리: 전략과 맞는 이유
- 근거: 실적·공시·수급·뉴스 수치 (웹 검색 근거는 [매체](URL))
- 리스크:
- 확인할 것: 다음 실적·지표
(20번까지 같은 형식)
## 탈락했지만 눈여겨볼 것 — 1~3개, 한 줄씩
마지막에 ```json 코드 블록으로 [{"ticker":"","market":"KR|US","rank":1,"score":0,"verdict":"채택 후보|관찰|보류","line":"한 줄 요약"}] 20개."""


def _week_start(today: dt.date) -> dt.date:
    return today - dt.timedelta(days=today.weekday())


def _f(v, d=0) -> str:
    return "-" if v is None else f"{v:,.{d}f}"


def _g(yoy, turn) -> str:
    if turn:
        return turn
    return "-" if yoy is None else f"{yoy:+.0f}%"


def _num(s) -> float | None:
    try:
        return float(str(s).replace(",", ""))
    except (TypeError, ValueError):
        return None


# ---------- 대상과 사실 ----------
def _kr_market() -> dict[str, dict]:
    """네이버 시가총액 목록(전 종목): 코드 → {name, market, cap(억원), chg}"""
    out: dict[str, dict] = {}
    for market in ("KOSPI", "KOSDAQ"):
        for page in range(1, 40):
            try:
                r = requests.get(f"https://m.stock.naver.com/api/stocks/marketValue/{market}", params={"page": page, "pageSize": 100}, headers=UA, timeout=15)
                r.raise_for_status()
            except requests.RequestException as e:
                print(f"[전수 스캔] 네이버 시총 목록 {market} {page}쪽 실패: {e}")
                break
            stocks = r.json().get("stocks") or []
            if not stocks:
                break
            for s in stocks:
                if s.get("stockEndType") != "stock":
                    continue
                out[s["itemCode"]] = {"name": s.get("stockName"), "market": market, "cap": _num(s.get("marketValue")), "chg": _num(s.get("fluctuationsRatio"))}
    return out


def _first_per_period(rows: list[dict], key: str) -> dict[str, list[dict]]:
    """종목별로 분기당 최초 공시(연결 우선)만, 최근 분기부터"""
    best: dict[tuple, dict] = {}
    for r in rows:
        k = (r[key], r.get("period") or r["date"][:7])
        cur = best.get(k)
        if not cur or (r["date"], not r.get("consolidated", True)) < (cur["date"], not cur.get("consolidated", True)):
            best[k] = r
    by: dict[str, list[dict]] = {}
    for (code, _), r in best.items():
        by.setdefault(code, []).append(r)
    for v in by.values():
        v.sort(key=lambda r: (r.get("period") or "", r["date"]), reverse=True)
    return by


def kr_universe(exclude: set[str]) -> list[dict]:
    since = (dt.date.today() - dt.timedelta(days=400)).isoformat()
    earn = db.select_all("earnings_screen", f"select=id,stock_code,corp_name,market,period,date,consolidated,revenue,revenue_yoy,op,op_yoy,op_turn,ni,ni_yoy,ni_turn&date=gte.{since}&stock_code=not.is.null")
    by = _first_per_period(earn, "stock_code")
    recent = (dt.date.today() - dt.timedelta(days=200)).isoformat()
    market = _kr_market()
    sig_since = (dt.date.today() - dt.timedelta(days=30)).isoformat()
    sigs: dict[str, list[str]] = {}
    for s in db.select_all("signal_disclosures", f"select=stock_code,category,title,note,direction&date=gte.{sig_since}&stock_code=not.is.null"):
        title = re.sub(r"\s+", "", s["title"])[:30]
        tag = f"({s['direction']})" if s.get("direction") else ""
        sigs.setdefault(s["stock_code"], []).append(f"{s['category']}{tag}: {title}")
    flows: dict[str, list[float]] = {}
    for f in db.select_all("stock_flows", f"select=code,foreigner,institution&date=gte.{(dt.date.today() - dt.timedelta(days=30)).isoformat()}"):
        e = flows.setdefault(f["code"], [0.0, 0.0])
        e[0] += f.get("foreigner") or 0
        e[1] += f.get("institution") or 0

    out = []
    for code, rows in by.items():
        if code in exclude or rows[0]["date"] < recent:
            continue
        m = market.get(code, {})
        if market and (m.get("cap") or 0) < KR_MIN_CAP:
            continue  # 시총 목록을 받았는데 없거나 작으면 제외 (못 받았으면 거르지 않음)
        q = [f"{r.get('period') or r['date']} 매출 {_f(r.get('revenue'))}억({_g(r.get('revenue_yoy'), None)}) 영익 {_f(r.get('op'))}억({_g(r.get('op_yoy'), r.get('op_turn'))}) 순익 {_g(r.get('ni_yoy'), r.get('ni_turn'))}" for r in rows[:2]]
        parts = [f"KR|{code}|{rows[0]['corp_name']}|{m.get('market') or rows[0].get('market') or ''}|시총 {_f(m.get('cap'))}억", *q]
        if code in sigs:
            parts.append("공시30일: " + "; ".join(sigs[code][:4]))
        if code in flows:
            parts.append(f"20일 순매수 외인 {flows[code][0]:+,.0f}억 기관 {flows[code][1]:+,.0f}억")
        out.append({"market": "KR", "ticker": code, "name": rows[0]["corp_name"], "line": " | ".join(parts)})
    return out


def us_universe(exclude: set[str]) -> list[dict]:
    since = (dt.date.today() - dt.timedelta(days=400)).isoformat()
    rows = db.select_all("us_earnings", f"select=ticker,name,period,filed,revenue,revenue_yoy,op,op_yoy,op_turn,ni,ni_yoy,ni_turn&filed=gte.{since}")
    by: dict[str, list[dict]] = {}
    for r in rows:
        by.setdefault(r["ticker"], []).append(r)
    recent = (dt.date.today() - dt.timedelta(days=200)).isoformat()
    out = []
    for t, rs in by.items():
        rs.sort(key=lambda r: r["period"], reverse=True)
        top = rs[0]
        if t in exclude or (top.get("filed") or "") < recent or (top.get("revenue") or 0) < US_MIN_REVENUE:
            continue
        q = [f"{r['period']} 매출 {_f((r.get('revenue') or 0) / 100, 1)}억$({_g(r.get('revenue_yoy'), None)}) 영익 {_g(r.get('op_yoy'), r.get('op_turn'))} 순익 {_g(r.get('ni_yoy'), r.get('ni_turn'))}" for r in rs[:2]]
        out.append({"market": "US", "ticker": t, "name": top["name"], "line": " | ".join([f"US|{t}|{top['name']}", *q])})
    return out


# ---------- 1차: Gemini ----------
def gemini_scores(items: list[dict], strategy: str) -> tuple[dict[tuple, dict], int, str]:
    """60종목씩 묶어 3개를 동시에 보냄 (시작 간격은 llm.gemini가 지켜 분당 15회 이하)"""
    system = f"{GEMINI_SYSTEM}\n\n[투자자 전략]\n{strategy}"
    chunks = [items[i : i + BATCH] for i in range(0, len(items), BATCH)]
    if len(chunks) > MAX_GEMINI_CALLS:
        print(f"[전수 스캔] Gemini 호출 상한 {MAX_GEMINI_CALLS}회: 뒤쪽 {sum(map(len, chunks[MAX_GEMINI_CALLS:]))}종목은 건너뜀")
        chunks = chunks[:MAX_GEMINI_CALLS]
    scores: dict[tuple, dict] = {}
    models: list[str] = []
    done = [0]

    def run(chunk: list[dict]) -> None:
        try:
            text, model = llm.gemini("\n".join(c["line"] for c in chunk), system, json_out=True)
            data = llm.parse_json(text) or []
        except Exception as e:  # 한 묶음 실패해도 계속
            print(f"[전수 스캔] Gemini 묶음 실패({chunk[0]['ticker']}~): {e}")
            return
        models.append(model)
        mk = {c["ticker"]: c["market"] for c in chunk}
        for d in data if isinstance(data, list) else []:
            t = str(d.get("t", "")).strip()
            if t in mk:
                try:
                    scores[(mk[t], t)] = {"s": int(d.get("s") or 0), "r": str(d.get("r") or "")[:120]}
                except (TypeError, ValueError):
                    pass
        done[0] += len(chunk)
        print(f"[전수 스캔] Gemini {done[0]}/{len(items)} ({model})")

    with ThreadPoolExecutor(3) as ex:
        list(ex.map(run, chunks))
    return scores, len(chunks), max(set(models), key=models.count) if models else ""


# ---------- 상위 후보 보강 ----------
def _price_line(market: str, ticker: str, kr_market: str) -> str:
    sym = ticker if market == "US" else f"{ticker}.{'KQ' if kr_market == 'KOSDAQ' else 'KS'}"
    try:
        r = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}?range=1y&interval=1d", headers={"User-Agent": "Mozilla/5.0"}, timeout=15)
        closes = [c for c in r.json()["chart"]["result"][0]["indicators"]["quote"][0]["close"] if c]
    except Exception:
        return ""
    if len(closes) < 30:
        return ""
    last = closes[-1]
    ret = lambda n: (last / closes[-n - 1] - 1) * 100 if len(closes) > n else None  # noqa: E731
    return f"주가 1개월 {_g(ret(21), None)}, 3개월 {_g(ret(63), None)}, 52주 고점 대비 {(last / max(closes) - 1) * 100:+.0f}%"


def _kr_news(code: str) -> list[str]:
    try:
        r = requests.get(f"https://m.stock.naver.com/api/news/stock/{code}?pageSize=20&page=1", headers=UA, timeout=15)
        items = [it for page in r.json() or [] for it in page.get("items") or []]
    except Exception:
        return []
    since = (dt.date.today() - dt.timedelta(days=21)).strftime("%Y%m%d")
    return [f"{it['datetime'][:8]} {html.unescape(it.get('title') or '')}" for it in items if it.get("datetime", "") >= since][:8]


def enrich(item: dict) -> str:
    kr_market = item["line"].split("|")[3] if item["market"] == "KR" else ""
    extra = [_price_line(item["market"], item["ticker"], kr_market)]
    if item["market"] == "KR":
        news = _kr_news(item["ticker"])
        if news:
            extra.append("최근 뉴스 제목: " + " / ".join(news))
    return item["line"] + "".join(f"\n  {e}" for e in extra if e)


# ---------- 실행 ----------
def collect() -> None:
    try:
        db.select("scan_runs", "select=week_start&limit=1")
    except Exception:
        raise RuntimeError("scan_runs 테이블 없음: Supabase에서 025_ai_research.sql을 먼저 실행해야 함")
    today = dt.datetime.now(KST).date()
    week = _week_start(today).isoformat()
    exclude = {w["ticker"] for w in db.select("watchlist", "select=ticker")}
    strategy = llm.strategy_context()
    items = kr_universe(exclude) + us_universe(exclude)
    print(f"[전수 스캔] 대상 {len(items)}종목 (국내 {sum(i['market'] == 'KR' for i in items)}, 미국 {sum(i['market'] == 'US' for i in items)})")
    if not items:
        return
    scores, calls, gmodel = gemini_scores(items, strategy)
    if not scores:
        raise RuntimeError("Gemini 점수를 하나도 받지 못함")
    ranked = sorted((i for i in items if (i["market"], i["ticker"]) in scores), key=lambda i: -scores[(i["market"], i["ticker"])]["s"])

    # 상위 30: 시장마다 최소 10개
    finals: list[dict] = []
    for mk in ("KR", "US"):
        finals += [i for i in ranked if i["market"] == mk][:10]
    for i in ranked:
        if len(finals) >= FINALISTS:
            break
        if i not in finals:
            finals.append(i)
    finals.sort(key=lambda i: -scores[(i["market"], i["ticker"])]["s"])
    with ThreadPoolExecutor(4) as ex:
        dossiers = list(ex.map(enrich, finals))

    report, cost, cmodel, picks = "", 0.0, "", []
    if llm.has_claude():
        prompt = "\n\n".join([
            f"오늘은 {today}임. 투자자 전략과 1차 선별 후보 {len(finals)}종목임. 이번 주 상위 {TOP}개를 골라 줘.",
            f"# 투자자 전략\n{strategy}",
            "# 후보 (사이트 DB 사실 · 1차 점수와 이유)\n" + "\n".join(
                f"- {d}\n  1차 {scores[(f['market'], f['ticker'])]['s']}점: {scores[(f['market'], f['ticker'])]['r']}" for f, d in zip(finals, dossiers)
            ),
        ])
        try:
            report, cost, cmodel = llm.claude(CLAUDE_SYSTEM, prompt, web_search=10, effort="high")
            picks = llm.parse_json(report) or []
            report = re.sub(r"```json\s*\n[\s\S]*?```\s*$", "", report).strip()
        except Exception as e:
            print(f"[전수 스캔] Claude 최종 평가 실패, Gemini 순위로 대신함: {e}")
    else:
        print("[전수 스캔] ANTHROPIC_API_KEY 없음 → Gemini 순위로 상위 20")
    if not isinstance(picks, list) or not picks:
        picks = [{"ticker": f["ticker"], "market": f["market"], "rank": n + 1, "score": scores[(f["market"], f["ticker"])]["s"], "verdict": None,
                  "line": scores[(f["market"], f["ticker"])]["r"]} for n, f in enumerate(finals[:TOP])]

    now = dt.datetime.now(dt.timezone.utc).isoformat()
    by_key = {(p.get("market"), str(p.get("ticker"))): p for p in picks}
    final_keys = {(f["market"], f["ticker"]) for f in finals}
    rows = []
    for i in ranked[:KEEP_GEMINI] + [f for f in finals if f not in ranked[:KEEP_GEMINI]]:
        k = (i["market"], i["ticker"])
        p = by_key.get(k)
        rows.append({
            "id": f"{week}|{i['market']}|{i['ticker']}", "week_start": week, "market": i["market"], "ticker": i["ticker"], "name": i["name"],
            "facts": i["line"], "gemini_score": scores[k]["s"], "gemini_reason": scores[k]["r"], "finalist": k in final_keys,
            "rank": int(p["rank"]) if p and p.get("rank") else None, "claude_score": int(p["score"]) if p and p.get("score") is not None and cmodel else None,
            "verdict": p.get("verdict") if p else None, "line": p.get("line") if p else None, "created_at": now,
        })
    db.delete("stock_scan", f"week_start=eq.{week}")  # 같은 주에 다시 돌리면 새 결과로
    db.upsert("stock_scan", rows)
    db.upsert("scan_runs", [{
        "week_start": week, "ran_at": now, "universe": len(items), "scored": len(scores), "gemini_calls": calls,
        "models": " · ".join(x for x in [gmodel, cmodel] if x), "cost_usd": cost, "report": report or None,
    }])
    print(f"[전수 스캔] 완료: Gemini {calls}회, Claude ${cost:.2f}")

    top = sorted((r for r in rows if r["rank"]), key=lambda r: r["rank"])[:TOP]
    lines = [f"{r['rank']}. <b>{html.escape(r['name'])}</b> ({r['ticker']}) {r['claude_score'] or r['gemini_score']}점 {html.escape(r['line'] or '')}" for r in top]
    send(f"🧭 <b>주간 종목 전수 스캔</b> {week} · {len(scores):,}종목 판독\n" + "\n".join(lines) + f"\n<a href=\"{SITE}/research\">보고서 보기</a>")
