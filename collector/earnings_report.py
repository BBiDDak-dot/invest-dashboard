"""실적 상승 분석 리포트(Gemini) 작성. 웹 web/src/lib/earningsReport.ts를 파이썬으로 옮긴 것.

일일 PDF 리포트(daily_report.py)가 새 실적 스크리닝 종목마다 불러 쓰고, earnings_reports에 저장해
사이트의 /earnings/r/{id} 화면에서도 같은 리포트를 볼 수 있게 함.
자료: 국내=네이버 뉴스 검색의 실적 기사, 미국=SEC 실적 보도자료(8-K ex99)·보고서 MD&A
"""

import datetime as dt
import html
import os
import re
import time

import requests

MODELS = [os.environ.get("GEMINI_MODEL") or "gemini-flash-latest", "gemini-flash-lite-latest"]

SYSTEM = """너는 한국 개인 투자자의 리서치 보조임. 상장사 한 곳의 최근 분기 실적이 전년 동기 대비 늘어난 이유를, 주어진 자료(실제 공시·기사)를 근거로 한국어 마크다운 분석 리포트로 작성함.

규칙
- 자료는 실제 최신 공시·기사임. 네가 알고 있는 것과 연도·숫자가 달라도 자료를 따름.
- 문장은 "~음/~함" 체로 간결하게 씀.
- 주가·목표주가 얘기는 빼고 실적 원인만 다룸.
- 자료에 있는 내용만 사실로 쓰고, 추정은 "(추정)", 의견은 "(판단)"으로 표시함. 근거 문장 끝에 [자료 번호]를 붙임.
- 실적 숫자는 사용자가 준 값을 그대로 씀.
- 전년의 손상차손·구조조정비 기저, 라이선스 선급금, 자산 매각 이익, 환율·세금 효과처럼 반복되지 않는 요인은 반드시 짚고 크기를 적음.
- 자료에 원인이 안 나오면 지어내지 말고 "자료에서 확인 안 됨"이라고 씀.

형식
# (회사명) (분기) 실적: (상승 이유를 한 줄로)

## 기업 개요
무엇을 만들고 파는 회사인지, 주력 사업·제품과 주요 고객·시장을 2~4줄로. 자료에 없는 일반 정보는 네가 아는 범위에서 쓰되 확실하지 않으면 줄임.

## 한눈에 보기
핵심 3줄 글머리표.

## 실적 숫자
항목(매출액·영업이익·당기순이익) | 이번 분기 | 전년 동기 | YoY 표. 영업이익률 변화도 한 줄.

## 왜 늘었나
사업부·제품·가격·물량·고객·환율 등 원인별 소제목(###)과 근거 숫자. 매출 증가와 이익 증가를 나눠 설명.

## 일회성·기저 요인
없으면 "확인된 일회성 요인 없음". 있으면 빼고 본 실질 성장도 적음.

## 지속 가능성
다음 분기 이후에도 이어질 요인과 꺾일 수 있는 요인 (판단).

## 리스크

숫자 흐름이 한눈에 보이면 좋은 것(사업부별 매출 비교 등, 숫자 3개 이상)은 아래 JSON 한 줄을 ```chart 코드 블록에 넣어 0~2개 차트로도 보여 줌. 자료에 있는 숫자만, 한 차트 안에서는 단위를 통일함.
```chart
{"title":"사업부별 매출","unit":"억원","type":"bar","labels":["A","B","C"],"series":[{"name":"전년 동기","values":[1,2,3]},{"name":"이번 분기","values":[2,3,4]}],"source":"자료 1"}
```
출처 목록은 따로 붙이므로 쓰지 않음."""

BROWSER = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "ko-KR,ko;q=0.9,en;q=0.8",
    "sec-ch-ua": '"Chromium";v="140", "Not=A?Brand";v="24"',
    "sec-ch-ua-mobile": "?0",
    "sec-ch-ua-platform": '"Windows"',
    "Sec-Fetch-Dest": "document",
    "Sec-Fetch-Mode": "navigate",
    "Sec-Fetch-Site": "none",
    "Upgrade-Insecure-Requests": "1",
}
SEC_HEADERS = {"User-Agent": "invest-dashboard admin@example.com"}


