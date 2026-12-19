"""반도체 메모리 고정거래가격(계약가, DRAMeXchange 첫 화면) → macro 테이블 AI:CONTRACT:{key}.

- 출처: www.dramexchange.com 첫 화면이 불러오는 JSON(/Home/HomePrice?Source=...). 로그인 없이 보이지만
  무료 공개분은 한 달 늦음(최신 달은 유료 회원 전용). PC DRAM은 보통 월말에 한 번(가끔 반월), NAND·SSD도 월 1회.
- 날짜는 JSON의 show_day(대만 시간 발표일). 값은 세션 평균가(show_avg, 달러).
- 과거 이력: 인터넷 아카이브에 저장된 같은 JSON 주소(only="반도체 계약가 백필"),
  그 전은 국내 기사(연합뉴스 등 "DDR4 8Gb 고정거래가격")로 모은 값(CONTRACT_SEED, 값마다 출처).
"""

import datetime as dt
import re
import time

import requests

import db

BASE = "https://www.dramexchange.com/Home/HomePrice?Source={}"
HEADERS = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36",
           "Accept-Language": "en-US,en;q=0.9", "Referer": "https://www.dramexchange.com/", "X-Requested-With": "XMLHttpRequest"}
SRC = "DRAMeXchange"
SOURCES = ["NationalDramContract", "NationalFlashContract", "PCC"]

# (key, 화면 이름, JSON 품목명 앞부분(공백·대소문자 무시), 단위)
ITEMS = [
    ("DDR4_8G", "PC DRAM DDR4 8Gb 칩 고정거래가", "DDR4 8Gb 1Gx8", "$/개"),
    ("DDR4_16G", "PC DRAM DDR4 16Gb 칩 고정거래가", "DDR4 16Gb 2Gx8", "$/개"),
    ("SODIMM5_8", "DDR5 8GB SO-DIMM 모듈 고정거래가", "DDR5 8GB SO-DIMM", "$/모듈"),
    ("SODIMM4_8", "DDR4 8GB SO-DIMM 모듈 고정거래가", "DDR4 8GB SO-DIMM", "$/모듈"),
    ("SODIMM4_16", "DDR4 16GB SO-DIMM 모듈 고정거래가", "DDR4 16GB SO-DIMM", "$/모듈"),
    ("NAND128", "NAND 128Gb MLC 고정거래가(메모리카드용)", "NAND 128Gb 16Gx8", "$/개"),
    ("NAND64", "NAND 64Gb MLC 고정거래가(메모리카드용)", "NAND 64Gb 8Gx8", "$/개"),
    ("SSD1T", "PC용 SSD 1TB 고정거래가", "1TB-mSATA/M.2 TLC PCIe", "$/개"),
    ("SSD512", "PC용 SSD 512GB 고정거래가", "512GB-mSATA/M.2 TLC PCIe", "$/개"),
]
SERIES_IDS = [f"AI:CONTRACT:{k}" for k, *_ in ITEMS]

# 국내 기사로 모은 과거 월말 고정거래가(DRAMeXchange 발표, 달러). 아카이브에 없는 달을 채우는 용도.
# (날짜, DDR4 8Gb, NAND 128Gb MLC, 출처 URL) — 값이 없으면 None
CONTRACT_SEED: list[tuple[str, float | None, float | None, str]] = [
    ("2026-07-31", 24.0, None, "https://siliconanalysts.com/market-data/dram-ddr4-price"),
    ("2026-08-31", 25.0, None, "https://siliconanalysts.com/market-data/dram-ddr4-price"),
    ("2026-09-30", 26.0, None, "https://siliconanalysts.com/market-data/dram-ddr4-price"),
]


def _norm(s: str) -> str:
    return "".join(s.split()).lower()


