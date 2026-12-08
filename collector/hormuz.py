"""호르무즈 해협 통과량·세계 석유 공급 수집 → macro 테이블(series_id 접두어 HORMUZ:, 수집기 이름 "호르무즈 EIA").

출처: EIA 단기 전망(STEO) "Global Energy Security" 글의 표(분기, Vortexa 유조선 추적 기반: AIS 꺼진 배까지 추정 반영).
매달 STEO 때 최근 6개 분기만 보여줘서, 받을 때마다 쌓아 둠(지난 분기 값도 수정되면 덮어씀).
IMF PortWatch(AIS 선박 수)는 2026-03 전쟁 이후 AIS 끄기·GPS 교란으로 실제의 10% 정도만 잡혀 뺌(사용자 결정).
"""

import re

import requests
from bs4 import BeautifulSoup

import db

EIA_URL = "https://www.eia.gov/outlooks/steo/report/energysecurity/article.php"
# (series_id, 표를 고르는 행 이름 조각, 행 이름에 들어갈 조각들, 단위, 이름)
# 같은 글의 다른 표에도 "Petroleum products" 같은 행이 있어서, 표부터 골라야 함
EIA_ROWS = [
    ("HORMUZ:EIA_CRUDE", "lng flows through the strait of hormuz", ("crude",), "mb/d", "호르무즈 원유 통과량 (EIA, 분기)"),
    ("HORMUZ:EIA_PRODUCTS", "lng flows through the strait of hormuz", ("petroleum products",), "mb/d", "호르무즈 석유제품 통과량 (EIA, 분기)"),
    ("HORMUZ:EIA_LNG", "lng flows through the strait of hormuz", ("lng flows through the strait of hormuz",), "bcf/d", "호르무즈 LNG 통과량 (EIA, 분기)"),
    ("HORMUZ:EIA_WORLD", "strait of malacca", ("world", "supply"), "mb/d", "세계 석유 공급량 (EIA, 분기)"),
]
SERIES_IDS = [s for s, *_ in EIA_ROWS]
UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"}


def _quarter_date(q: str) -> str | None:
    m = re.fullmatch(r"([1-4])Q(\d{2})", q.strip())
    return f"20{m[2]}-{(int(m[1]) - 1) * 3 + 1:02d}-01" if m else None  # 분기 첫날


def collect() -> None:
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
