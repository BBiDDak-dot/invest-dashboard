"""미국 천연가스·리그 수·셰일오일 수집 → macro 테이블(수집기 이름 "천연가스·셰일").

모두 미 에너지정보청(EIA) 공개 페이지·파일이라 키가 필요 없음.
- NG:STORAGE   하위 48개 주 천연가스 지하 저장량(주간, Bcf). dnav nw2_epg0_swo_r48_bcfw. 주간 변화량은 화면에서 계산
- NG:CONSUMPTION / NG:POWER  천연가스 전체 소비·발전용 소비(월간, MMcf → Bcf)
- NG:PRODUCTION  건조 천연가스 생산량(월간, MMcf → Bcf/일)
- RIG:OIL / RIG:GAS  Baker Hughes 원유·가스 리그 수(EIA가 받아 월평균으로 공개). Baker Hughes 사이트는 Actions에서 접속 시간 초과라
  수평·수직·방향별 리그 수(주간)는 못 받음
- SHALE:PERMIAN·BAKKEN·EAGLEFORD  지역별 원유 생산량(백만 b/d). 2024년 중단된 DPR(dpr-data.xlsx, 2007~)에 STEO 4a표(2022~)를 덮어씀.
  STEO 전망 달은 FCST:SHALE:* 로 따로 저장(매번 새로 씀, 화면에서 점선)
"""

import calendar
import datetime as dt
import io
import re

import openpyxl
import requests
from bs4 import BeautifulSoup

import db

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"}
DNAV = "https://www.eia.gov/dnav"
SINCE = "2015-01-01"  # 장기 흐름을 보는 지표라 2015년부터 (재고는 5년 평균 계산에 필요)

# (series_id, dnav 페이지, 단위 변환, 단위, 이름)
MONTHLY = [
    ("NG:CONSUMPTION", "ng/hist/n9140us2m.htm", "bcf", "Bcf", "미국 천연가스 수요 - 전체 (월간)"),
    ("NG:POWER", "ng/hist/n3045us2m.htm", "bcf", "Bcf", "미국 천연가스 수요 - 발전용 (월간)"),
    ("NG:PRODUCTION", "ng/hist/n9070us2m.htm", "bcfd", "Bcf/일", "미국 천연가스 생산량 (건조가스, 월평균)"),
    ("RIG:OIL", "pet/hist/LeafHandler.ashx?n=PET&s=E_ERTRRO_XR0_NUS_C&f=M", None, "개", "미국 원유 리그 수 (월평균)"),
    ("RIG:GAS", "pet/hist/LeafHandler.ashx?n=PET&s=E_ERTRRG_XR0_NUS_C&f=M", None, "개", "미국 가스 리그 수 (월평균)"),
]
STORAGE = ("NG:STORAGE", "ng/hist/nw2_epg0_swo_r48_bcfw.htm", "Bcf", "미국 천연가스 재고 (하위 48개 주, 주간)")
# (series_id, DPR 시트, STEO 4a표 코드, 이름)
SHALE = [
    ("SHALE:PERMIAN", "Permian Region", "COPRPM", "Permian"),
    ("SHALE:BAKKEN", "Bakken Region", "COPRBK", "Bakken"),
    ("SHALE:EAGLEFORD", "Eagle Ford Region", "COPREF", "Eagle Ford"),
]
SERIES_IDS = [STORAGE[0]] + [s for s, *_ in MONTHLY] + [s for s, *_ in SHALE]
MONTHS = {m: i for i, m in enumerate(["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"], 1)}


def _get(url: str) -> requests.Response:
    r = requests.get(url, headers=UA, timeout=90)
    r.raise_for_status()
    return r


def _num(s: str) -> float | None:
    s = s.replace(",", "").replace("\xa0", "").strip()
    return float(s) if re.fullmatch(r"-?\d+(\.\d+)?", s) else None


