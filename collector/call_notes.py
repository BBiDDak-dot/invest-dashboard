"""반도체·소부장 실적 컨퍼런스콜·주총 후기 수집 (작성 중: 출처 점검)"""

import re

import requests

from earnings_report import BROWSER


def _show(name, url, headers=None, pat=None):
    try:
        r = requests.get(url, headers=headers or BROWSER, timeout=20)
        t = r.text
        print(f"\n=== {name} {r.status_code} len={len(t)} ct={r.headers.get('content-type')}")
        if pat:
            hits = re.findall(pat, t)
            print(f"  패턴 {len(hits)}건: {hits[:5]}")
        return t
    except Exception as e:
        print(f"\n=== {name} 실패: {e}")
        return ""


def probe() -> None:
    q = requests.utils.quote("SK하이닉스 컨퍼런스콜")
    t = _show("네이버 블로그 검색", f"https://search.naver.com/search.naver?ssc=tab.blog.all&query={q}&sm=tab_opt&nso=so%3Add%2Cp%3Afrom20261001to20261213",
              pat=r"https://blog\.naver\.com/[A-Za-z0-9_-]+/\d+")
    i = t.find("blog.naver.com/")
    for k in range(3):
        if i < 0:
            break
        print("  조각:", re.sub(r"\s+", " ", t[max(0, i - 1500): i + 2500])[:4000])
        i = t.find("blog.naver.com/", i + 4000)
    m = re.search(r"https://blog\.naver\.com/([A-Za-z0-9_-]+)/(\d+)", t)
    if m:
        b = _show("네이버 블로그 본문", f"https://blog.naver.com/PostView.naver?blogId={m.group(1)}&logNo={m.group(2)}", pat=r"se-main-container|postViewArea")
        j = b.find("se-main-container")
        print("  본문 조각:", re.sub(r"\s+", " ", re.sub(r"<[^>]+>", " ", b[j: j + 6000]))[:800])
        _show("네이버 블로그 RSS", f"https://rss.blog.naver.com/{m.group(1)}.xml", pat=r"<title>[^<]{0,80}")
    _show("네이버 뷰 탭(구)", f"https://search.naver.com/search.naver?where=view&query={q}", pat=r"https://blog\.naver\.com/[A-Za-z0-9_-]+/\d+")
    _show("다음 블로그 검색", f"https://search.daum.net/search?w=blog&q={q}&sort=recency", pat=r"https?://[a-z0-9-]+\.tistory\.com/\d+|brunch\.co\.kr/@[^\"']+")
    _show("티스토리 검색", f"https://www.tistory.com/m/search?keyword={q}", pat=r"https?://[a-z0-9-]+\.tistory\.com/\d+")
    _show("브런치 검색", f"https://brunch.co.kr/search?q={q}", pat=r"brunch\.co\.kr/@[^\"']+")
    for name, url in [
        ("SemiAnalysis", "https://newsletter.semianalysis.com/feed"),
        ("Fabricated Knowledge", "https://www.fabricatedknowledge.com/feed"),
        ("The Chip Letter", "https://thechipletter.substack.com/feed"),
        ("Chipstrat", "https://www.chipstrat.com/feed"),
        ("Irrational Analysis", "https://irrationalanalysis.substack.com/feed"),
        ("More Than Moore", "https://morethanmoore.substack.com/feed"),
        ("Asianometry", "https://www.asianometry.com/feed"),
        ("SA NVDA RSS", "https://seekingalpha.com/api/sa/combined/NVDA.xml"),
        ("SA transcripts RSS", "https://seekingalpha.com/sector/transcripts.xml"),
    ]:
        _show(name, url, {"User-Agent": "Mozilla/5.0"}, pat=r"<title>(?:<!\[CDATA\[)?([^<\]]{0,90})")
    t = _show("Motley Fool 전사 목록", "https://www.fool.com/earnings-call-transcripts/", pat=r"/earnings/call-transcripts/\d{4}/\d{2}/\d{2}/[a-z0-9-]+/")
    m = re.search(r"/earnings/call-transcripts/\d{4}/\d{2}/\d{2}/[a-z0-9-]+/", t)
    if m:
        b = _show("Motley Fool 전사 본문", "https://www.fool.com" + m.group(0), pat=r"article-body|tailwind-article-body")
        print("  길이", len(re.sub(r"<[^>]+>", " ", b)))
    _show("Motley Fool 티커 전사", "https://www.fool.com/quote/nasdaq/nvda/#quote-earnings-transcripts", pat=r"/earnings/call-transcripts/\d{4}/\d{2}/\d{2}/[a-z0-9-]+/")
    _show("Fool sitemap", "https://www.fool.com/sitemap/2026/11", pat=r"/earnings/call-transcripts/2026/\d{2}/\d{2}/[a-z0-9-]+/")
