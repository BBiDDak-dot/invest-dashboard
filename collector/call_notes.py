"""컨콜 후기: 반도체·소부장 기업의 실적 컨퍼런스콜·주주총회·IR 후기를 모아 기술 포인트만 정리함.

1) 출처
   - 네이버 블로그 검색: 회사마다 "컨퍼런스콜·컨콜·주주총회" 검색 (국내 기업 + 해외 기업 한글 이름)
   - Motley Fool 컨콜 전사(무료): 해외 기업 실적 발표 전사 원문
   - 반도체 뉴스레터 RSS(SemiAnalysis·Fabricated Knowledge·Chipstrat): 실적·컨콜을 다룬 글만
2) Gemini가 글마다 점수(0~3: 컨콜·주총 내용을 기술 중심으로 정리했는가), 회사, 종류, 핵심 포인트 3~5줄, 기술 키워드를 붙임
3) 거른 글도 call_notes에 남겨 다시 판단하지 않음(selected=false)

시즌: 글을 쓴 달로 정함. 10~12월=그해 3Q, 1~3월=전년 4Q(3월 주총 포함), 4~6월=1Q, 7~9월=2Q
"""

import datetime as dt
import email.utils
import hashlib
import html
import json
import os
import re
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor

import requests

import db
from earnings_report import BROWSER

# (이름, 검색에 쓸 다른 이름들, 지역, 미국 티커 — Motley Fool 전사용)
KR = [
    ("삼성전자", []), ("SK하이닉스", ["하이닉스"]), ("한미반도체", []), ("리노공업", []), ("이오테크닉스", []),
    ("원익IPS", []), ("주성엔지니어링", []), ("ISC", ["아이에스시"]), ("HPSP", []), ("피에스케이홀딩스", []),
    ("피에스케이", []), ("솔브레인", []), ("동진쎄미켐", []), ("테스", []), ("유진테크", []), ("하나마이크론", []),
    ("티씨케이", []), ("파크시스템스", []), ("고영", []), ("넥스틴", []), ("디아이", []), ("에스티아이", []),
    ("오로스테크놀로지", []), ("케이씨텍", []), ("원익QnC", []), ("하나머티리얼즈", []), ("대덕전자", []),
    ("심텍", []), ("이수페타시스", []), ("DB하이텍", []), ("삼성전기", []), ("LG이노텍", []), ("SFA반도체", []),
]
US = [
    ("엔비디아", ["NVIDIA", "Nvidia"], "NVDA"), ("TSMC", ["Taiwan Semiconductor"], "TSM"), ("브로드컴", ["Broadcom"], "AVGO"),
    ("AMD", ["Advanced Micro"], "AMD"), ("마이크론", ["Micron"], "MU"), ("ASML", [], "ASML"),
    ("어플라이드머티어리얼즈", ["어플라이드 머티어리얼즈", "Applied Materials"], "AMAT"), ("램리서치", ["Lam Research"], "LRCX"),
    ("KLA", ["케이엘에이"], "KLAC"), ("인텔", ["Intel"], "INTC"), ("퀄컴", ["Qualcomm"], "QCOM"), ("Arm", ["ARM Holdings", "암 홀딩스"], "ARM"),
    ("마벨", ["Marvell"], "MRVL"), ("테라다인", ["Teradyne"], "TER"), ("샌디스크", ["Sandisk", "SanDisk"], "SNDK"),
    ("웨스턴디지털", ["Western Digital"], "WDC"), ("시놉시스", ["Synopsys"], "SNPS"), ("케이던스", ["Cadence"], "CDNS"),
    ("코히어런트", ["Coherent"], "COHR"), ("엔테그리스", ["Entegris"], "ENTG"), ("온투이노베이션", ["Onto Innovation"], "ONTO"),
    ("셀레스티카", ["Celestica"], "CLS"), ("아리스타", ["Arista"], "ANET"), ("도쿄일렉트론", ["Tokyo Electron"], None),
    ("어드반테스트", ["Advantest"], None), ("디스코", ["DISCO"], None), ("ASM인터내셔널", ["ASM International"], None),
]

