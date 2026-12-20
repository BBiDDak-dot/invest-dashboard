"""버핏지수(시가총액 / 명목 GDP) 점검용 임시."""
import datetime as dt
import os

import requests

UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/126 Safari/537.36"}


def check() -> None:
    key = os.environ.get("FRED_API_KEY")
    for sid in ["NCBEILQ027S", "BOGZ1FL893064105Q", "BOGZ1LM893064105Q", "BOGZ1FL103164103Q", "GDP", "NGDPSAXDCKRQ", "KORGDPNQDSMEI", "NAEXKP01KRQ189S", "MKTGDPKRA646NWDB", "DDDM01KRA156NWDB", "DDDM01USA156NWDB"]:
        try:
            m = requests.get("https://api.stlouisfed.org/fred/series", params={"series_id": sid, "api_key": key, "file_type": "json"}, timeout=30).json()
            s = (m.get("seriess") or [{}])[0]
            o = requests.get("https://api.stlouisfed.org/fred/series/observations", params={"series_id": sid, "api_key": key, "file_type": "json", "sort_order": "desc", "limit": 3}, timeout=30).json()
            print(sid, "|", s.get("title"), "|", s.get("units"), "|", s.get("frequency"), s.get("observation_start"), "~", s.get("observation_end"), [(x["date"], x["value"]) for x in o.get("observations", [])])
        except Exception as e:
            print(sid, "실패", e)
    for sym in ["^W5000", "^FTW5000", "VTI", "^GSPC"]:
        try:
            r = requests.get(f"https://query1.finance.yahoo.com/v8/finance/chart/{sym}", params={"range": "5d", "interval": "1d"}, headers=UA, timeout=20)
            res = r.json()["chart"]["result"][0]
            print(sym, r.status_code, res["meta"].get("regularMarketPrice"), res["meta"].get("firstTradeDate"))
        except Exception as e:
            print(sym, "실패", e)
    k = os.environ.get("DATA_GO_KR_KEY")
    try:
        r = requests.get("https://apis.data.go.kr/1160100/service/GetMarketIndexInfoService/getStockMarketIndex",
                         params={"serviceKey": k, "resultType": "json", "idxNm": "코스피", "numOfRows": 3, "beginBasDt": "20200101", "endBasDt": "20200110"}, timeout=30)
        print("datago 지수", r.status_code, r.text[:800])
    except Exception as e:
        print("datago 실패", e)
    for mk in ["KOSPI", "KOSDAQ"]:
        r = requests.get(f"https://m.stock.naver.com/api/stocks/marketValue/{mk}", params={"page": 1, "pageSize": 100}, headers=UA, timeout=15)
        j = r.json()
        print(mk, {k: v for k, v in j.items() if k != "stocks"}, (j.get("stocks") or [{}])[0])
        r = requests.get(f"https://m.stock.naver.com/api/index/{mk}/basic", headers=UA, timeout=15)
        print(mk, "basic", r.text[:600])
