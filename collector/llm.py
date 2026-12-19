"""AI 호출 공용 도구 (종목 전수 스캔·이벤트 딥다이브).

원칙(사용자 결정 2026-12-19): 대량·일상 판독은 무료 Gemini, 중요한 최종 판단만 Claude(ANTHROPIC_API_KEY).
- gemini(): 무료 키 한도(분당 요청 수)를 넘지 않게 간격을 두고, 429·503이면 다음 모델로 넘어감
- claude(): Claude Opus 5.5, 필요하면 웹 검색. 사용량으로 비용(달러)을 계산해 돌려줌
"""

import json
import os
import re
import threading
import time

import requests

# 무료 키에서 대량 호출이 되는 순서 (Flash-Lite가 한도 가장 넉넉함. 메모리: Argon·Pro는 무료 키에서 즉시 429)
GEMINI_BULK = ["gemini-flash-lite-latest", "gemini-flash-latest"]
GEMINI_WRITE = ["gemini-flash-latest", "gemini-4-hydrogen", "gemini-flash-lite-latest"]
CLAUDE_MODEL = os.environ.get("RESEARCH_CLAUDE_MODEL", "claude-opus-5-5")
# 달러 / 100만 토큰 (Claude Opus 5.5: 입력 4, 출력 20, 캐시 읽기 0.2) + 웹 검색 1천 회당 10달러
PRICE = {"in": 4.0, "out": 20.0, "cache_read": 0.2, "cache_write": 5.0, "search": 0.01}

_last_call = [0.0]
_lock = threading.Lock()  # 여러 스레드가 같이 불러도 시작 간격은 지킴
GEMINI_GAP = float(os.environ.get("GEMINI_GAP_S", "4.5"))  # 분당 15회 이하로


def gemini(prompt: str, system: str = "", models: list[str] | None = None, json_out: bool = False, timeout: int = 150) -> tuple[str, str]:
    """(응답 글, 쓴 모델). 모든 모델이 실패하면 예외"""
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise RuntimeError("GEMINI_API_KEY 없음")
    body: dict = {"contents": [{"role": "user", "parts": [{"text": prompt}]}]}
    if system:
        body["systemInstruction"] = {"parts": [{"text": system}]}
    if json_out:
        body["generationConfig"] = {"responseMimeType": "application/json"}
    last = None
    for model in models or GEMINI_BULK:
        for attempt in range(2):  # 같은 모델 한 번 더(잠깐 쉬고)
            with _lock:
                wait = _last_call[0] + GEMINI_GAP - time.time()
                if wait > 0:
                    time.sleep(wait)
                _last_call[0] = time.time()
            try:
                r = requests.post(
                    f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent",
                    params={"key": key}, json=body, timeout=timeout,
                )
            except requests.RequestException as e:
                last = f"{model} {type(e).__name__}"
                continue
            if r.status_code in (429, 500, 503):
                last = f"{model} {r.status_code}"
                time.sleep(20 if attempt == 0 else 0)
                continue
            if r.status_code == 404:
                last = f"{model} 404"
                break
            r.raise_for_status()
            data = r.json()
            parts = (data.get("candidates") or [{}])[0].get("content", {}).get("parts") or []
            text = "".join(p.get("text", "") for p in parts if not p.get("thought")).strip()
            if text:
                return text, data.get("modelVersion", model)
            last = f"{model} 빈 응답"
            break
    raise RuntimeError(f"Gemini 실패: {last}")


def parse_json(text: str):
    """모델 응답에서 JSON 꺼내기 (```json 블록이 있으면 마지막 것)"""
    blocks = re.findall(r"```json\s*\n([\s\S]*?)```", text)
    raw = blocks[-1] if blocks else text
    try:
        return json.loads(raw)
    except json.JSONDecodeError:
        m = re.search(r"(\[[\s\S]*\]|\{[\s\S]*\})", raw)
        return json.loads(m.group(1)) if m else None


def has_claude() -> bool:
    return bool(os.environ.get("ANTHROPIC_API_KEY"))


def claude(system: str, prompt: str, *, web_search: int = 0, effort: str = "high", max_tokens: int = 32000) -> tuple[str, float, str]:
    """(응답 글, 비용 달러, 모델). 웹 검색을 켜면 pause_turn을 이어 받음"""
    import anthropic

    client = anthropic.Anthropic(timeout=900, max_retries=2)
    tools = [{"type": "web_search_20260318", "name": "web_search", "max_uses": web_search}] if web_search else []
    messages: list = [{"role": "user", "content": prompt}]
    texts: list[str] = []
    cost = 0.0
    model = CLAUDE_MODEL
    for _ in range(4):
        with client.beta.messages.stream(
            model=CLAUDE_MODEL,
            max_tokens=max_tokens,
            thinking={"type": "adaptive"},
            output_config={"effort": effort},
            betas=["server-side-fallback-2026-07-01"],
            fallbacks="default",  # 안전 분류기가 거절하면 서버가 다른 모델로 이어 씀
            system=system,
            messages=messages,
            **({"tools": tools} if tools else {}),
        ) as stream:
            msg = stream.get_final_message()
        model = msg.model
        u = msg.usage
        searches = getattr(getattr(u, "server_tool_use", None), "web_search_requests", 0) or 0
        cost += (
            (u.input_tokens or 0) * PRICE["in"] + (u.output_tokens or 0) * PRICE["out"]
            + (getattr(u, "cache_read_input_tokens", 0) or 0) * PRICE["cache_read"]
            + (getattr(u, "cache_creation_input_tokens", 0) or 0) * PRICE["cache_write"]
        ) / 1e6 + searches * PRICE["search"]
        if msg.stop_reason == "refusal":
            raise RuntimeError("Claude가 응답을 거절함")
        texts += [b.text for b in msg.content if b.type == "text"]
        if msg.stop_reason != "pause_turn":
            break
        messages.append({"role": "assistant", "content": msg.content})
    text = "".join(texts).strip()
    if not text:
        raise RuntimeError("Claude 응답이 비어 있음")
    return text, round(cost, 4), model


def strategy_context() -> str:
    """투자자의 현재 전략: 최근 주간 노트 + 보유·관심종목 아이디어 (스캔·딥다이브 공용)"""
    import db

    out = []
    try:
        notes = db.select("weekly_notes", "select=week_start,title,blocks,targets&order=week_start.desc&limit=1")
    except Exception:  # 024 SQL 전이면 테이블 없음
        notes = []
    if notes:
        n = notes[0]
        body = "\n".join(b.get("text") or "" for b in n.get("blocks") or [] if b.get("type") in ("text", "heading"))
        targets = ", ".join(f"{t.get('name')} {t.get('target')}%" for t in n.get("targets") or [] if t.get("target") is not None)
        out.append(f"## 최근 주간 투자 노트 ({n['week_start']}) {n.get('title') or ''}\n{body[:4000]}\n목표 비중: {targets or '-'}")
    watch = db.select("watchlist", "select=ticker,name,market,sector,idea,risk,quantity,starred")
    if watch:
        lines = []
        for w in watch:
            tag = "보유" if (w.get("quantity") or 0) > 0 else ("톱픽" if w.get("starred") else "관심")
            lines.append(f"- [{tag}] {w['name']}({w['ticker']}, {w['market']}{', ' + w['sector'] if w.get('sector') else ''})" + (f": {w['idea'][:150]}" if w.get("idea") else ""))
        out.append("## 보유·관심종목\n" + "\n".join(lines))
    return "\n\n".join(out) or "(전략 메모 없음: 실적 성장·수급 개선 위주로 판단)"