QUERIES = ["{} 컨퍼런스콜", "{} 컨콜", "{} 주주총회 후기"]
# 검색 결과 제목·요약에 이 말이 있어야 후보로 봄
CALL_WORD = re.compile(r"컨퍼런스\s?콜|콘퍼런스\s?콜|컨콜|어닝\s?콜|실적\s?발표|실적\s?설명|기업\s?설명회|\bIR\b|주총|주주\s?총회|Q&A|가이던스|earnings call", re.I)
FEEDS = [
    ("SemiAnalysis", "https://newsletter.semianalysis.com/feed"),
    ("Fabricated Knowledge", "https://www.fabricatedknowledge.com/feed"),
    ("Chipstrat", "https://www.chipstrat.com/feed"),
]
FEED_WORD = re.compile(r"earnings|quarter|\bQ[1-4]\b|\bF?Q[1-4]\s?'?\d{2}|conference call|guidance|investor day|shareholder", re.I)
GAP = 3  # 네이버 검색 사이 쉬는 초
PER_COMPANY = 12  # 회사마다 검색 결과에서 볼 글 수 (네이버 검색 순서대로)
FIRST_SEASON = "2026.3Q"  # 처음 실행 때 이 시즌부터 채움

SYSTEM = """너는 반도체·소부장(소재·부품·장비) 산업 애널리스트다. 기술을 깊이 공부하려는 투자자를 위해,
각 글이 특정 기업의 실적 컨퍼런스콜·주주총회·IR(기업설명회)·실적 발표 내용을 정리한 후기인지 판단하고 기술·사업 포인트를 뽑는다.

점수(score):
3 = 컨콜·주총 Q&A나 경영진 발언을 구체적으로 정리했고 제품·공정·고객·수요·가격·CAPA·로드맵 정보가 풍부함 (컨콜 전사 원문도 3)
2 = 컨콜·실적 발표 내용을 정리했지만 기술 정보는 보통
1 = 실적 숫자·주가 위주, 뉴스 재가공, 짧은 감상
0 = 무관, 광고, 같은 문장 반복하는 자동 생성 글, 다른 회사 이야기.
    컨콜·주총·IR·실적 발표를 다루지 않은 글(기술 분석·학회 리뷰 등)은 내용이 좋아도 0
    발표 전 일정 안내·미리보기 글은 1

company: 글의 주인공 기업. 주어진 대상 목록 이름 그대로 (없으면 빈 문자열)
kind: 컨콜 / 주총 / IR / 실적발표 / 기타
title_ko: 제목의 한국어 (한국어 글은 원제목 그대로)
points: 핵심 포인트 3~5개, 한국어, 각 90자 안. 경영진이 말한 기술·제품·고객·수요·가격·투자 계획을 숫자와 함께 구체적으로. 주가 이야기는 넣지 않음. 점수 0~1이면 빈 배열
tech: 이 글에서 나온 기술·제품 키워드 0~5개 (예: HBM4, 1c DRAM, 하이브리드 본딩, CoWoS, 2nm GAA, High-NA EUV, TC 본더, 유리기판, CPO). 짧은 명사로"""

SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "i": {"type": "INTEGER"},
            "score": {"type": "INTEGER"},
            "company": {"type": "STRING"},
            "kind": {"type": "STRING", "enum": ["컨콜", "주총", "IR", "실적발표", "기타"]},
            "title_ko": {"type": "STRING"},
            "points": {"type": "ARRAY", "items": {"type": "STRING"}},
            "tech": {"type": "ARRAY", "items": {"type": "STRING"}},
        },
        "required": ["i", "score", "company", "kind", "title_ko", "points", "tech"],
    },
}
MODELS = [os.environ.get("GEMINI_MODEL") or "gemini-4-argon", "gemini-flash-lite-latest", "gemini-flash-latest"]
BATCH = 12
BODY = 3500  # 블로그 글 본문 앞부분만 (글자)
TRANSCRIPT = 40000  # 전사는 길어서 Q&A까지 들어가게 넉넉히
KST = dt.timezone(dt.timedelta(hours=9))