def parse(rows: list[dict]) -> dict[str, tuple[str, float]]:
    """JSON 행들 → {key: (날짜, 평균가)}"""
    out: dict[str, tuple[str, float]] = {}
    for r in rows:
        name = _norm(str(r.get("show_name") or r.get("Name") or ""))
        avg, day = r.get("show_avg"), str(r.get("show_day") or "")[:10]
        if not name or avg is None or len(day) != 10:
            continue
        for key, _, label, _ in ITEMS:
            if key not in out and name.startswith(_norm(label)):
                out[key] = (day, float(avg))
    return out


def _get_json(url: str):
    r = requests.get(url, headers=HEADERS, timeout=60)
    r.raise_for_status()
    return r.json()


def _ensure_series() -> None:
    db.upsert("macro_series", [{"series_id": f"AI:CONTRACT:{k}", "source": SRC, "name": name, "unit": unit, "country": "US"}
                               for k, name, _, unit in ITEMS])


def _save_seed() -> None:
    rows = []
    for date, d8, n128, _ in CONTRACT_SEED:
        if d8 is not None:
            rows.append({"series_id": "AI:CONTRACT:DDR4_8G", "date": date, "value": d8})
        if n128 is not None:
            rows.append({"series_id": "AI:CONTRACT:NAND128", "date": date, "value": n128})
    if rows:
        have = {(r["series_id"], r["date"][:7]) for r in db.select("macro_observations", "select=series_id,date&series_id=in.(AI:CONTRACT:DDR4_8G,AI:CONTRACT:NAND128)")}
        rows = [r for r in rows if (r["series_id"], r["date"][:7]) not in have]  # 같은 달 DRAMeXchange 값이 있으면 그걸 씀
        if rows:
            db.upsert("macro_observations", rows)


def collect() -> None:
    got: dict[str, tuple[str, float]] = {}
    for s in SOURCES:
        try:
            got.update(parse(_get_json(BASE.format(s))))
        except Exception as e:  # 한 표가 안 와도 나머지는 저장
            print(f"[반도체 계약가] {s}: {e}", flush=True)
    if not got:
        raise RuntimeError("DRAMeXchange 계약가 JSON을 못 읽음(주소·구조 변경?)")
    _ensure_series()
    rows = [{"series_id": f"AI:CONTRACT:{k}", "date": d, "value": v} for k, (d, v) in got.items()]
    db.upsert("macro_observations", rows)
    _save_seed()
    print("[반도체 계약가] " + ", ".join(f"{k} {d} {v}" for k, (d, v) in got.items()), flush=True)
    missing = [k for k, *_ in ITEMS if k not in got]
    if missing:
        print(f"[반도체 계약가] JSON에 없는 품목: {', '.join(missing)}")


WAYBACK_CDX = "https://web.archive.org/cdx/search/cdx"
BUDGET_SEC = 75 * 60


def _cdx(url: str, collapse: bool = True) -> list[str]:
    params = {"url": url, "output": "json", "fl": "timestamp,original", "filter": "statuscode:200"}
    if collapse:
        params["collapse"] = "timestamp:8"
    r = requests.get(WAYBACK_CDX, params=params, headers=HEADERS, timeout=180)
    r.raise_for_status()
    return [f"{x[0]}|{x[1]}" for x in r.json()[1:]]


def _source_of(orig: str) -> str:
    m = re.search(r"[?&]source=([^&]+)", orig, re.I)
    return m.group(1).lower() if m else ""


