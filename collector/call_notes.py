"""컨콜 후기: 반도체·소부장 기업이 실적 컨퍼런스콜·주주총회·IR에서 '회사 측이 한 말'을 모음.

1) 출처
   - Motley Fool 컨콜 전사(무료): 해외 기업 실적 발표 원문 (경영진 발언·Q&A 그대로)
   - 네이버 뉴스: 회사마다 "컨퍼런스콜·주주총회" 기사 (경영진 발언 인용)
   - 네이버 블로그: "컨퍼런스콜 Q&A·주주총회 참석 후기" (직접 듣고 받아 적은 글)
2) Gemini가 회사 발언이 얼마나 구체적으로 담겼는지 점수(0~3)를 매기고, 회사가 한 말만 3~6줄로 뽑음.
   봇이 만든 듯한 글·짜깁기·필자 해석 위주 글은 0~1점이라 빠짐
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
from earnings_report import BROWSER, _article as _news_article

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

BLOG_QUERIES = ["{} 컨퍼런스콜 Q&A", "{} 주주총회 참석 후기"]
NEWS_QUERIES = ["{} 컨퍼런스콜", "{} 주주총회"]  # 컨콜·주총 발언을 옮긴 기사
VERSION = "v2"  # 판단 기준을 바꾸면 올림 → 예전 기준으로 판단한 글은 지우고 다시 판단
# 검색 결과 제목·요약에 이 말이 있어야 후보로 봄
CALL_WORD = re.compile(r"컨퍼런스\s?콜|콘퍼런스\s?콜|컨콜|어닝\s?콜|실적\s?발표|실적\s?설명|기업\s?설명회|\bIR\b|주총|주주\s?총회|Q&A|가이던스|earnings call", re.I)
GAP = 3  # 네이버 검색 사이 쉬는 초
NEWS_PER_COMPANY = 6  # 회사마다 볼 기사 수 (같은 발언을 여러 언론이 옮기므로 적게)
PER_COMPANY = 8  # 회사마다 검색 결과에서 볼 글 수 (네이버 검색 순서대로)
FIRST_SEASON = "2026.3Q"  # 처음 실행 때 이 시즌부터 채움

SYSTEM = """너는 반도체·소부장(소재·부품·장비) 산업 애널리스트다. 투자자가 '회사 측 입장'을 면밀하게 듣고 싶어 한다.
각 글이 특정 기업의 실적 컨퍼런스콜·주주총회·IR(기업설명회)에서 회사(경영진·IR 담당)가 실제로 한 말을 담고 있는지 판단하고, 회사가 한 말만 뽑는다.
필자의 해석·전망·투자 의견은 가치가 없다. 회사 발언이 얼마나 많고 구체적인가로만 판단한다.

점수(score):
3 = 경영진 발언·Q&A 답변을 직접 인용하거나 받아 적은 내용이 여러 개이고 구체적임 (컨콜 전사, 실제 참석 후기, 발언 중심 기사)
2 = 회사 측 발언(가이던스·질의응답 답변)이 일부 인용됨
1 = 회사 발언 없이 필자 해석·전망·실적 숫자 위주
0 = 봇이 만든 듯한 글(같은 표현 반복, 낚시·질문형 제목, 여러 기사 짜깁기, 비유로 늘린 글, 광고·관련 글 링크 나열),
    발표 전 일정 안내·미리보기, 무관한 글, 다른 회사 이야기

company: 글의 주인공 기업. 주어진 대상 목록 이름 그대로 (없으면 빈 문자열)
kind: 컨콜 / 주총 / IR / 참석후기(필자가 주총·IR·컨콜에 직접 참석하고 쓴 글) / 기타
title_ko: 제목의 한국어 (한국어 글은 원제목 그대로)
points: 회사가 한 말 3~6개, 한국어, 각 110자 안. "CFO: …", "Q 고객사 다변화? → A …"처럼 말한 사람이나 질문을 붙여 회사 측 발언 그대로의 뜻을 숫자와 함께 씀.
        필자의 해석·주가 이야기는 넣지 않음. 점수 0~1이면 빈 배열
