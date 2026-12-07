"""반도체 메모리 현물가(DRAMeXchange 첫 화면) → macro 테이블 AI:SEMI:{key}.

- 출처: www.dramexchange.com 첫 화면 표(로그인 없이 보이는 최신 세션 평균가, 달러).
  과거 차트(chart.dramexchange.com)는 유료 회원 전용이라 이력은 매 수집 때 쌓음.
- 날짜는 표마다 붙은 "Last Update" 날짜(대만 시간). DRAM 칩은 매일, 모듈·웨이퍼·GDDR은 주 1회 갱신.
  간혹 날짜 표시는 그대로인데 값만 바뀌는 경우가 있어, 저장된 값과 다르고 날짜가 6일 넘게 지났으면 오늘 날짜로 저장.
- 백필: 인터넷 아카이브(web.archive.org) 첫 화면 저장본을 날짜별로 하나씩 읽어 같은 방식으로 파싱(처음 한 번, only="반도체 현물가 백필").
"""

import datetime as dt
import html as htmllib
import re
import time

import requests

import db

URL = "https://www.dramexchange.com/"
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
           "Accept-Language": "en-US,en;q=0.9"}
SRC = "DRAMeXchange"

# (key, 화면 이름, 표 품목명(공백·대소문자 무시하고 앞부분 일치), 단위)
ITEMS = [
    ("DDR5_16G", "DDR5 16Gb 칩", "DDR5 16Gb (2Gx8) 4800/5600", "$/개"),
    ("DDR4_16G", "DDR4 16Gb 칩", "DDR4 16Gb (2Gx8) 3200", "$/개"),
    ("DDR4_8G", "DDR4 8Gb 칩", "DDR4 8Gb (1Gx8) 3200", "$/개"),
    ("RDIMM5_32", "DDR5 RDIMM 32GB 모듈", "DDR5 RDIMM 32GB", "$/모듈"),
    ("UDIMM5_16", "DDR5 UDIMM 16GB 모듈", "DDR5 UDIMM 16GB", "$/모듈"),
    ("UDIMM4_16", "DDR4 UDIMM 16GB 모듈", "DDR4 UDIMM 16GB 3200", "$/모듈"),
    ("GDDR6_8G", "GDDR6 8Gb 칩", "GDDR6 8Gb", "$/개"),
    ("TLC512", "NAND 512Gb TLC 웨이퍼", "512Gb TLC", "$/개(다이 환산)"),
    ("TLC256", "NAND 256Gb TLC 웨이퍼", "256Gb TLC", "$/개(다이 환산)"),
]
SERIES_IDS = [f"AI:SEMI:{k}" for k, *_ in ITEMS]
DEBUG_NAMES: set | None = None  # 백필 때 표의 DDR5 품목명을 모아 출력(이름 바뀐 품목 찾기용)
MONTHS = {m: i for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], 1)}


def _norm(s: str) -> str:
    # 예전 표는 "16G"처럼 b 없이 쓴 때가 있어 "16gb"→"16g"로 맞춤
    return re.sub(r"(\d)gb", r"\1g", re.sub(r"\s+", "", s).lower())


def _text(cell: str) -> str:
    return re.sub(r"\s+", " ", htmllib.unescape(re.sub(r"<[^>]+>", " ", cell))).strip()


def parse(page: str) -> dict[str, tuple[str, float]]:
    """{key: (날짜, 세션 평균가)}. 표마다 'Last Update' 날짜부터 다음 표까지가 한 구역."""
    marks = [m for m in re.finditer(r"Last\s*Update\s*:?\s*([A-Z][a-z]{2})[a-z]*\.?\s*(\d{1,2}),?\s*(\d{4})", page)]
    out: dict[str, tuple[str, float]] = {}
    for i, m in enumerate(marks):
        mon = MONTHS.get(m.group(1))
        if not mon:
            continue
        date = dt.date(int(m.group(3)), mon, int(m.group(2))).isoformat()
        chunk = page[m.end(): marks[i + 1].start() if i + 1 < len(marks) else len(page)]
        for row in re.findall(r"<tr[^>]*>(.*?)</tr>", chunk, re.S | re.I):
            cells = [_text(c) for c in re.findall(r"<td[^>]*>(.*?)</td>", row, re.S | re.I)]
            if len(cells) < 6:
                continue
            name = _norm(cells[0])
            nums = []
            for c in cells[1:]:
                try:
                    nums.append(float(c.replace(",", "")))
                except ValueError:
                    break
            if len(nums) < 5:  # 고가·저가·세션 고가·세션 저가·세션 평균
                continue
            if name.startswith("ddr5") and DEBUG_NAMES is not None:
                DEBUG_NAMES.add(cells[0])
            for key, _, label, _ in ITEMS:
                if key not in out and name.startswith(_norm(label)):
                    out[key] = (date, nums[4])
    return out


def _fetch(url: str) -> str:
    r = requests.get(url, headers=HEADERS, timeout=60)
    r.raise_for_status()
    return r.text


def _ensure_series() -> None:
    db.upsert("macro_series", [{"series_id": f"AI:SEMI:{k}", "source": SRC, "name": name, "unit": unit, "country": "US"} for k, name, _, unit in ITEMS])


