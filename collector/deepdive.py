"""이벤트 딥다이브 → event_reports 테이블, 텔레그램.

보유·관심종목(+ 이번 주 전수 스캔 상위 국내 종목)에 아래 일이 생기면 원인을 조사해 보고서를 남김.
- 실적: 국내 잠정실적 공시, 미국 8-K Item 2.02(실적 발표)
- 큰 공시: 유상증자·CB·합병·대규모 계약·자사주·최대주주 변경 등 (미국 8-K 주요 Item)
- 급등락: 하루 등락률 국내 ±7%, 미국 ±8% 이상
조사(자료 읽고 사실 정리) = 무료 Gemini, 투자 판단(내 전략·보유에 주는 영향) = Claude Opus 5.5.
같은 종목·같은 날 일은 한 보고서로 묶고, 한 번 쓴 보고서는 다시 쓰지 않음.
사용법: main.py --only "이벤트 딥다이브" (collect·collect-fast 끝에 실행)
"""

import datetime as dt
import html
import os
import re

import db
import earnings
import earnings_report as er
import llm
from alerts import SITE, send

LOOKBACK_DAYS = 3
MAX_PER_RUN = int(os.environ.get("DEEPDIVE_MAX", "4"))  # 한 번에 새로 쓰는 보고서 수 (Claude 비용 상한)
MOVE = {"KR": 7.0, "US": 8.0}
KR_EARN = re.compile(r"잠정\)?실적|영업\(잠정\)")
KR_BIG = re.compile(
    r"유상증자|무상증자|전환사채|신주인수권|교환사채|합병|분할|최대주주변경|공개매수|단일판매|공급계약|자기주식|자사주|소각|"
    r"감자|영업정지|거래정지|횡령|배임|소송|상장폐지|관리종목|투자판단|타법인주식|생산중단|임상|품목허가|기술이전|라이선스"
)
US_EARN_ITEM = "2.02"
US_BIG_ITEMS = {"1.01", "1.02", "1.03", "2.01", "2.03", "2.05", "2.06", "3.01", "4.01", "4.02", "5.01", "5.02"}
SEVERITY_LABEL = {1: "낮음", 2: "보통", 3: "주의", 4: "높음", 5: "매우 높음"}

RESEARCH_SYSTEM = """너는 개인 투자자의 리서치센터에서 이벤트 조사를 맡은 애널리스트임. 종목에 생긴 일(실적·공시·급등락)의 원인을 주어진 자료(공시 원문·기사)만으로 정리함.
규칙: 한국어, 개조식, "~음/~함" 체. 자료에 있는 사실만 쓰고 근거 끝에 [자료 n]. 자료로 원인을 확인 못 하면 "자료에서 확인 안 됨"이라고 씀. 주가 전망은 쓰지 않음.
형식(마크다운):
## 무슨 일이 있었나 — 2~3줄
## 원인과 내용 — 숫자(금액·비율·기간·상대방) 중심
## 시장 반응·해석 — 기사에 나온 시장·증권가 해석 (없으면 생략)
## 아직 모르는 것 — 확인이 필요한 점"""

JUDGE_SYSTEM = """너는 개인 투자자 한 명을 위한 리서치센터장임. 애널리스트가 정리한 이벤트 조사와 투자자의 전략·보유 현황을 보고, 이 일이 투자 논리에 주는 영향을 판단함.
태도: 과잉 반응을 경계하되 논리가 깨지는 신호는 분명히 말함. 매수·매도 지시가 아니라 판단 재료. 한국어, 개조식, "~음/~함" 체.
출력:
맨 첫 줄에 JSON 한 줄: {"severity":1~5,"impact":"긍정|부정|중립","action":"유지|비중 확대 검토|비중 축소 검토|관찰|해당 없음","headline":"한 줄 요약(40자 이내)"}
그 아래 마크다운:
## 판단 — 3줄 (투자 논리가 강화/유지/훼손 중 무엇인지)
## 근거
## 반대 시나리오 — 내 판단이 틀릴 수 있는 경우
## 다음에 확인할 것 — 날짜·지표"""


def _since() -> str:
    return (dt.date.today() - dt.timedelta(days=LOOKBACK_DAYS)).isoformat()


def _items(title: str) -> set[str]:
    m = re.search(r"Item ([\d.,\s]+)", title)
    return {x.strip() for x in m.group(1).split(",")} if m else set()


