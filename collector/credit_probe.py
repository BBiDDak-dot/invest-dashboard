"""임시 시험: 신용융자 출처 접속 확인."""
import datetime as dt
import os
import urllib.parse

import requests

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124 Safari/537.36"}


def collect() -> None:
    for url in ["https://freesis.kofia.or.kr/", "http://freesis.kofia.or.kr/", "https://www.kofia.or.kr/", "https://dis.kofia.or.kr/"]:
        try:
            r = requests.get(url, headers=UA, timeout=(15, 20))
            print("PROBE", url, r.status_code, len(r.text))
        except Exception as e:
            print("PROBE", url, "ERR", str(e)[:150])
    key = urllib.parse.unquote(os.environ.get("DATA_GO_KR_KEY", ""))
    base = "https://apis.data.go.kr/1160100/service/GetKofiaStatisticsInfoService/"
    for op in ["getGrantingOfCreditBalanceInfo", "getCreditBalanceInfo", "getGrantingOfCreditBalanceTrendInfo", "getSecuritiesMarketTotalCapitalInfo"]:
        try:
            r = requests.get(base + op, params={"serviceKey": key, "resultType": "json", "numOfRows": 3, "beginBasDt": (dt.date.today() - dt.timedelta(days=20)).strftime("%Y%m%d")}, timeout=60)
            print("PROBE", op, r.status_code, r.text[:1500])
        except Exception as e:
            print("PROBE", op, "ERR", str(e)[:150])