def season(d: dt.date) -> str:
    q = (d.month - 1) // 3
    return f"{d.year - 1}.4Q" if q == 0 else f"{d.year}.{q}Q"


def season_start(s: str) -> dt.date:
    y, q = int(s[:4]), int(s[5])
    return dt.date(y + 1, 1, 1) if q == 4 else dt.date(y, q * 3 + 1, 1)


def _text(s: str) -> str:
    s = re.sub(r"<(script|style)[\s\S]*?</\1>", " ", s or "")
    s = re.sub(r"<br\s*/?>|</(p|div|li|h\d)>", "\n", s)
    s = html.unescape(re.sub(r"<[^>]+>", " ", s))
    s = re.sub(r"[ \t​\xa0]+", " ", s)
    return re.sub(r"\n\s*\n+", "\n", s).strip()


def _get(url: str, headers=None, timeout=20) -> str:
    try:
        r = requests.get(url, headers=headers or BROWSER, timeout=timeout)
        return r.text if r.ok else ""
    except requests.RequestException:
        return ""


def _id(url: str) -> str:
    return hashlib.sha1(url.encode()).hexdigest()[:20]


# ---------- 네이버 블로그 ----------
STATS: dict[str, int] = {}


def naver_search(query: str, start: dt.date, end: dt.date) -> list[dict]:
    d1, d2 = start.strftime("%Y%m%d"), end.strftime("%Y%m%d")
    url = ("https://search.naver.com/search.naver?ssc=tab.blog.all&sm=tab_opt"
           f"&query={requests.utils.quote(query)}&nso=so%3Ar%2Cp%3Afrom{d1}to{d2}")
    page = ""
    for wait in (0, 60, 180):  # 네이버는 연달아 검색하면 403 → 쉬었다가 다시
        time.sleep(wait)
        try:
            r = requests.get(url, headers=BROWSER, timeout=20)
        except requests.RequestException:
            STATS["오류"] = STATS.get("오류", 0) + 1
            continue
        STATS[str(r.status_code)] = STATS.get(str(r.status_code), 0) + 1
        if r.status_code != 403:
            page = r.text if r.ok else ""
            break
    out, seen = [], set()
    for chunk in page.split('data-template-id="ugcItem"')[1:]:
        m = re.search(r'href="(https://blog\.naver\.com/([A-Za-z0-9_-]+)/(\d+))"[^>]*>\s*<span[^>]*headline1[^>]*>([\s\S]*?)</span>', chunk)
        if not m or m.group(1) in seen:
            continue
        seen.add(m.group(1))
        blog = re.search(r'profile-info-title-text[\s\S]*?<span[^>]*>([\s\S]*?)</span>', chunk)
        desc = re.search(r'<span[^>]*text-type-body1[^>]*>([\s\S]*?)</span>', chunk)
        out.append({
            "url": m.group(1), "blog_id": m.group(2), "log_no": m.group(3),
            "title": _text(m.group(4)), "blog": _text(blog.group(1)) if blog else m.group(2),
            "desc": _text(desc.group(1)) if desc else "",
        })
    return out


def naver_post(blog_id: str, log_no: str) -> tuple[str, dt.datetime | None]:
    page = _get(f"https://blog.naver.com/PostView.naver?blogId={blog_id}&logNo={log_no}")
    i = page.find("se-main-container")
    body = _text(page[i: i + 400000]) if i >= 0 else ""
    body = body.split("공감한 사람 보러가기")[0]
    when = None
    m = re.search(r'se_publishDate[^>]*>\s*(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\.\s*(\d{1,2}):(\d{2})', page)
    if m:
        y, mo, d, h, mi = map(int, m.groups())
        when = dt.datetime(y, mo, d, h, mi, tzinfo=KST)
    return body, when