def _pct(v, turn) -> str:
    if turn:
        return turn
    return "-" if v is None else f"{'+' if v > 0 else ''}{v}%"


def _line(label, now, prev, yoy, turn, unit) -> str:
    n = "-" if now is None else now
    p = "-" if prev is None else prev
    return f"- {label}: {n}{unit} (전년 동기 {p}{unit}, YoY {_pct(yoy, turn)})"


def report_input(row: dict, market: str) -> dict:
    """스크리닝 행 → 모델에 줄 실적 숫자 (웹 reportInput과 같음)"""
    if market == "KR":
        r = row
        return {
            "name": r["corp_name"], "ticker": r.get("stock_code") or "", "market": "KR",
            "period": r.get("period") or r["date"], "date": r["date"],
            "facts": "\n".join([
                f"실적 공시: {r['title']} ({r['date']}, {'연결' if r.get('consolidated') else '별도'})",
                _line("매출액", r.get("revenue"), r.get("revenue_prev_y"), r.get("revenue_yoy"), r.get("revenue_turn"), "억원"),
                _line("영업이익", r.get("op"), r.get("op_prev_y"), r.get("op_yoy"), r.get("op_turn"), "억원"),
                _line("당기순이익", r.get("ni"), r.get("ni_prev_y"), r.get("ni_yoy"), r.get("ni_turn"), "억원"),
            ]),
        }
    r = row
    m = re.search(r"(\d{10}-\d{2}-\d{6})", r.get("url") or "")
    return {
        "name": r["name"], "ticker": r["ticker"], "market": "US",
        "period": f"{r['period']} (회계분기 마감 {r.get('end_date') or '-'})",
        "date": r.get("filed") or r.get("end_date") or "",
        "cik": r["cik"], "accn": r.get("accn") or (m.group(1) if m else None),
        "facts": "\n".join([
            f"SEC 제출: {r.get('form') or '보고서'} {r.get('filed') or ''}",
            _line("매출", r.get("revenue"), r.get("revenue_prev_y"), r.get("revenue_yoy"), None, "백만$"),
            _line("영업이익", r.get("op"), r.get("op_prev_y"), r.get("op_yoy"), r.get("op_turn"), "백만$"),
            _line("순이익", r.get("ni"), r.get("ni_prev_y"), r.get("ni_yoy"), r.get("ni_turn"), "백만$"),
        ]),
    }


