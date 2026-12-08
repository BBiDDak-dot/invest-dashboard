"""호르무즈 해협 통항량 수집 → macro 테이블(series_id 접두어 HORMUZ:, 수집기 이름 "호르무즈 통항").

출처: IMF PortWatch Daily Chokepoints Data (ArcGIS FeatureServer, 키 불필요, 2019-01~ 일별, 주 1회 갱신).
AIS 선박 위치 신호로 해협을 지난 선박 수(n_*)와 적재 능력(capacity_*, 재화중량톤 DWT, metric ton)을 집계한 값.
하루 값은 들쭉날쭉해서 7일 이동평균으로 저장함.
"""

import datetime as dt

import requests

import db

URL = "https://services9.arcgis.com/weJ1QsnbMYJlCHdG/arcgis/rest/services/Daily_Chokepoints_Data/FeatureServer/0/query"
WHERE = "portname='Strait of Hormuz'"
SINCE = dt.date(2019, 1, 1)
WINDOW = 7

# (series_id, PortWatch 칸, 나눌 값, 단위, 이름)
SERIES = [
    ("HORMUZ:TANKER", "n_tanker", 1, "척/일", "호르무즈 유조선 통과 척수 (7일 평균)"),
    ("HORMUZ:TANKER_CAP", "capacity_tanker", 1e6, "백만 DWT/일", "호르무즈 유조선 적재 능력 (7일 평균)"),
    ("HORMUZ:TOTAL", "n_total", 1, "척/일", "호르무즈 전체 선박 통과 척수 (7일 평균)"),
]
SERIES_IDS = [s for s, *_ in SERIES]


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