def _rows(path: str) -> list[list[str]]:
    soup = BeautifulSoup(_get(f"{DNAV}/{path}").text, "html.parser")
    return [[c.get_text(" ", strip=True) for c in tr.find_all("td")] for tr in soup.find_all("tr")]


def _monthly(path: str) -> dict[str, float]:
    """dnav 월간 표: [연도, 1월, …, 12월]"""
    out = {}
    for cells in _rows(path):
        if len(cells) >= 2 and re.fullmatch(r"\d{4}", cells[0]):
            for m, c in enumerate(cells[1:13], 1):
                v = _num(c)
                if v is not None:
                    out[f"{cells[0]}-{m:02d}-01"] = v
    return out


def _weekly(path: str) -> dict[str, float]:
    """dnav 주간 표: [YYYY-Mon, 날짜(MM/DD), 값, 날짜, 값, …]"""
    out = {}
    for cells in _rows(path):
        m = re.fullmatch(r"(\d{4})-(\w{3})", cells[0]) if cells else None
        if not m:
            continue
        for d, v in zip(cells[1::2], cells[2::2]):
            md, val = re.fullmatch(r"(\d{2})/(\d{2})", d.strip()), _num(v)
            if md and val is not None:
                out[f"{m[1]}-{md[1]}-{md[2]}"] = val
    return out


def _rig_recent() -> dict[str, dict[str, float]]:
    """리그 수 이력 페이지는 갱신이 몇 달 늦어(2026-12 기준 2월까지) 요약 표(최근 6개월)로 채움: 머리글 [May-26, …], 행 [Crude Oil, 값…]"""
    soup = BeautifulSoup(_get(f"{DNAV}/pet/pet_crd_drill_s1_m.htm").text, "html.parser")
    months: list[str] = []
    out: dict[str, dict[str, float]] = {}
    for tr in soup.find_all("tr"):
        cells = [c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])]
        hs = [re.fullmatch(r"(\w{3})-(\d{2})", c) for c in cells]
        if sum(bool(h) for h in hs) >= 3:
            months = [f"20{h[2]}-{MONTHS[h[1]]:02d}-01" for h in hs if h and h[1] in MONTHS]
            continue
        sid = {"Crude Oil": "RIG:OIL", "Natural Gas": "RIG:GAS"}.get(cells[0] if cells else "")
        if sid and months:
            vals = [v for v in map(_num, cells[1:]) if v is not None]  # 빈 칸·"1973-2026"(이력 링크) 제외
            out[sid] = dict(zip(months, vals))
    print(f"[천연가스·셰일] 리그 수 요약 표: {out}")
    return out


def _save(sid: str, source: str, unit: str, name: str, points: dict[str, float], nd: int = 2) -> None:
    pts = {d: v for d, v in points.items() if d >= SINCE}
    if not pts:
        raise RuntimeError(f"{name}: 값 없음 (페이지 모양이 바뀌었을 수 있음)")
    db.upsert("macro_series", [{"series_id": sid, "source": source, "name": name, "unit": unit, "country": "US"}])
    db.upsert("macro_observations", [{"series_id": sid, "date": d, "value": round(v, nd)} for d, v in sorted(pts.items())])
    last = max(pts)
    print(f"[천연가스·셰일] {name}: {min(pts)}~{last} {len(pts)}개, 마지막 {pts[last]:,.2f}{unit}")