def backfill() -> None:
    """인터넷 아카이브에 저장된 계약가 JSON(표마다 한 달에 하나)을 읽어 날짜별 값을 채움."""
    _ensure_series()
    _save_seed()
    acc: dict[str, dict[str, float]] = {k: {} for k, *_ in ITEMS}
    t0 = time.time()
    try:
        caps = _cdx("dramexchange.com/Home/HomePrice*", collapse=False)
    except Exception as e:
        raise RuntimeError(f"아카이브 목록 실패: {e}")
    by_src: dict[str, list[str]] = {}
    for cap in caps:
        by_src.setdefault(_source_of(cap.split("|", 1)[1]), []).append(cap)
    print("[반도체 계약가 백필] 저장본: " + ", ".join(f"{k or '(없음)'} {len(v)}개 {v[0][:6]}~{v[-1][:6]}" for k, v in by_src.items()), flush=True)
    shown_old = False
    have: set[tuple[str, str]] = set()  # 이미 있는 (품목, 연월) → 다시 실행할 때 건너뜀
    for r in db.select("macro_observations", "select=series_id,date&series_id=like.AI:CONTRACT:*&limit=10000"):
        have.add((r["series_id"][12:], r["date"][:7].replace("-", "")))
    src_keys = {"nationaldramcontract": ["DDR4_8G", "DDR4_16G", "SODIMM4_8"], "nationalflashcontract": ["NAND128"], "pcc": ["SSD1T"], "": ["DDR4_8G"]}

    def done(src: str, ym: str) -> bool:
        prev = f"{int(ym[:4]) - (ym[4:] == '01')}{12 if ym[4:] == '01' else int(ym[4:]) - 1:02d}"
        return all((k, ym) in have or (k, prev) in have for k in src_keys[src])

    for src in ["pcc", "nationalflashcontract", "nationaldramcontract", ""]:
        seen_month: set[str] = set()
        for cap in reversed(by_src.get(src, [])):  # 최근부터, 달마다 하나(월 발표라 충분)
            ts, orig = cap.split("|", 1)
            if ts[:6] in seen_month or done(src, ts[:6]):
                continue
            if time.time() - t0 > BUDGET_SEC:
                print("[반도체 계약가 백필] 시간 예산 끝, 여기까지 저장", flush=True)
                break
            seen_month.add(ts[:6])
            data = None
            for attempt in range(3):
                try:
                    r = requests.get(f"https://web.archive.org/web/{ts}id_/{orig}", headers=HEADERS, timeout=60)
                    r.raise_for_status()
                    data = r.json()
                    break
                except ValueError:
                    if not shown_old:  # JSON이 아닌 예전 형식: 모양만 한 번 로그
                        print(f"  {ts} JSON 아님: {r.text[:300]!r}", flush=True)
                        shown_old = True
                    break
                except Exception as e:
                    err = e
                    time.sleep(5 * (attempt + 1))
            if data is None:
                continue
            if isinstance(data, dict):  # 예전 형식이면 안의 목록들을 펼침
                data = [x for v in data.values() if isinstance(v, list) for x in v]
            for key, (d, v) in parse(data if isinstance(data, list) else []).items():
                acc[key].setdefault(d, v)
            time.sleep(1.5)
    rows = [{"series_id": f"AI:CONTRACT:{k}", "date": d, "value": v} for k, pts in acc.items() for d, v in pts.items()]
    if rows:
        db.upsert("macro_observations", rows)
    for k, pts in acc.items():
        print(f"[반도체 계약가 백필] {k}: {len(pts)}개 {min(pts) if pts else '-'}~{max(pts) if pts else '-'}")


def probe() -> None:
    """시험용: 지금 JSON 응답과 아카이브 저장본 수를 출력(저장 안 함)."""
    for s in SOURCES:
        try:
            data = _get_json(BASE.format(s))
            print(f"[계약가 점검] {s}: {len(data)}행 → {parse(data)}")
        except Exception as e:
            print(f"[계약가 점검] {s}: {e}")
    for pat in ["dramexchange.com/Home/HomePrice*", "dramexchange.com/Price/getContractMsg*", "dramexchange.com/Price/Dram_Contract*"]:
        try:
            caps = _cdx(pat)
            print(f"[계약가 점검] 아카이브 {pat}: {len(caps)}개, 앞 {caps[:3]}, 뒤 {caps[-3:]}")
        except Exception as e:
            print(f"[계약가 점검] 아카이브 {pat}: {e}")