def naver_items(since: dt.date, today: dt.date) -> list[dict]:
    targets = [(n, a, "국내") for n, a in KR] + [(n, a, "해외") for n, a, _ in US]
    jobs = [(n, a, region, q.format(n)) for n, a, region in targets for q in QUERIES]

    def one(job):
        name, alias, region, q = job
        names = [name] + alias
        hits = []
        for it in naver_search(q, since, today):
            text = f"{it['title']} {it['desc']}"
            if any(x.lower() in text.lower() for x in names) and CALL_WORD.search(text):
                hits.append({**it, "company": name, "region": region})
        time.sleep(GAP)
        return name, hits

    by_company: dict[str, list[dict]] = {}
    for name, hits in map(one, jobs):  # 한 번에 하나씩 (동시에 하면 바로 막힘)
        if True:
            bucket = by_company.setdefault(name, [])
            for h in hits:
                if h["url"] not in {b["url"] for b in bucket}:
                    bucket.append(h)
    items = []
    for name, bucket in by_company.items():
        for h in bucket[:PER_COMPANY]:
            items.append({
                "id": _id(h["url"]), "url": h["url"], "title": h["title"], "blog": h["blog"], "source": "네이버 블로그",
                "lang": "ko", "company": h["company"], "region": h["region"], "_post": (h["blog_id"], h["log_no"]), "_desc": h["desc"],
            })
    raw = {n: len(b) for n, b in by_company.items() if b}
    print(f"[컨콜 후기] 네이버 블로그 후보 {len(items)}건 ({len(jobs)}번 검색, 응답 {STATS}, 회사별 {raw})")
    return items


# ---------- Motley Fool 컨콜 전사 ----------
def fool_items(since: dt.date, today: dt.date) -> list[dict]:
    tick = {t.lower(): n for n, _, t in US if t}
    months, d = [], since.replace(day=1)
    while d <= today:
        months.append(d)
        d = (d + dt.timedelta(days=32)).replace(day=1)
    items, seen = [], set()
    for m in months:
        page = _get(f"https://www.fool.com/sitemap/{m.year}/{m.month:02d}", {"User-Agent": BROWSER["User-Agent"]}, 30)
        for path, y, mo, dd, slug in re.findall(r"(/earnings/call-transcripts/(\d{4})/(\d{2})/(\d{2})/([a-z0-9-]+)/)", page):
            t = re.search(r"-([a-z]+)-q[1-4]-\d{4}-earnings-call-transcript", slug)
            if not t or t.group(1) not in tick or path in seen:
                continue
            day = dt.date(int(y), int(mo), int(dd))
            if day < since:
                continue
            seen.add(path)
            url = "https://www.fool.com" + path
            title = slug.replace("-", " ").title()  # 본문 읽을 때 원제목으로 바꿈
            items.append({
                "id": _id(url), "url": url, "title": title, "blog": "Motley Fool", "source": "Motley Fool 전사", "lang": "en",
                "company": tick[t.group(1)], "region": "해외", "published_at": dt.datetime(day.year, day.month, day.day, tzinfo=KST), "_fool": True,
            })
    print(f"[컨콜 후기] Motley Fool 전사 {len(items)}건")
    return items


def fool_body(url: str) -> tuple[str, str]:
    page = _get(url, {"User-Agent": BROWSER["User-Agent"]}, 30)
    m = re.search(r'<meta[^>]+property="og:title"[^>]+content="([^"]*)"', page)
    i = page.find("article-body")
    return (_text(page[i:]) if i >= 0 else ""), (html.unescape(m.group(1)) if m else "")