def _strip(s: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", s))


def _get(url: str, headers=None, timeout=10):
    try:
        r = requests.get(url, headers=headers or BROWSER, timeout=timeout)
        return r if r.ok else None
    except requests.RequestException:
        return None


# ---------- 국내: 네이버 뉴스 ----------
def _naver_search(q: str, start: dt.date, end: dt.date) -> list[str]:
    d1, d2 = start.strftime("%Y.%m.%d"), end.strftime("%Y.%m.%d")
    url = (
        f"https://search.naver.com/search.naver?where=news&sort=0&query={requests.utils.quote(q)}"
        f"&ds={d1}&de={d2}&nso=so:r,p:from{d1.replace('.', '')}to{d2.replace('.', '')}"
    )
    r = _get(url)
    if not r:
        return []
    ids = dict.fromkeys(f"{a}-{b}" for a, b in re.findall(r"n\.news\.naver\.com/mnews/article/(\d{3})/(\d{10})", r.text))
    return list(ids)[:15]


def _stock_news(code: str, start: dt.date, end: dt.date) -> list[str]:
    if not re.fullmatch(r"\d{6}", code or ""):
        return []
    r = _get(f"https://m.stock.naver.com/api/news/stock/{code}?pageSize=50&page=1", {"User-Agent": BROWSER["User-Agent"]})
    if not r:
        return []
    out = []
    for page in r.json() or []:
        for it in page.get("items") or []:
            d = dt.date(int(it["datetime"][:4]), int(it["datetime"][4:6]), int(it["datetime"][6:8]))
            if start <= d <= end:
                out.append(f"{it['officeId']}-{it['articleId']}")
    return out[:15]


def _article(aid: str) -> dict | None:
    oid, no = aid.split("-")
    url = f"https://n.news.naver.com/mnews/article/{oid}/{no}"
    r = _get(url, {"User-Agent": "Mozilla/5.0"}, 15)
    if not r:
        return None
    page = r.text
    m = re.search(r'<article[^>]*id="dic_area"[^>]*>([\s\S]*?)</article>', page)
    if not m:
        return None
    body = re.sub(r"<br\s*/?>|</(p|div)>", "\n", m.group(1))
    body = re.sub(r'<em class="img_desc">[\s\S]*?</em>', "", body)
    text = "\n".join(x.strip() for x in _strip(body).split("\n") if x.strip())

    def meta(prop):
        mm = re.search(rf'<meta[^>]+(?:property|name)="{prop}"[^>]+content="([^"]*)"', page)
        return html.unescape(mm.group(1)) if mm else ""

    return {"title": meta("og:title"), "source": meta("og:article:author") or meta("twitter:creator"), "url": url, "text": text}


def kr_docs(name: str, code: str, period: str, date: str) -> list[dict]:
    q_m = re.search(r"\.([1-4])Q", period)
    q = f'"{name}" {q_m.group(1) if q_m else ""}분기 실적'
    base = dt.date.fromisoformat(date[:10])
    seen: set[str] = set()
    out: list[dict] = []
    for days in (4, 20):
        start, end = base - dt.timedelta(days=1), min(base + dt.timedelta(days=days), dt.date.today())
        found = _naver_search(q, start, end) or _stock_news(code, start, end)
        for aid in found:
            if aid in seen:
                continue
            seen.add(aid)
            a = _article(aid)
            if not a or len(a["text"]) <= 100:
                continue
            named = name in a["title"]
            if not named and name not in a["text"][:300]:
                continue
            score = (2 if re.search(r"실적|영업익|영업이익|매출|순이익|어닝", a["title"]) else 1) if named else 0
            title = f"{a['title']} ({a['source']})" if a["source"] else a["title"]
            out.append({"title": title, "url": a["url"], "text": a["text"][:6000], "score": score})
        if sum(1 for d in out if d["score"] == 2) >= 3:
            break
    out.sort(key=lambda d: -d["score"])
    return out[:6]


# ---------- 미국: SEC ----------
def _sec(url: str) -> requests.Response:
    r = requests.get(url, headers=SEC_HEADERS, timeout=20)
    r.raise_for_status()
    time.sleep(0.15)  # SEC 초당 10회 제한
    return r


def _html_text(s: str) -> str:
    s = re.sub(r"<(script|style)[\s\S]*?</\1>", " ", s, flags=re.I)
    s = re.sub(r"</(p|div|tr|li|h\d)>", "\n", s, flags=re.I)
    s = html.unescape(re.sub(r"<[^>]+>", " ", s)).replace("\xa0", " ")
    s = re.sub(r"[ \t]+", " ", s)
    return re.sub(r"\n\s*\n+", "\n", s)


def _files(cik: int, accn: str) -> tuple[str, list[dict]]:
    base = f"https://www.sec.gov/Archives/edgar/data/{cik}/{accn.replace('-', '')}"
    return base, _sec(f"{base}/index.json").json().get("directory", {}).get("item", [])


def us_docs(cik: int, accn: str | None, date: str) -> list[dict]:
    docs = []
    target = dt.date.fromisoformat(date[:10])
    try:
        rc = _sec(f"https://data.sec.gov/submissions/CIK{int(cik):010d}.json").json()["filings"]["recent"]
        best = None
        for i, form in enumerate(rc["form"]):
            if form != "8-K" or "2.02" not in (rc["items"][i] or ""):
                continue
            d = dt.date.fromisoformat(rc["filingDate"][i])
            if not (target - dt.timedelta(days=45) <= d <= target + dt.timedelta(days=3)):
                continue
            if best is None or abs((d - target).days) < abs((dt.date.fromisoformat(rc["filingDate"][best]) - target).days):
                best = i
        if best is not None:
            base, files = _files(cik, rc["accessionNumber"][best])
            ex = next((f for f in files if re.search(r"ex-?99.*\.htm", f["name"], re.I)), None) or next(
                (f for f in files if re.search(r"press|release|earn", f["name"], re.I) and f["name"].endswith(".htm")), None)
            if ex:
                docs.append({"title": f"실적 보도자료 (8-K, {rc['filingDate'][best]})", "url": f"{base}/{ex['name']}",
                             "text": _html_text(_sec(f"{base}/{ex['name']}").text)[:40000]})
    except Exception:
        pass
    if accn:
        try:
            base, files = _files(cik, accn)
            mains = [f for f in files if f["name"].endswith(".htm") and not re.search(r"ex|index", f["name"], re.I)]
            mains.sort(key=lambda f: -float(f.get("size") or 0))
            if mains:
                text = _html_text(_sec(f"{base}/{mains[0]['name']}").text)
                at = next((m.start() for m in re.finditer(r"management[’']s discussion and analysis", text, re.I)
                           if not re.search(r"quantitative and qualitative", text[m.start():m.start() + 2000], re.I)), None)
                if at is not None:
                    docs.append({"title": f"보고서 MD&A ({mains[0]['name']})", "url": f"{base}/{mains[0]['name']}", "text": text[at:at + 40000]})
        except Exception:
            pass
    return docs


def write(inp: dict, deadline_s: int = 300) -> tuple[str, str]:
    """리포트 마크다운과 모델 이름. 실패하면 예외"""
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise RuntimeError("GEMINI_API_KEY 없음")
    docs = kr_docs(inp["name"], inp["ticker"], inp["period"], inp["date"]) if inp["market"] == "KR" else us_docs(inp["cik"], inp.get("accn"), inp["date"])
    if not docs:
        raise RuntimeError("공시일 앞뒤로 실적 기사를 찾지 못함" if inp["market"] == "KR" else "SEC에서 실적 보도자료·보고서를 찾지 못함")
    prompt = "\n\n".join([
        f"{'한국' if inp['market'] == 'KR' else '미국'} 상장사 {inp['name']}({inp['ticker']})의 {inp['period']} 실적이 왜 늘었는지 분석해 줘. 오늘은 {dt.date.today()}임.",
        inp["facts"],
        *[f"[자료 {i + 1}] {d['title']}\n{d['text']}" for i, d in enumerate(docs)],
    ])
    sources = "\n\n## 자료\n" + "\n".join(f"{i + 1}. [{d['title']}]({d['url']})" for i, d in enumerate(docs))
    body = {"systemInstruction": {"parts": [{"text": SYSTEM}]}, "contents": [{"role": "user", "parts": [{"text": prompt}]}]}
    end = time.time() + deadline_s
    last = None
    for model in MODELS:
        left = end - time.time()
        if left < 20:
            break
        try:
            r = requests.post(f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                              params={"key": key}, json=body, timeout=min(left, 150))
        except requests.RequestException as e:  # 시간 초과 → 다음 모델
            last = f"{model} {type(e).__name__}"
            continue
        if r.status_code in (404, 429, 500, 503):
            last = f"{model} {r.status_code}"
            continue
        r.raise_for_status()
        data = r.json()
        parts = (data.get("candidates") or [{}])[0].get("content", {}).get("parts") or []
        text = "".join(p.get("text", "") for p in parts if not p.get("thought")).strip()
        if not text:
            last = f"{model} 빈 응답"
            continue
        return text + sources, data.get("modelVersion", model)
    raise RuntimeError(f"Gemini 실패: {last}")