def collect() -> None:
    got = parse(_fetch(URL))
    if not got:
        raise RuntimeError("DRAMeXchange 첫 화면에서 현물가 표를 못 찾음(페이지 구조 변경?)")
    _ensure_series()
    today = (dt.datetime.utcnow() + dt.timedelta(hours=8)).date()
    rows = []
    for key, (date, value) in got.items():
        sid = f"AI:SEMI:{key}"
        if (today - dt.date.fromisoformat(date)).days > 6:
            prev = db.select("macro_observations", f"select=value&series_id=eq.{sid}&date=eq.{date}")
            if prev and abs(prev[0]["value"] - value) > 1e-6:
                date = today.isoformat()  # 날짜 표시가 멈췄는데 값이 바뀜
        rows.append({"series_id": sid, "date": date, "value": value})
    db.upsert("macro_observations", rows)
    print("[반도체 현물가] " + ", ".join(f"{r['series_id'][8:]} {r['date']} {r['value']}" for r in rows), flush=True)
    missing = [k for k, *_ in ITEMS if k not in got]
    if missing:
        print(f"[반도체 현물가] 표에 없는 품목: {', '.join(missing)}")


WAYBACK_CDX = "https://web.archive.org/cdx/search/cdx"
WAYBACK_FROM = "2021"  # DDR5 현물가가 나온 뒤부터
BUDGET_SEC = 70 * 60  # 한 번에 70분까지(워크플로 90분 제한), 남으면 다시 실행하면 이어감


def backfill() -> None:
    """인터넷 아카이브의 첫 화면 저장본(하루 하나)을 모두 읽어 날짜별 값을 채움. 이미 있는 날짜는 덮어씀."""
    r = requests.get(WAYBACK_CDX, params={"url": "dramexchange.com/", "from": WAYBACK_FROM, "output": "json",
                                          "fl": "timestamp", "filter": "statuscode:200", "collapse": "timestamp:8"},
                     headers=HEADERS, timeout=120)
    r.raise_for_status()
    stamps = [x[0] for x in r.json()[1:]]
    print(f"[반도체 현물가 백필] 저장본 {len(stamps)}개 ({stamps[0][:8] if stamps else '-'}~{stamps[-1][:8] if stamps else '-'})", flush=True)
    _ensure_series()
    global DEBUG_NAMES
    DEBUG_NAMES = set()
    # DDR5 칩 값이 있는 주를 다 된 주로 봄(예전 저장본은 DDR5 칩 이름이 달라 빠졌던 주를 다시 읽게)
    done = {r["date"] for r in db.select("macro_observations", "select=date&series_id=eq.AI:SEMI:DDR5_16G&limit=10000")}
    # 아카이브가 느리고 자주 막혀서 주 1개만(모듈·웨이퍼는 원래 주간). 최근부터, 이미 값이 있는 주는 건너뜀(이어서 실행 가능)
    week = lambda d: dt.date(int(d[:4]), int(d[4:6]), int(d[6:8])).isocalendar()[:2]
    done_weeks = {week(d.replace("-", "")) for d in done}
    todo, seen = [], set()
    for ts in reversed(stamps):
        w = week(ts)
        if w not in done_weeks and w not in seen:
            seen.add(w)
            todo.append(ts)
    print(f"[반도체 현물가 백필] 남은 저장본 {len(todo)}개", flush=True)
    acc: dict[str, dict[str, float]] = {k: {} for k, *_ in ITEMS}
    fails = 0
    started = time.time()

    def flush() -> None:
        rows = [{"series_id": f"AI:SEMI:{k}", "date": d, "value": v} for k, pts in acc.items() for d, v in pts.items()]
        db.upsert("macro_observations", rows)

    for i, ts in enumerate(todo):
        if time.time() - started > BUDGET_SEC:
            print(f"[반도체 현물가 백필] 시간 예산 끝, {ts[:8]}부터는 다음 실행에서 이어감")
            break
        page = None
        err = None
        for attempt in range(3):
            try:
                page = _fetch(f"https://web.archive.org/web/{ts}id_/https://www.dramexchange.com/")
                break
            except Exception as e:
                # 아카이브는 분당 15회 정도 넘으면 몇 분간 접속을 막음(429 → connection refused)
                time.sleep(300 if ("429" in str(e) or "refused" in str(e)) else 10)
                err = e
        if page is None:
            fails += 1
            print(f"  {ts} 실패: {err}")
            continue
        for key, (date, value) in parse(page).items():
            acc[key].setdefault(date, value)  # 같은 날짜면 처음 본 값
        if i % 20 == 19:
            flush()
            print(f"  {i + 1}/{len(todo)} {ts[:8]}", flush=True)
        time.sleep(8)  # 분당 6회 남짓
    flush()
    for k, pts in acc.items():
        print(f"[반도체 현물가 백필] {k}: 이번에 {len(pts)}개" + (f" {min(pts)}~{max(pts)}" if pts else ""))
    print(f"[반도체 현물가 백필] 실패한 저장본 {fails}개")
    print(f"[반도체 현물가 백필] 표에 나온 DDR5 품목명: {sorted(DEBUG_NAMES)}")