# ---------- 반도체 뉴스레터 ----------
def feed_items(since: dt.date) -> list[dict]:
    names = [n for n, _, _ in US] + [a for _, al, _ in US for a in al] + ["SK hynix", "Hynix", "Samsung"]
    name_re = re.compile("|".join(re.escape(n) for n in names), re.I)
    items = []
    for source, url in FEEDS:
        try:
            root = ET.fromstring(requests.get(url, headers={"User-Agent": "Mozilla/5.0"}, timeout=30).content)
        except Exception as e:
            print(f"[컨콜 후기] {source} 실패: {e}")
            continue
        for e in root.findall(".//item"):
            title = _text(e.findtext("title") or "")
            link = (e.findtext("link") or "").strip()
            body = _text(e.findtext("{http://purl.org/rss/1.0/modules/content/}encoded") or e.findtext("description") or "")
            try:
                when = email.utils.parsedate_to_datetime(e.findtext("pubDate") or "")
            except (TypeError, ValueError):
                continue
            if not link or when.date() < since:
                continue
            head = f"{title} {e.findtext('description') or ''}"
            if not (name_re.search(head) and FEED_WORD.search(f"{head} {body[:3000]}")):
                continue
            items.append({
                "id": _id(link), "url": link, "title": title, "blog": source, "source": source, "lang": "en",
                "company": None, "region": "해외", "published_at": when, "_body": body,
            })
    print(f"[컨콜 후기] 뉴스레터 후보 {len(items)}건")
    return items


