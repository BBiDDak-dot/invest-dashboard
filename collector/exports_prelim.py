"""수출 10일 단위 잠정치 (관세청_수출 주요품목별 10일 단위 잠정치 통계, data.go.kr 15157908).

1~10일분은 11일, 1~20일분은 21일, 월 전체는 익월 1일에 올라옴(천 달러). 키는 DATA_GO_KR_KEY.
only="수출 잠정치 점검"이면 후보 주소를 불러 응답 원문을 출력만 함(주소·필드 확인용).
"""

import datetime as dt

import requests

from exports import KEY

BASE = "https://apis.data.go.kr/1220000"
CANDIDATES = [
    "prlstMmUtPrviExpAcrs/getPrlstMmUtPrviExpAcrs",
    "prlstMmUtPrviExpAcrs/getPrlstMmUtPrviExpAcrsList",
    "prlstMmUtPrviExpAcrs",
    "prlstMmUtPrviImpAcrs/getPrlstMmUtPrviImpAcrs",
    "prlstMmUtPrviImpAcrs",
    "ntnMmUtPrviExpAcrs/getNtnMmUtPrviExpAcrs",
    "ntnMmUtPrviExpAcrs",
]


def probe() -> None:
    if not KEY:
        print("DATA_GO_KR_KEY 없음")
        return
    ym = dt.date.today().strftime("%Y%m")
    prev = (dt.date.today().replace(day=1) - dt.timedelta(days=1)).strftime("%Y%m")
    for path in CANDIDATES:
        for params in ({}, {"strtYymm": prev, "endYymm": ym}, {"yymm": ym}, {"baseYymm": ym}):
            try:
                r = requests.get(f"{BASE}/{path}", params={"serviceKey": KEY, "numOfRows": 50, "pageNo": 1, **params}, timeout=30)
                print(f"[잠정치 점검] {path} {params} → {r.status_code} {r.headers.get('content-type')}\n{r.text[:1500]}\n", flush=True)
            except Exception as e:
                print(f"[잠정치 점검] {path} {params} → {e}")