# ---------- 이벤트 찾기 ----------
def find_events() -> dict[str, dict]:
    watch = {w["ticker"]: w for w in db.select("watchlist", "select=ticker,name,market,corp_code,sector,idea,risk,sell_signal,avg_price,quantity,starred")}
    events: dict[str, dict] = {}

    def add(w: dict, date: str, kind: str, trigger: str, ref: dict | None = None):
        key = f"{w['ticker']}:{date}"
        e = events.setdefault(key, {"id": key, "ticker": w["ticker"], "name": w["name"], "market": w["market"], "date": date, "kinds": [], "triggers": [], "refs": [], "watch": w})
        if kind not in e["kinds"]:
            e["kinds"].append(kind)
        e["triggers"].append(trigger)
        if ref:
            e["refs"].append(ref)

    # 공시 (실적 포함)
    for d in db.select("disclosures", f"select=id,ticker,date,title,url&date=gte.{_since()}&order=date"):
        w = watch.get(d["ticker"])
        if not w:
            continue
        t = re.sub(r"\s+", "", d["title"])
        if d["id"].startswith("SEC-"):
            items = _items(d["title"])
            if US_EARN_ITEM in items:
                add(w, d["date"], "실적", d["title"], d)
            elif items & US_BIG_ITEMS:
                add(w, d["date"], "공시", d["title"], d)
        elif KR_EARN.search(t):
            add(w, d["date"], "실적", d["title"], d)
        elif KR_BIG.search(t) and "정정" not in t[:6]:
            add(w, d["date"], "공시", d["title"], d)

    # 이번 주 전수 스캔 상위 국내 종목의 시그널 공시 (관심종목 밖)
    try:
        scan = db.select("stock_scan", "select=ticker,name,market&rank=not.is.null&order=week_start.desc,rank&limit=20")
    except Exception:
        scan = []
    kr_scan = {s["ticker"]: s for s in scan if s["market"] == "KR" and s["ticker"] not in watch}
    if kr_scan:
        codes = ",".join(f'"{c}"' for c in kr_scan)
        for s in db.select("signal_disclosures", f"select=id,stock_code,date,title,url,category&date=gte.{_since()}&stock_code=in.({codes})"):
            if s["category"] in ("내부자 매매", "5% 지분"):
                continue
            sc = kr_scan[s["stock_code"]]
            w = {"ticker": sc["ticker"], "name": sc["name"], "market": "KR", "scan": True}
            add(w, s["date"], "공시", s["title"], {"id": s["id"], "title": s["title"], "url": s["url"], "date": s["date"]})

    # 급등락 (관심종목 일별 시세)
    for p in db.select("prices", f"select=ticker,date,close,change_pct&date=gte.{_since()}"):
        w = watch.get(p["ticker"])
        if w and p.get("change_pct") is not None and abs(p["change_pct"]) >= MOVE[w["market"]]:
            add(w, p["date"], "급등락", f"주가 {p['change_pct']:+.1f}% (종가 {p['close']:,})")
    return events


# ---------- 자료 모으기 ----------
def _strip_html(s: str) -> str:
    return er._html_text(s)


def _kr_disclosure_text(rcept_no: str) -> str:
    key = os.environ.get("DART_API_KEY")
    if not key or not re.fullmatch(r"\d{14}", rcept_no):
        return ""
    try:
        return _strip_html(earnings._document(key, rcept_no))[:15000]
    except Exception as e:
        print(f"[딥다이브] DART 원문 {rcept_no} 실패: {e}")
        return ""


def _us_filing_text(url: str) -> list[dict]:
    m = re.search(r"/data/(\d+)/(\d{18})/", url)
    if not m:
        return []
    cik, acc = int(m.group(1)), m.group(2)
    accn = f"{acc[:10]}-{acc[10:12]}-{acc[12:]}"
    out = []
    try:
        base, files = er._files(cik, accn)
        picks = [f for f in files if re.search(r"ex-?99.*\.htm", f["name"], re.I)][:2] or [f for f in files if f["name"] == url.rsplit("/", 1)[-1]]
        for f in picks:
            out.append({"title": f"SEC {f['name']}", "url": f"{base}/{f['name']}", "text": _strip_html(er._sec(f"{base}/{f['name']}").text)[:25000]})
    except Exception as e:
        print(f"[딥다이브] SEC 원문 실패: {e}")
    return out


def _kr_news(name: str, code: str, date: str) -> list[dict]:
    base = dt.date.fromisoformat(date)
    start, end = base - dt.timedelta(days=1), min(base + dt.timedelta(days=1), dt.date.today())
    out = []
    for aid in (er._stock_news(code, start, end) or er._naver_search(f'"{name}"', start, end))[:10]:
        a = er._article(aid)
        if a and len(a["text"]) > 100 and name in (a["title"] + a["text"][:400]):
            out.append({"title": f"{a['title']} ({a['source']})" if a["source"] else a["title"], "url": a["url"], "text": a["text"][:5000]})
        if len(out) >= 5:
            break
    return out


def gather(e: dict) -> list[dict]:
    docs: list[dict] = []
    for ref in e["refs"][:3]:
        if e["market"] == "KR":
            text = _kr_disclosure_text(ref["id"])
            docs.append({"title": f"공시 원문: {ref['title']}", "url": ref["url"], "text": text or "(원문 못 읽음, 제목만)"})
        else:
            docs += _us_filing_text(ref["url"])
    if e["market"] == "KR":
        docs += _kr_news(e["name"], e["ticker"], e["date"])
    return docs


def _position(w: dict) -> str:
    if w.get("scan"):
        return "이번 주 전수 스캔 상위 후보 (미보유, 관심종목 아님)"
    held = (w.get("quantity") or 0) > 0
    parts = [f"{'보유 중' if held else '관심종목(미보유)'}{', 톱픽' if w.get('starred') else ''}"]
    if held and w.get("avg_price"):
        parts.append(f"평단 {w['avg_price']:,} · 수량 {w['quantity']:,}")
    for k, label in (("sector", "섹터"), ("idea", "투자 아이디어"), ("risk", "리스크"), ("sell_signal", "매도 신호")):
        if w.get(k):
            parts.append(f"{label}: {w[k]}")
    return "\n".join(parts)