def _shale() -> None:
    # 1) 예전 DPR(2007~2024 중반): 시트마다 [Month, Rig count, Production per rig, Legacy change, Total production(b/d), …]
    wb = openpyxl.load_workbook(io.BytesIO(_get("https://www.eia.gov/petroleum/drilling/xls/dpr-data.xlsx").content), read_only=True, data_only=True)
    hist: dict[str, dict[str, float]] = {}
    for sid, sheet, _, _ in SHALE:
        pts = {}
        for row in wb[sheet].iter_rows(min_row=3, values_only=True):
            if isinstance(row[0], dt.datetime) and isinstance(row[4], (int, float)):
                pts[row[0].strftime("%Y-%m-01")] = row[4] / 1e6
        hist[sid] = pts
    # 2) STEO 4a표(2022-01~전망 끝): 셀 [코드, 이름, 2022-01 값, …]. 마지막 실적 달은 Dates 시트
    wb = openpyxl.load_workbook(io.BytesIO(_get("https://www.eia.gov/outlooks/steo/xls/STEO_m.xlsx").content), read_only=True, data_only=True)
    dates = {str(r[0]).strip(): r[3] for r in wb["Dates"].iter_rows(max_row=10, values_only=True) if r and r[0]}
    begin, last_hist = str(dates["Table Beginning Month---"]), str(dates["Last Historical Month---"])
    y0, m0 = int(begin[:4]), int(begin[4:])
    codes = {code: sid for sid, _, code, _ in SHALE}
    fcst: dict[str, dict[str, float]] = {sid: {} for sid, *_ in SHALE}
    for row in wb["4atab"].iter_rows(values_only=True):
        sid = codes.get(str(row[0]).strip()) if row and row[0] else None
        if not sid:
            continue
        for i, v in enumerate(row[2:]):
            if not isinstance(v, (int, float)):
                continue
            y, m = y0 + (m0 - 1 + i) // 12, (m0 - 1 + i) % 12 + 1
            d = f"{y}-{m:02d}-01"
            (hist[sid] if f"{y}{m:02d}" <= last_hist else fcst[sid])[d] = v
    for sid, _, code, label in SHALE:
        if not any(d >= "2022" for d in hist[sid]):
            raise RuntimeError(f"STEO 4a표에서 {code}를 못 찾음")
        _save(sid, "EIA DPR·STEO", "백만 b/d", f"{label} 원유 생산량", hist[sid], 3)
        fid = f"FCST:{sid}"
        db.upsert("macro_series", [{"series_id": fid, "source": "EIA STEO", "name": f"{label} 원유 생산량 전망", "unit": "백만 b/d", "country": "US"}])
        db.delete("macro_observations", f"series_id=eq.{fid}")  # 전망은 매달 STEO 때 새로 씀
        db.upsert("macro_observations", [{"series_id": fid, "date": d, "value": round(v, 3)} for d, v in sorted(fcst[sid].items())])
    print(f"[천연가스·셰일] 셰일: STEO 실적 {last_hist[:4]}-{last_hist[4:]}까지, 전망 {max(fcst[SHALE[0][0]], default='-')}까지")


def collect() -> None:
    failed = []
    sid, path, unit, name = STORAGE
    jobs = [(name, lambda: _save(sid, "EIA", unit, name, _weekly(path), 0))]
    try:
        rigs = _rig_recent()
    except Exception as e:
        print(f"[천연가스·셰일] 리그 수 요약 표 실패(이력 페이지만 저장): {e}")
        rigs = {}
    for sid_, path_, conv, unit_, name_ in MONTHLY:
        def job(sid_=sid_, path_=path_, conv=conv, unit_=unit_, name_=name_):
            pts = _monthly(path_)
            if conv == "bcf":
                pts = {d: v / 1000 for d, v in pts.items()}
            elif conv == "bcfd":
                pts = {d: v / 1000 / calendar.monthrange(int(d[:4]), int(d[5:7]))[1] for d, v in pts.items()}
            pts.update(rigs.get(sid_, {}))
            _save(sid_, "EIA", unit_, name_, pts, 1 if conv else 0)
        jobs.append((name_, job))
    jobs.append(("셰일오일 생산량", _shale))
    for label, job in jobs:  # 한 지표가 실패해도 나머지는 저장
        try:
            job()
        except Exception as e:
            print(f"[천연가스·셰일] {label} 실패: {e}")
            failed.append(label)
    if failed:
        raise RuntimeError(f"천연가스·셰일 실패: {', '.join(failed)}")