tech: 회사가 언급한 기술·제품 키워드 0~5개 (예: HBM4, 1c DRAM, 하이브리드 본딩, CoWoS, 2nm GAA, High-NA EUV, TC 본더, 유리기판, CPO). 짧은 명사로"""

SCHEMA = {
    "type": "ARRAY",
    "items": {
        "type": "OBJECT",
        "properties": {
            "i": {"type": "INTEGER"},
            "score": {"type": "INTEGER"},
            "company": {"type": "STRING"},
            "kind": {"type": "STRING", "enum": ["컨콜", "주총", "IR", "참석후기", "기타"]},
            "title_ko": {"type": "STRING"},
            "points": {"type": "ARRAY", "items": {"type": "STRING"}},
            "tech": {"type": "ARRAY", "items": {"type": "STRING"}},
        },
        "required": ["i", "score", "company", "kind", "title_ko", "points", "tech"],
    },
}
MODELS = [os.environ.get("GEMINI_MODEL") or "gemini-4-hydrogen", "gemini-flash-lite-latest", "gemini-flash-latest"]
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


def _search_page(url: str) -> str:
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
    time.sleep(GAP)
    return page


def naver_news(query: str, start: dt.date, end: dt.date) -> list[str]:
    """네이버 뉴스 검색 → 네이버에 올라온 기사 id(언론사-기사번호)"""
    d1, d2 = start.strftime("%Y.%m.%d"), end.strftime("%Y.%m.%d")
    page = _search_page(
        f"https://search.naver.com/search.naver?where=news&sort=0&query={requests.utils.quote(query)}"
        f"&ds={d1}&de={d2}&nso=so:r,p:from{d1.replace('.', '')}to{d2.replace('.', '')}"
    )
    return list(dict.fromkeys(f"{a}-{b}" for a, b in re.findall(r"n\.news\.naver\.com/mnews/article/(\d{3})/(\d{10})", page)))


def naver_search(query: str, start: dt.date, end: dt.date) -> list[dict]:
    d1, d2 = start.strftime("%Y%m%d"), end.strftime("%Y%m%d")
    page = _search_page("https://search.naver.com/search.naver?ssc=tab.blog.all&sm=tab_opt"
                        f"&query={requests.utils.quote(query)}&nso=so%3Ar%2Cp%3Afrom{d1}to{d2}")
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
    """회사마다 블로그(컨콜 Q&A·주총 참석 후기)와 뉴스(컨콜·주총 발언 기사)를 하나씩 천천히 검색 (동시에 하면 바로 막힘)"""
    targets = [(n, a, "국내") for n, a in KR] + [(n, a, "해외") for n, a, _ in US]
    items, n_search = [], 0
    for name, alias, region in targets:
        names = [name] + alias
        blogs: dict[str, dict] = {}
        for q in BLOG_QUERIES:
            n_search += 1
            for it in naver_search(q.format(name), since, today):
                text = f"{it['title']} {it['desc']}"
                if any(x.lower() in text.lower() for x in names) and CALL_WORD.search(text):
                    blogs.setdefault(it["url"], it)
        for h in list(blogs.values())[:PER_COMPANY]:
            items.append({
                "id": _id(h["url"]), "url": h["url"], "title": h["title"], "blog": h["blog"], "source": "네이버 블로그",
                "lang": "ko", "company": name, "region": region, "_post": (h["blog_id"], h["log_no"]), "_desc": h["desc"],
            })
        news: list[str] = []
        for q in NEWS_QUERIES:
            n_search += 1
            news += [x for x in naver_news(q.format(name), since, today) if x not in news]
        for aid in news[:NEWS_PER_COMPANY]:
            oid, no = aid.split("-")
            url = f"https://n.news.naver.com/mnews/article/{oid}/{no}"
            items.append({"id": _id(url), "url": url, "title": "", "blog": "", "source": "뉴스", "lang": "ko",
                          "company": name, "region": region, "_aid": aid, "_names": names})
    by = {s_: sum(1 for it in items if it["source"] == s_) for s_ in ("네이버 블로그", "뉴스")}
    print(f"[컨콜 후기] 네이버 후보 {by} ({n_search}번 검색, 응답 {STATS})")
    return items


def _article(aid: str) -> dict | None:
    """네이버 뉴스 기사 본문·제목·언론사 + 입력 시각"""
    a = _news_article(aid)
    if not a:
        return None
    oid, no = aid.split("-")
    page = _get(f"https://n.news.naver.com/mnews/article/{oid}/{no}", {"User-Agent": "Mozilla/5.0"}, 15)
    m = re.search(r'data-date-time="(\d{4}-\d{2}-\d{2} \d{2}:\d{2}):\d{2}"', page)
    a["when"] = dt.datetime.fromisoformat(m.group(1)).replace(tzinfo=KST) if m else None
    return a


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
        KR, US = [k for k in KR if k[0] in ("SK하이닉스", "한미반도체")], [u for u in US if u[2] in ("NVDA",)]
    items = [it for it in naver_items(since, today) + fool_items(since, today) if it["id"] not in done]
    if sample:
        items = [it for it in items if it["source"] == "네이버 블로그"][:5] + [it for it in items if it["source"] == "뉴스"][:5] + [it for it in items if it.get("_fool")][:1]
    uniq = {}
    for it in items:
        uniq.setdefault(it["id"], it)
    items = list(uniq.values())

    def load(it):
        if "_post" in it:
            body, when = naver_post(*it["_post"])
            it["_text"] = body or it["_desc"]
            it["published_at"] = when
        elif "_aid" in it:
            a = _article(it["_aid"])
            it["_text"], it["title"], it["blog"] = (a["text"], a["title"], re.sub(r"\s*\|\s*네이버$", "", a["source"] or "") or "뉴스") if a else ("", "", "")
            it["published_at"] = a.get("when") if a else None
            # 회사 이름과 컨콜·주총 말이 본문 앞쪽에 있는 기사만
            if it["_text"] and not (any(x in it["_text"][:1500] + it["title"] for x in it["_names"]) and CALL_WORD.search(it["title"] + it["_text"][:1500])):
                it["_text"] = ""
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
    # 같은 발언을 여러 언론이 옮긴 기사는 제목이 비슷함 → 회사마다 제목 앞부분이 같은 기사는 하나만
    seen_t, kept = set(), []
    for it in items:
        k = (it["company"], re.sub(r"\W", "", it["title"])[:14]) if it["source"] == "뉴스" else it["id"]
        if k not in seen_t:
            seen_t.add(k)
            kept.append(it)
    items = kept
    print(f"[컨콜 후기] 새 글 {len(items)}건 판단")
    return items


def probe() -> None:
    today = dt.date.today()
    items = gather(season_start(FIRST_SEASON), today, set(), sample=True)
    for it in items:
        print(f"- {it['source']} | {it.get('company')} | {it['published_at']} | {it['title'][:70]} | 본문 {len(it['_text'])}자")
    classify(os.environ["GEMINI_API_KEY"], items)
    for it in items:
        print(json.dumps({k: it.get(k) for k in ("source", "blog", "company", "kind", "score", "title_ko", "points", "tech", "model")}, ensure_ascii=False))


def collect(force: bool = False) -> None:
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        print("[컨콜 후기] GEMINI_API_KEY 없음 → 건너뜀")
        return
    if not force and (dt.datetime.now(KST).hour >= 12):  # 네이버 검색이 느려서(10분 넘게) 하루 한 번, 아침 수집 때만
        print("[컨콜 후기] 아침 수집 때만 실행 → 건너뜀")
        return
    today = dt.date.today()
    if db.URL:  # 예전 기준으로 판단한 글은 지우고 처음부터 다시
        db.delete("call_notes", f"model=not.like.*%7C{VERSION}")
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
            "selected": bool(it.get("company")) and it["kind"] != "기타" and it["score"] >= 2, "model": f"{it['model']}|{VERSION}",
        })
    db.upsert("call_notes", rows)
    picked = [r for r in rows if r["selected"]]
    print(f"[컨콜 후기] 저장 {len(rows)}건 중 {len(picked)}건 선별 (회사 {len({r['company'] for r in picked})}곳)")