def _earnings_facts(e: dict) -> str:
    """실적 이벤트면 사이트가 파싱한 숫자를 붙임"""
    if "실적" not in e["kinds"]:
        return ""
    if e["market"] == "KR":
        ids = ",".join(f'"{r["id"]}"' for r in e["refs"])
        rows = db.select("earnings_screen", f"select=*&id=in.({ids})") if ids else []
        return "\n".join(er.report_input(r, "KR")["facts"] for r in rows)
    rows = db.select("us_earnings", f"select=*&ticker=eq.{e['ticker']}&order=period.desc&limit=1")
    return er.report_input(rows[0], "US")["facts"] if rows else ""


# ---------- 보고서 ----------
def investigate(e: dict, strategy: str) -> dict:
    docs = gather(e)
    facts = _earnings_facts(e)
    head = f"{'한국' if e['market'] == 'KR' else '미국'} 상장사 {e['name']}({e['ticker']}) {e['date']}: " + " / ".join(e["triggers"])
    prompt = "\n\n".join([head, facts, *[f"[자료 {i + 1}] {d['title']}\n{d['text']}" for i, d in enumerate(docs)]]) if docs else head + "\n(자료 없음)"
    research, gmodel = llm.gemini(prompt, RESEARCH_SYSTEM, models=llm.GEMINI_WRITE, timeout=180)
    row = {
        "id": e["id"], "date": e["date"], "ticker": e["ticker"], "market": e["market"], "name": e["name"],
        "kind": "·".join(e["kinds"]), "trigger": " / ".join(e["triggers"])[:1000], "research": research,
        "sources": [{"title": d["title"], "url": d["url"]} for d in docs], "models": gmodel, "cost_usd": 0,
        "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
    }
    if llm.has_claude():
        prompt2 = "\n\n".join([
            f"# 이벤트\n{head}", facts, f"# 애널리스트 조사 (Gemini)\n{research}",
            f"# 이 종목에 대한 투자자 상황\n{_position(e['watch'])}", f"# 투자자 전략\n{strategy}",
        ])
        try:
            judged, cost, cmodel = llm.claude(JUDGE_SYSTEM, prompt2, effort="medium", max_tokens=16000)
            first, _, rest = judged.partition("\n")
            meta = llm.parse_json(first) or {}
            row.update({
                "judgment": rest.strip() if meta else judged, "severity": int(meta.get("severity") or 0) or None,
                "impact": meta.get("impact"), "action": meta.get("action"), "headline": meta.get("headline"),
                "models": f"{gmodel} · {cmodel}", "cost_usd": cost,
            })
        except Exception as ex:
            print(f"[딥다이브] {e['id']} Claude 판단 실패: {ex}")
    return row


def collect() -> None:
    try:
        db.select("event_reports", "select=id&limit=1")
    except Exception:
        print("[딥다이브] event_reports 테이블 없음: Supabase에서 026_ai_research.sql을 실행해야 함. 건너뜀")
        return
    events = find_events()
    if not events:
        print("[딥다이브] 새 이벤트 없음")
        return
    ids = ",".join(f'"{k}"' for k in events)
    done = {r["id"] for r in db.select("event_reports", f"select=id&id=in.({ids})")}
    order = {"실적": 0, "공시": 1, "급등락": 2}
    todo = sorted((e for k, e in events.items() if k not in done), key=lambda e: (min(order[k] for k in e["kinds"]), e["date"]))
    if not todo:
        print("[딥다이브] 새 이벤트 없음")
        return
    print(f"[딥다이브] 새 이벤트 {len(todo)}건, 이번에 {min(len(todo), MAX_PER_RUN)}건 조사")
    strategy = llm.strategy_context()
    for e in todo[:MAX_PER_RUN]:
        try:
            row = investigate(e, strategy)
        except Exception as ex:  # 다음 수집 때 다시 시도
            print(f"[딥다이브] {e['id']} 실패: {ex}")
            continue
        db.upsert("event_reports", [row])
        sev = row.get("severity")
        icon = {"긍정": "🟢", "부정": "🔴"}.get(row.get("impact") or "", "⚪")
        line = row.get("headline") or row["trigger"][:80]
        meta = f"{icon} 영향 {row.get('impact') or '-'} · 중요도 {SEVERITY_LABEL.get(sev, '-')} · {row.get('action') or ''}" if sev else "(판단 없음: Gemini 조사만)"
        send(
            f"🔎 <b>이벤트 딥다이브 · {html.escape(e['name'])}</b> [{row['kind']}] {e['date']}\n{html.escape(line)}\n{meta}\n"
            f"<a href=\"{SITE}/research/e/{requests_quote(e['id'])}\">보고서</a>"
        )


def requests_quote(s: str) -> str:
    from urllib.parse import quote

    return quote(s, safe="")
