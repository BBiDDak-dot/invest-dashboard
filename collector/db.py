"""Supabase REST 업서트. SUPABASE_URL/SUPABASE_KEY가 없으면 결과만 출력함(dry run)."""

import json
import os

import requests

URL = os.environ.get("SUPABASE_URL")
KEY = os.environ.get("SUPABASE_KEY")


def _headers(extra=None):
    h = {"apikey": KEY, "Authorization": f"Bearer {KEY}", "Content-Type": "application/json"}
    h.update(extra or {})
    return h


def select(table: str, query: str = "select=*") -> list[dict]:
    if not URL:
        return []
    r = requests.get(f"{URL}/rest/v1/{table}?{query}", headers=_headers(), timeout=30)
    r.raise_for_status()
    return r.json()


def upsert(table: str, rows: list[dict]) -> None:
    if not rows:
        return
    if not URL:
        print(f"[dry-run] {table}: {len(rows)}건, 예시 {json.dumps(rows[-1], ensure_ascii=False)}")
        return
    for i in range(0, len(rows), 500):
        r = requests.post(
            f"{URL}/rest/v1/{table}",
            headers=_headers({"Prefer": "resolution=merge-duplicates"}),
            data=json.dumps(rows[i : i + 500], ensure_ascii=False).encode(),
            timeout=60,
        )
        if not r.ok:  # 500 등은 응답 본문에 원인(DB 오류 코드)이 있음
            print(f"{table} 저장 실패 {r.status_code}: {r.text[:500]}")
        r.raise_for_status()
    print(f"{table}: {len(rows)}건 저장")


def delete(table: str, query: str) -> None:
    if not URL:
        print(f"[dry-run] {table} 삭제: {query}")
        return
    r = requests.delete(f"{URL}/rest/v1/{table}?{query}", headers=_headers(), timeout=30)
    r.raise_for_status()


def update(table: str, query: str, patch: dict) -> None:
    if not URL:
        print(f"[dry-run] {table} 수정: {query} {patch}")
        return
    r = requests.patch(f"{URL}/rest/v1/{table}?{query}", headers=_headers(), data=json.dumps(patch, ensure_ascii=False).encode(), timeout=30)
    r.raise_for_status()


def select_all(table: str, query: str = "select=*") -> list[dict]:
    """PostgREST는 한 번에 최대 1000행이라 나눠서 끝까지 읽음"""
    rows: list[dict] = []
    for offset in range(0, 200_000, 1000):
        page = select(table, f"{query}&limit=1000&offset={offset}")
        rows += page
        if len(page) < 1000:
            break
    return rows
