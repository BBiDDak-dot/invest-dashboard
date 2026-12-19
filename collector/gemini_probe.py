"""시험용: 이 Gemini 키로 쓸 수 있는 모델과 유튜브 영상 읽기를 모델별로 점검함(저장 안 함).

only="Gemini 영상 점검"으로 실행. 웹 리포트 요약(web/src/lib/summarize.ts)의 영상 모델 순서를 정할 때 씀.
"""

import os
import time

import requests

BASE = "https://generativelanguage.googleapis.com/v1beta"
# 짧은 공개 영상(19초)
VIDEO = "https://www.youtube.com/watch?v=jNQXAC9IVRw"
CANDIDATES = ["gemini-4-hydrogen", "gemini-4-carbon", "gemini-4-neon", "gemini-flash-latest", "gemini-flash-lite-latest"]


def collect() -> None:
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        print("GEMINI_API_KEY 없음")
        return
    r = requests.get(f"{BASE}/models", params={"key": key, "pageSize": 1000}, timeout=30)
    names = [m["name"].removeprefix("models/") for m in r.json().get("models", [])]
    print("모델 목록:", ", ".join(n for n in names if n.startswith("gemini-")))
    for model in CANDIDATES:
        body = {
            "contents": [{"role": "user", "parts": [
                {"fileData": {"fileUri": VIDEO}, "videoMetadata": {"fps": 0.2}},
                {"text": "이 영상 내용을 한국어 한 문장으로 요약해."},
            ]}],
            "generationConfig": {"mediaResolution": "MEDIA_RESOLUTION_LOW"},
        }
        t = time.time()
        try:
            res = requests.post(f"{BASE}/models/{model}:generateContent", params={"key": key}, json=body, timeout=150)
            j = res.json()
            if res.ok:
                text = j["candidates"][0]["content"]["parts"][-1].get("text", "").strip()
                ver = j.get("modelVersion", "")
                print(f"[{model}] OK {time.time() - t:.1f}s 실제={ver}: {text[:120]}")
            else:
                print(f"[{model}] {res.status_code} {time.time() - t:.1f}s: {j.get('error', {}).get('message', '')[:200]}")
        except Exception as e:  # noqa: BLE001
            print(f"[{model}] 실패 {time.time() - t:.1f}s: {e}")