# ---------- Gemini ----------
def _gemini(key: str, prompt: str) -> tuple[list[dict], str]:
    body = {
        "systemInstruction": {"parts": [{"text": SYSTEM}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"responseMimeType": "application/json", "responseSchema": SCHEMA, "temperature": 0.2},
    }
    last = None
    for model in MODELS:
        for wait in (0, 60):
            time.sleep(wait)
            r = requests.post(
                f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                params={"key": key}, json=body, timeout=180,
            )
            if r.status_code in (400, 404):  # 못 쓰는 모델·입력 초과 → 다음 모델
                last = f"{model} {r.status_code}"
                break
            if r.status_code in (429, 500, 503):
                last = f"{model} {r.status_code}"
                continue
            r.raise_for_status()
            data = r.json()
            return json.loads(data["candidates"][0]["content"]["parts"][0]["text"]), data.get("modelVersion", model)
    raise RuntimeError(f"Gemini 실패: {last}")


def classify(key: str, items: list[dict]) -> None:
    targets = ", ".join([n for n, _ in KR] + [n for n, _, _ in US])
    posts = [it for it in items if not it.get("_fool")]
    groups = [[it] for it in items if it.get("_fool")] + [posts[i: i + BATCH] for i in range(0, len(posts), BATCH)]
    for chunk in groups:
        lines = [
            json.dumps({"i": i, "company_hint": it.get("company") or "", "source": it["blog"], "title": it["title"],
                        "body": it["_text"][: TRANSCRIPT if it.get("_fool") else BODY]}, ensure_ascii=False)
            for i, it in enumerate(chunk)
        ]
        prompt = f"대상 기업 목록: {targets}\n\n글 목록 (한 줄에 하나, JSON):\n" + "\n".join(lines)
        try:
            res, model = _gemini(key, prompt)
        except Exception as e:  # 실패분은 저장 안 하고 다음 수집 때 다시
            print(f"[컨콜 후기] Gemini 실패, 다음 수집 때 다시: {e}")
            continue
        for r in res:
            if not 0 <= r.get("i", -1) < len(chunk):
                continue
            it = chunk[r["i"]]
            score = max(0, min(3, int(r.get("score") or 0)))
            if it.get("_fool"):
                score = max(score, 2)
            it.update(
                score=score, kind="전사" if it.get("_fool") else r.get("kind") or "기타",
                company=it.get("company") or (r.get("company") or "").strip() or None,
                title_ko=(r.get("title_ko") or "").strip()[:300] or None,
                points=[p.strip()[:200] for p in r.get("points") or [] if p.strip()][:5],
                tech=[t.strip()[:40] for t in r.get("tech") or [] if t.strip()][:5], model=model,
            )
        for it in chunk:  # 응답에서 빠진 글 = 0점
            if "model" not in it:
                it.update(score=0, kind="기타", title_ko=None, points=[], tech=[], model=model)
        time.sleep(8)  # 무료 한도 안쪽으로


def gather(since: dt.date, today: dt.date, done: set[str], sample: bool = False) -> list[dict]:
    global KR, US
    if sample:  # 시험: 몇 곳만
        KR, US = KR[:2], [u for u in US if u[2] in ("NVDA", "LRCX")]
    items = [it for it in naver_items(since, today) + fool_items(since, today) + feed_items(since) if it["id"] not in done]
    if sample:
        items = items[:6] + [it for it in items if it.get("_fool")][:1] + [it for it in items if it["source"] in dict(FEEDS)][:2]
    uniq = {}
    for it in items:
        uniq.setdefault(it["id"], it)
    items = list(uniq.values())

    def load(it):
        if "_post" in it:
            body, when = naver_post(*it["_post"])
            it["_text"] = body or it["_desc"]
            it["published_at"] = when
        elif it.get("_fool"):
            it["_text"], title = fool_body(it["url"])
            it["title"] = re.sub(r"\s*\|\s*The Motley Fool$", "", title) or it["title"]
        else:
            it["_text"] = it["_body"]
        return it

    with ThreadPoolExecutor(6) as ex:
        items = list(ex.map(load, items))
    # 네이버는 글 날짜를 본문 페이지에서 읽음. 못 읽은 글은 이번 시즌 글로 보지 않음
    items = [it for it in items if it.get("published_at") and it["published_at"].date() >= since and len(it["_text"]) > 200]
    print(f"[컨콜 후기] 새 글 {len(items)}건 판단")
    return items


def probe() -> None:
    today = dt.date.today()
    if os.environ.get("CALL_PROBE") != "sample":  # 전체 검색 통계만
        naver_items(season_start(FIRST_SEASON), today)
        return
    items = gather(season_start(FIRST_SEASON), today, set(), sample=True)
    for it in items:
        print(f"- {it['source']} | {it.get('company')} | {it['published_at']} | {it['title'][:70]} | 본문 {len(it['_text'])}자")
    classify(os.environ["GEMINI_API_KEY"], items)
    for it in items:
        print(json.dumps({k: it.get(k) for k in ("company", "kind", "score", "title_ko", "points", "tech", "model")}, ensure_ascii=False))


def collect() -> None:
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        print("[컨콜 후기] GEMINI_API_KEY 없음 → 건너뜀")
        return
    today = dt.date.today()
    done = {r["id"] for r in db.select("call_notes", "select=id&limit=50000")} if db.URL else set()
    since = season_start(FIRST_SEASON) if not done else max(season_start(season(today)), today - dt.timedelta(days=14))
    print(f"[컨콜 후기] {since} ~ {today} 글 찾기 (저장된 글 {len(done)}건)")
    items = gather(since, today, done)
    classify(key, items)

    rows = []
    for it in items:
        if "model" not in it:
            continue
        rows.append({
            "id": it["id"], "url": it["url"], "title": it["title"], "title_ko": it.get("title_ko"), "blog": it["blog"],
            "source": it["source"], "lang": it["lang"], "company": it.get("company"), "region": it["region"],
            "kind": it["kind"], "season": season(it["published_at"].astimezone(KST).date()),
            "published_at": it["published_at"].isoformat(), "score": it["score"], "points": it["points"], "tech": it["tech"],
            "selected": bool(it.get("company")) and it["kind"] != "기타" and it["score"] >= 2, "model": it["model"],
        })
    db.upsert("call_notes", rows)
    picked = [r for r in rows if r["selected"]]
    print(f"[컨콜 후기] 저장 {len(rows)}건 중 {len(picked)}건 선별 (회사 {len({r['company'] for r in picked})}곳)")
