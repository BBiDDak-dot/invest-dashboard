"""수출 10일 단위 잠정치 → macro 테이블(series_id 접두어 EXPP:). 수집기 이름 "수출 잠정치".

출처: data.go.kr "관세청_수출 주요품목별 10일 단위 잠정치 통계"(15157908), 키는 DATA_GO_KR_KEY.
  1~10일분은 11일, 1~20일분은 21일, 월 전체는 익월 1일에 올라옴. 수출신고수리일 기준, 천 달러.
  응답은 그 달 1일부터의 누계(priodDt '01~10', '01~20', '01~말일'), itemUsdAmt00=총수출, 01~10=10대 품목.
  전월까지는 정정·취하가 반영돼 바뀔 수 있어 최근 14개월은 매번 다시 받음.

저장: EXPP:{key} 관측치 날짜 = 누계 마지막 날(YYYY-MM-10, -20, 말일), 값 = 누계(백만$).
only="수출 잠정치 점검"이면 응답 원문만 출력.
"""

import calendar
import datetime as dt
import time
import xml.etree.ElementTree as ET

import requests

import db
from exports import KEY

URL = "https://apis.data.go.kr/1220000/prlstMmUtPrviExpAcrs/getPrlstMmUtPrviExpAcrs"
FROM_YEAR = 2023  # 전년 동기 비교용으로 2년+ 확보
RECENT_MONTHS = 14

# itemUsdAmtNN 순서 (관세청 설명의 10대 품목 순서)
ITEMS = [
    ("00", "TOTAL", "총수출"),
    ("01", "SEMI", "반도체"),
    ("02", "STEEL", "철강제품"),
    ("03", "CAR", "승용차"),
    ("04", "PETRO", "석유제품"),
    ("05", "WIRELESS", "무선통신기기"),
    ("06", "SHIP", "선박"),
    ("07", "AUTOPARTS", "자동차부품"),
    ("08", "COMPUTER", "컴퓨터 주변기기"),
    ("09", "PRECISION", "정밀기기"),
    ("10", "APPLIANCE", "가전제품"),
]


def _call(y0: str, y1: str) -> list[dict]:
    params = {"serviceKey": KEY, "strtYymm": y0, "endYymm": y1, "numOfRows": 1000, "pageNo": 1}
    for attempt in range(3):
        try:
            r = requests.get(URL, params=params, timeout=60)
            if r.status_code == 200 and r.text.lstrip().startswith("<"):
                break
        except requests.RequestException as e:
            print(f"잠정치 {y0} 재시도: {e}")
        time.sleep(2 * (attempt + 1))
    else:
        raise RuntimeError(f"잠정치 API {y0}~{y1} 응답 이상: {r.status_code} {r.text[:200]}")
    root = ET.fromstring(r.content)
    code = root.findtext(".//resultCode") or root.findtext(".//returnReasonCode")
    if code not in (None, "00"):
        raise RuntimeError(f"잠정치 API 오류 {code}: {root.findtext('.//resultMsg') or root.findtext('.//returnAuthMsg')}")
    return [{c.tag: (c.text or "").strip() for c in item} for item in root.iter("item")]


def _date(row: dict) -> str | None:
    """priodMon 202611 + priodDt '01~20' → '2026-11-20'. 21일 이후로 끝나면 월 전체로 보고 말일."""
    ym, pd = row.get("priodMon", ""), row.get("priodDt", "")
    try:
        y, m, end = int(ym[:4]), int(ym[4:6]), int(pd.split("~")[-1])
    except ValueError:
        return None
    if end > 20:
        end = calendar.monthrange(y, m)[1]
    return f"{y}-{m:02d}-{end:02d}"


def _num(v: str) -> float | None:
    try:
        return float(v.replace(",", ""))
    except (ValueError, AttributeError):
        return None


def collect() -> None:
    if not KEY:
        print("DATA_GO_KR_KEY 없음 → 수출 잠정치 건너뜀")
        return
    today = dt.date.today()
    has = db.select("macro_observations", "select=date&series_id=eq.EXPP:TOTAL&order=date.asc&limit=1") if db.URL else []
    if has and has[0]["date"] <= f"{FROM_YEAR}-01-31":
        s = today.replace(day=1)
        for _ in range(RECENT_MONTHS - 1):
            s = (s - dt.timedelta(days=1)).replace(day=1)
        ranges = [(s.strftime("%Y%m"), today.strftime("%Y%m"))] if s.year == today.year else [(s.strftime("%Y%m"), f"{s.year}12"), (f"{today.year}01", today.strftime("%Y%m"))]
    else:
        ranges = [(f"{y}01", f"{y}12" if y < today.year else today.strftime("%Y%m")) for y in range(FROM_YEAR, today.year + 1)]
    points: dict[str, dict[str, float]] = {k: {} for _, k, _ in ITEMS}
    for y0, y1 in ranges:
        rows = _call(y0, y1)
        for row in rows:
            d = _date(row)
            if not d:
                continue
            for nn, key, _ in ITEMS:
                v = _num(row.get(f"itemUsdAmt{nn}", ""))
                if v is not None:
                    points[key][d] = v / 1000  # 천$ → 백만$
        print(f"[수출 잠정치] {y0}~{y1}: {len(rows)}행", flush=True)
        time.sleep(0.3)
    latest = max(points["TOTAL"], default="-")
    print(f"[수출 잠정치] 최근 {latest}, 총수출 {points['TOTAL'].get(latest)}백만$")
    db.upsert("macro_series", [{"series_id": f"EXPP:{k}", "source": "관세청", "name": n, "unit": "백만달러(누계)", "country": "KR"} for _, k, n in ITEMS])
    db.upsert("macro_observations", [{"series_id": f"EXPP:{k}", "date": d, "value": round(v, 3)} for k, pts in points.items() for d, v in sorted(pts.items())])


def probe() -> None:
    if not KEY:
        print("DATA_GO_KR_KEY 없음")
        return
    today = dt.date.today()
    r = requests.get(URL, params={"serviceKey": KEY, "strtYymm": f"{today.year - 3}01", "endYymm": today.strftime("%Y%m"), "numOfRows": 1000, "pageNo": 1}, timeout=60)
    print(f"[잠정치 점검] 3년 범위 → {r.status_code} {r.text[:300]}")
    r = requests.get(URL, params={"serviceKey": KEY, "strtYymm": f"{today.year - 1}{today.month:02d}", "endYymm": today.strftime("%Y%m"), "numOfRows": 1000, "pageNo": 1}, timeout=60)
    for item in ET.fromstring(r.content).iter("item"):
        print("[잠정치 점검]", item.findtext("priodMon"), item.findtext("priodDt"), (item.findtext("itemUsdAmt00") or "").strip(), (item.findtext("itemUsdAmt01") or "").strip())
