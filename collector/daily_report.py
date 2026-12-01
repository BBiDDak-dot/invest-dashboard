"""매일 아침 텔레그램으로 보내는 PDF 리포트.

내용: 실적 스크리닝 새 종목(국내·미국, 기업 개요·실적 상승 사유 Gemini 분석), 내부자 매매(코스피·코스닥 전체), 내 종목 공시.
사용법:
  python daily_report.py            하루 한 번(KST 오전)만 보냄. collect 워크플로가 끝날 때마다 불려도 이미 보냈으면 건너뜀
  python daily_report.py --test     시간·중복 검사 없이 최근 --days일치로 만들어 보냄(발송 기록 안 남김)
  python daily_report.py --out a.pdf  보내지 않고 파일만 만듦
필요한 값: SUPABASE_URL, SUPABASE_KEY, GEMINI_API_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
"""

import argparse
import datetime as dt
import html
import os
import tempfile
from concurrent.futures import ThreadPoolExecutor

import requests

import db
import earnings_report
from alerts import SITE, send
from notify import _sent, kr_hits, us_hits
from pdf_report import DOWN, UP, WIDTH, PageBreak, Paragraph, S, Spacer, build, markdown, para, table

KST = dt.timezone(dt.timedelta(hours=9))
SEND_HOURS = range(5, 12)  # 아침 수집(06:30 KST) 뒤 한 번. 오후 수집 때는 안 보냄
MAX_REPORTS = 20  # 하루에 새로 쓰는 분석 리포트 수 (실적 시즌에 몰리면 나머지는 표에만)


def _yoy(v, turn=None) -> str:
    if turn and "흑자" in turn:
        return turn
    return "-" if v is None else f"{v:+.0f}%"


def _num(v) -> str:
    return "-" if v is None else f"{v:,.0f}"


def _since(days: int) -> str:
    return (dt.date.today() - dt.timedelta(days=days)).isoformat()


def _watch() -> dict[str, dict]:
    return {w["ticker"]: w for w in db.select("watchlist", "select=ticker,name,starred")}


# ---------- 분석 리포트 ----------
def _report(key: str, row: dict, market: str) -> tuple[str | None, str | None]:
    """(본문, 오류). 이미 기업 개요까지 있는 리포트면 그대로 씀"""
    old = db.select("earnings_reports", f"select=body&id=eq.{key}")
    if old and "## 기업 개요" in old[0]["body"]:
        return old[0]["body"], None
    try:
        inp = earnings_report.report_input(row, market)
        body, model = earnings_report.write(inp)
        db.upsert("earnings_reports", [{
            "id": key, "market": market, "name": inp["name"], "period": row.get("period"),
            "body": body, "model": model, "created_at": dt.datetime.now(dt.timezone.utc).isoformat(),
        }])
        return body, None
    except Exception as e:  # 한 곳이 실패해도 나머지는 계속
        print(f"[리포트] {key} 실패: {e}")
        return (old[0]["body"] if old else None), str(e)


def _reports(items: list[tuple[str, dict, str]]) -> dict[str, tuple[str | None, str | None]]:
    with ThreadPoolExecutor(max_workers=4) as ex:
        res = ex.map(lambda it: _report(*it), items)
        return {it[0]: r for it, r in zip(items, res)}


# ---------- PDF 구성 ----------
def _kr_rows(rows: list[dict], watch: dict) -> list[list[str]]:
    out = [["회사", "분기", "매출(억원)", "매출 YoY", "영업이익 YoY", "순이익 YoY"]]
    for r in rows:
        star = "★ " if r.get("stock_code") in watch else ""
        out.append([f"{star}**{r['corp_name']}**", r.get("period") or r["date"], _num(r.get("revenue")),
                    _yoy(r.get("revenue_yoy")), _yoy(r.get("op_yoy"), r.get("op_turn")), _yoy(r.get("ni_yoy"), r.get("ni_turn"))])
    return out


def _us_rows(rows: list[dict], watch: dict) -> list[list[str]]:
    out = [["회사", "분기", "매출(백만$)", "매출 YoY", "영업이익 YoY", "순이익 YoY"]]
    for r in rows:
        star = "★ " if r["ticker"] in watch else ""
        out.append([f"{star}**{r['name']}** ({r['ticker']})", r["period"], _num(r.get("revenue")),
                    _yoy(r.get("revenue_yoy")), _yoy(r.get("op_yoy"), r.get("op_turn")), _yoy(r.get("ni_yoy"), r.get("ni_turn"))])
    return out


