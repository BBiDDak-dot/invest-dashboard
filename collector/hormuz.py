"""호르무즈 해협 통항량 수집 → macro 테이블(series_id 접두어 HORMUZ:, 수집기 이름 "호르무즈 통항").

출처: IMF PortWatch Daily Chokepoints Data (ArcGIS FeatureServer, 키 불필요, 2019-01~ 일별, 주 1회 갱신).
AIS 선박 위치 신호로 해협을 지난 선박 수(n_*)와 적재 능력(capacity_*, 재화중량톤 DWT, metric ton)을 집계한 값.
하루 값은 들쭉날쭉해서 7일 이동평균으로 저장함.
"""

import datetime as dt
import re

import requests
from bs4 import BeautifulSoup

import db

URL = "https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query"
WHERE = "portname='Strait of Hormuz'"
SINCE = dt.date(2019, 1, 1)
WINDOW = 7

# (series_id, PortWatch 칸, 나눌 값, 단위, 이름)
SERIES = [
    ("HORMUZ:TANKER", "n_tanker", 1, "척/일", "호르무즈 유조선 척수 (AIS 기준, 7일 평균)"),
    ("HORMUZ:TANKER_CAP", "capacity_tanker", 1e6, "백만 DWT/일", "호르무즈 유조선 적재 능력 (AIS 기준, 7일 평균)"),
    ("HORMUZ:TOTAL", "n_total", 1, "척/일", "호르무즈 전체 선박 척수 (AIS 기준, 7일 평균)"),
]
# EIA 단기 전망(STEO) "Global Energy Security" 글의 표(분기, Vortexa 유조선 추적 기반: AIS 꺼진 배까지 추정 반영).
# 매달 STEO 때 최근 6개 분기만 보여줘서, 받을 때마다 쌓아 둠(지난 분기 값도 수정되면 덮어씀).
EIA_URL = "https://www.eia.gov/outlooks/steo/report/energysecurity/article.php"
# (series_id, 표를 고르는 행 이름 조각, 행 이름에 들어갈 조각들, 단위, 이름)
# 같은 글의 다른 표에도 "Petroleum products" 같은 행이 있어서, 표부터 골라야 함
EIA_ROWS = [
    ("HORMUZ:EIA_CRUDE", "lng flows through the strait of hormuz", ("crude",), "mb/d", "호르무즈 원유 통과량 (EIA, 분기)"),
    ("HORMUZ:EIA_PRODUCTS", "lng flows through the strait of hormuz", ("petroleum products",), "mb/d", "호르무즈 석유제품 통과량 (EIA, 분기)"),
    ("HORMUZ:EIA_LNG", "lng flows through the strait of hormuz", ("lng flows through the strait of hormuz",), "bcf/d", "호르무즈 LNG 통과량 (EIA, 분기)"),
    ("HORMUZ:EIA_WORLD", "strait of malacca", ("world", "supply"), "mb/d", "세계 석유 공급량 (EIA, 분기)"),
]
SERIES_IDS = [s for s, *_ in SERIES] + [s for s, *_ in EIA_ROWS]
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"}


def _date(v) -> str:
    if isinstance(v, (int, float)):  # esri 날짜 = epoch ms (UTC)
        return dt.datetime.fromtimestamp(v / 1000, dt.timezone.utc).date().isoformat()
    return str(v)[:10]


def _fetch() -> list[dict]:
    rows, offset = [], 0
    fields = ",".join(["date"] + [f for _, f, *_ in SERIES])
    while True:
        r = requests.get(URL, timeout=60, params={
            "where": WHERE, "outFields": fields, "orderByFields": "date", "resultOffset": offset,
            "resultRecordCount": 2000, "returnGeometry": "false", "f": "json"})
        r.raise_for_status()
        js = r.json()
        if "error" in js:
            raise RuntimeError(js["error"])
        feats = [f["attributes"] for f in js.get("features") or []]
        rows += feats
        if not feats or not js.get("exceededTransferLimit"):
            return rows
        offset += len(feats)


def collect() -> None:
    raw = _fetch()
    if not raw:
        raise RuntimeError("PortWatch에서 호르무즈 데이터 없음")
    by_day = {_date(a["date"]): a for a in raw}
    days = sorted(by_day)
    print(f"[호르무즈] 일별 {len(days)}개 {days[0]} ~ {days[-1]}, 마지막 날 {by_day[days[-1]]}")
    months: dict[str, list] = {}
    for d in days[-400:]:
        months.setdefault(d[:7], []).append(by_day[d].get("n_tanker") or 0)
    print("[호르무즈] 월평균 유조선 척수: " + ", ".join(f"{m} {sum(v) / len(v):.1f}" for m, v in months.items()))
    for sid, field, div, unit, name in SERIES:
        pts = []
        for i in range(WINDOW - 1, len(days)):
            win = [by_day[d].get(field) for d in days[i - WINDOW + 1: i + 1]]
            if any(x is None for x in win) or days[i] < SINCE.isoformat():
                continue
            pts.append({"series_id": sid, "date": days[i], "value": round(sum(win) / WINDOW / div, 2)})
        db.upsert("macro_series", [{"series_id": sid, "source": "IMF PortWatch", "name": name, "unit": unit, "country": "GLOBAL"}])
        db.upsert("macro_observations", pts)
        print(f"[호르무즈] {sid}: {len(pts)}개 (최근 {pts[-1]['date']} {pts[-1]['value']})")


def _quarter_date(q: str) -> str | None:
    m = re.fullmatch(r"([1-4])Q(\d{2})", q.strip())
    return f"20{m[2]}-{(int(m[1]) - 1) * 3 + 1:02d}-01" if m else None  # 분기 첫날


def collect_eia() -> None:
    r = requests.get(EIA_URL, headers=UA, timeout=60)
    r.raise_for_status()
    soup = BeautifulSoup(r.text, "html.parser")
    found: dict[str, dict[str, float]] = {}
    labels = []
    for table in soup.find_all("table"):
        rows = [[c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])] for tr in table.find_all("tr")]
        rows = [r for r in rows if r]
        names = [r[0].lower() for r in rows]
        labels.append(names[:12])
        cols: list[str | None] = []
        for cells, label in zip(rows, names):
            qs = [_quarter_date(c) for c in cells]
            if sum(q is not None for q in qs) >= 2:  # 분기 머리글 행
                cols = qs
                continue
            for sid, table_key, keys, *_ in EIA_ROWS:
                if sid in found or not cols or not any(table_key in n for n in names) or not all(k in label for k in keys):
                    continue
                pts = {}
                for d, c in zip(cols, cells):
                    try:
                        if d:
                            pts[d] = float(c.replace(",", ""))
                    except ValueError:
                        pass
                if pts:
                    found[sid] = pts
    missing = [sid for sid, *_ in EIA_ROWS if sid not in found]
    for sid, _, _, unit, name in EIA_ROWS:
        if sid not in found:
            continue
        pts = found[sid]
        db.upsert("macro_series", [{"series_id": sid, "source": "EIA STEO (Vortexa)", "name": name, "unit": unit, "country": "GLOBAL"}])
        db.upsert("macro_observations", [{"series_id": sid, "date": d, "value": v} for d, v in sorted(pts.items())])
        print(f"[호르무즈 EIA] {sid}: {', '.join(f'{d[:7]} {v}' for d, v in sorted(pts.items()))}")
    if missing:
        raise RuntimeError(f"EIA 표에서 못 찾음: {', '.join(missing)}. 표별 행 이름: {labels}")