def _company_pages(title: str, link: str, body: str | None, err: str | None) -> list:
    story: list = [PageBreak()]
    if body:
        story += markdown(body)
    else:
        story += [para(f"# {title}", "h1"), para(f"분석 리포트를 쓰지 못함: {err or '시간 부족'}")]
    story.append(Paragraph(f'<link href="{html.escape(link)}" color="#0b6bcb">사이트에서 보기 →</link>', S["small"]))
    return story


def _insider_table(rows: list[dict], watch: dict) -> list:
    buys = [r for r in rows if r.get("direction") == "buy"]
    sells = [r for r in rows if r.get("direction") == "sell"]
    story = [para(f"매수 {len(buys)}건 · 매도 {len(sells)}건 (코스피·코스닥 임원·주요주주 보고, 주식 수 변동 있는 것만)", "small")]
    for label, group, color in (("매수", buys, UP), ("매도", sells, DOWN)):
        if not group:
            continue
        group.sort(key=lambda r: (r.get("stock_code") not in watch, r["corp_name"], r["date"]))
        data = [["날짜", "회사", "시장", "내용"]]
        for r in group:
            star = "★ " if r.get("stock_code") in watch else ""
            data.append([r["date"][5:], f"{star}**{r['corp_name']}**", r.get("market") or "", f"[{r.get('note') or r['title']}]({r['url']})"])
        hdr = Paragraph(f'<font color="{color.hexval().replace("0x", "#")}">●</font> <b>{label}</b>', S["h3"])
        story += [hdr, table(data, [WIDTH * 0.1, WIDTH * 0.25, WIDTH * 0.12, WIDTH * 0.53]), Spacer(1, 6)]
    return story


def build_pdf(path: str, kr: list, us: list, reports: dict, insider: list, discs: list, watch: dict, today: dt.date) -> None:
    story: list = [
        para(f"삐딱인베스팅 일일 리포트", "title"),
        para(f"{today:%Y-%m-%d} (KST) · 실적 스크리닝 국내 {len(kr)}곳·미국 {len(us)}곳 · 내부자 매매 {len(insider)}건 · 내 종목 공시 {len(discs)}건", "sub"),
        para("★ = 관심종목. 실적 스크리닝은 매출·영업이익·순이익이 모두 전년 동기보다 늘어난(흑자전환 포함) 최초 공시만 담음.", "small"),
        Spacer(1, 6),
    ]
    if kr:
        story += [para("실적 스크리닝 · 국내", "h2"), table(_kr_rows(kr, watch), [WIDTH * 0.3, WIDTH * 0.12] + [WIDTH * 0.145] * 4)]
    if us:
        story += [para("실적 스크리닝 · 미국 (매출 1억$↑)", "h2"), table(_us_rows(us, watch), [WIDTH * 0.3, WIDTH * 0.12] + [WIDTH * 0.145] * 4)]
    skipped = [k for k, (b, e) in reports.items() if not b]
    if len(reports) < len(kr) + len(us):
        story.append(para(f"분석 리포트는 하루 {MAX_REPORTS}곳까지 씀(관심종목·매출 큰 순). 나머지는 사이트 실적 스크리닝 화면에서 리포트를 만들 수 있음.", "small"))
    if skipped:
        story.append(para(f"리포트를 못 쓴 곳 {len(skipped)}곳은 사이트에서 다시 시도 가능.", "small"))
    if insider:
        story += [para("내부자 매매", "h2"), *_insider_table(insider, watch)]
    if discs:
        data = [["날짜", "종목", "공시"]]
        for d in discs:
            w = watch.get(d["ticker"], {})
            data.append([d["date"][5:], f"**{w.get('name', d['ticker'])}**", f"[{d['title']}]({d['url']})"])
        story += [para("내 종목 공시", "h2"), table(data, [WIDTH * 0.1, WIDTH * 0.22, WIDTH * 0.68])]

    for r in kr:
        key = f"kr-{r['id']}"
        if key in reports:
            story += _company_pages(r["corp_name"], f"{SITE}/earnings/r/{key}", *reports[key])
    for r in us:
        key = f"us-{r['id']}"
        if key in reports:
            story += _company_pages(r["name"], f"{SITE}/earnings/r/{key}", *reports[key])
    build(path, story, f"삐딱인베스팅 일일 리포트 {today:%Y-%m-%d}")


def send_document(path: str, caption: str) -> bool:
    token, chat = os.environ.get("TELEGRAM_BOT_TOKEN"), os.environ.get("TELEGRAM_CHAT_ID")
    if not token or not chat:
        print(f"[일일 리포트] 텔레그램 값 없음, 보내지 않음: {path}")
        return False
    with open(path, "rb") as f:
        r = requests.post(f"https://api.telegram.org/bot{token}/sendDocument",
                          data={"chat_id": chat, "caption": caption, "parse_mode": "HTML"},
                          files={"document": (os.path.basename(path), f, "application/pdf")}, timeout=120)
    if not r.ok:
        print(f"[일일 리포트] 텔레그램 실패 {r.status_code}: {r.text[:300]}")
    return r.ok


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--days", type=int, default=4, help="최근 며칠 안의 것 중 아직 안 담은 것 (주말 포함 여유)")
    ap.add_argument("--test", action="store_true", help="시간·중복 검사 없이 보내고 기록 안 남김")
    ap.add_argument("--out", default="", help="보내지 않고 이 경로에 PDF만 만듦")
    args = ap.parse_args()

    now = dt.datetime.now(KST)
    day_id = f"pdf:day:{now.date()}"
    check = not args.test and not args.out
    if check:
        if now.hour not in SEND_HOURS:
            print(f"[일일 리포트] 지금 {now:%H:%M} KST는 보내는 시간(오전)이 아님")
            return
        if _sent([day_id]):
            print(f"[일일 리포트] 오늘({now.date()}) 이미 보냄")
            return

    def fresh(prefix: str, rows: list[dict], key="id") -> list[dict]:
        if not check:
            return rows
        done = _sent([f"pdf:{prefix}:{r[key]}" for r in rows])
        return [r for r in rows if f"pdf:{prefix}:{r[key]}" not in done]

    watch = _watch()
    kr = fresh("kr", kr_hits(args.days))
    us = fresh("us", us_hits(args.days))
    insider = fresh("sig", db.select("signal_disclosures", f"select=*&category=eq.내부자 매매&date=gte.{_since(args.days)}&order=date.desc"))
    discs = fresh("disc", db.select("disclosures", f"select=id,ticker,date,title,url&date=gte.{_since(args.days)}&order=date.desc,id"))
    kr.sort(key=lambda r: (r.get("stock_code") not in watch, -(r.get("revenue") or 0)))
    us.sort(key=lambda r: (r["ticker"] not in watch, -(r.get("revenue") or 0)))
    print(f"[일일 리포트] 국내 {len(kr)} · 미국 {len(us)} · 내부자 {len(insider)} · 내 종목 공시 {len(discs)}")

    if not (kr or us or insider or discs):
        if check:
            send(f"🗞 삐딱인베스팅 일일 리포트 {now:%m/%d}: 새 실적·내부자 매매·공시 없음")
            db.upsert("sent_alerts", [{"id": day_id, "kind": "pdf"}])
        return

    # 관심종목 먼저, 그다음 매출 큰 순으로 하루 MAX_REPORTS곳까지 분석 리포트
    todo = [(f"kr-{r['id']}", r, "KR") for r in kr] + [(f"us-{r['id']}", r, "US") for r in us]
    todo.sort(key=lambda t: (((t[1].get("stock_code") or t[1].get("ticker")) not in watch), t[2] == "US"))
    reports = _reports(todo[:MAX_REPORTS]) if todo else {}

    path = args.out or os.path.join(tempfile.gettempdir(), f"bbiddak-daily-{now:%Y%m%d}.pdf")
    build_pdf(path, kr, us, reports, insider, discs, watch, now.date())
    print(f"[일일 리포트] PDF {os.path.getsize(path) / 1024:.0f}KB: {path}")
    if args.out:
        return

    names = [r["corp_name"] for r in kr[:5]] + [r["name"] for r in us[:5]]
    buys = sum(1 for r in insider if r.get("direction") == "buy")
    caption = (
        f"🗞 <b>삐딱인베스팅 일일 리포트</b> {now:%m/%d}\n"
        f"📈 실적 스크리닝 국내 {len(kr)} · 미국 {len(us)}" + (f" ({html.escape(', '.join(names))}{' 외' if len(kr) + len(us) > len(names) else ''})" if names else "") + "\n"
        f"👤 내부자 매매 {len(insider)}건 (매수 {buys} · 매도 {len(insider) - buys})\n"
        f"📢 내 종목 공시 {len(discs)}건" + (" · 시험 발송" if args.test else "")
    )[:1000]
    if send_document(path, caption) and check:
        ids = [day_id] + [f"pdf:kr:{r['id']}" for r in kr] + [f"pdf:us:{r['id']}" for r in us]
        ids += [f"pdf:sig:{r['id']}" for r in insider] + [f"pdf:disc:{r['id']}" for r in discs]
        db.upsert("sent_alerts", [{"id": i, "kind": "pdf"} for i in ids])


if __name__ == "__main__":
    main()
