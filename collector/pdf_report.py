"""reportlab로 한글 PDF 만들기. 일일 리포트(daily_report.py)용.

마크다운은 Gemini 리포트에 나오는 만큼만 그림: 제목(#~###), 글머리표, 번호 목록, 표, 굵게, 링크, ```chart 막대 차트.
한글 폰트: 나눔고딕(Actions에서 fonts-nanum 설치) → 없으면 시스템의 다른 한글 폰트.
"""

import json
import os
import re
from xml.sax.saxutils import escape

from reportlab.graphics.charts.barcharts import VerticalBarChart
from reportlab.graphics.charts.legends import Legend
from reportlab.graphics.shapes import Drawing, String
from reportlab.lib import colors
from reportlab.lib.enums import TA_LEFT
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.units import mm
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    KeepTogether, PageBreak, Paragraph, SimpleDocTemplate, Spacer, Table, TableStyle,
)

FONT_CANDIDATES = [
    ("/usr/share/fonts/truetype/nanum/NanumGothic.ttf", "/usr/share/fonts/truetype/nanum/NanumGothicBold.ttf"),
    ("/usr/share/fonts/truetype/nanum/NanumBarunGothic.ttf", "/usr/share/fonts/truetype/nanum/NanumBarunGothicBold.ttf"),
    ("/usr/share/fonts/truetype/wqy/wqy-zenhei.ttc", None),
]
FONT, BOLD = "KR", "KR-Bold"
PAGE_W, PAGE_H = A4
MARGIN = 16 * mm
WIDTH = PAGE_W - 2 * MARGIN
INK, MUTED, LINE, ACCENT = colors.HexColor("#1f2328"), colors.HexColor("#656d76"), colors.HexColor("#d0d7de"), colors.HexColor("#0b6bcb")
UP, DOWN = colors.HexColor("#cf222e"), colors.HexColor("#0969da")  # 국내 관례: 상승 빨강, 하락 파랑
SERIES = [colors.HexColor(c) for c in ("#9aa4b1", "#0b6bcb", "#e8833a", "#2da44e")]


def _register() -> None:
    if FONT in pdfmetrics.getRegisteredFontNames():
        return
    for reg, bold in FONT_CANDIDATES:
        if os.path.exists(reg):
            kw = {"subfontIndex": 0} if reg.endswith(".ttc") else {}
            pdfmetrics.registerFont(TTFont(FONT, reg, **kw))
            pdfmetrics.registerFont(TTFont(BOLD, bold if bold and os.path.exists(bold) else reg, **kw))
            pdfmetrics.registerFontFamily(FONT, normal=FONT, bold=BOLD, italic=FONT, boldItalic=BOLD)
            return
    raise RuntimeError("한글 폰트를 찾지 못함 (sudo apt-get install fonts-nanum)")


_register()


def _style(name, size=9.5, lead=None, font=FONT, color=INK, before=0, after=3, indent=0, **kw):
    return ParagraphStyle(name, fontName=font, fontSize=size, leading=lead or size * 1.5, textColor=color,
                          spaceBefore=before, spaceAfter=after, leftIndent=indent, alignment=TA_LEFT, wordWrap="CJK", **kw)


S = {
    "title": _style("title", 20, font=BOLD, after=4),
    "sub": _style("sub", 10, color=MUTED, after=10),
    "h1": _style("h1", 15, font=BOLD, before=6, after=6),
    "h2": _style("h2", 12, font=BOLD, before=8, after=4),
    "h3": _style("h3", 10.5, font=BOLD, before=5, after=2),
    "body": _style("body"),
    "bullet": _style("bullet", indent=10, bulletIndent=2),
    "small": _style("small", 8, color=MUTED),
    "cell": _style("cell", 8.5, after=0),
    "cellb": _style("cellb", 8.5, font=BOLD, after=0),
}


def inline(text: str) -> str:
    """마크다운 한 줄 → reportlab 문단 마크업"""
    links: list[tuple[str, str]] = []

    def keep(m):
        links.append((m.group(1), m.group(2)))
        return f"\x00{len(links) - 1}\x00"

    t = re.sub(r"\[([^\]]+)\]\((https?://[^)\s]+)\)", keep, text)
    t = escape(t)
    t = re.sub(r"\*\*(.+?)\*\*", r"<b>\1</b>", t)
    t = re.sub(r"`([^`]+)`", r"\1", t)
    t = re.sub(r"\x00(\d+)\x00", lambda m: f'<link href="{escape(links[int(m.group(1))][1])}" color="#0b6bcb">{escape(links[int(m.group(1))][0])}</link>', t)
    return t


def para(text: str, style: str = "body") -> Paragraph:
    return Paragraph(inline(text), S[style])


def table(rows: list[list], widths: list[float] | None = None, header: bool = True, colors_by_cell=None) -> Table:
    """rows: 문자열 또는 Paragraph. 문자열은 마크다운 한 줄로 보고 칸 안에서 줄바꿈"""
    data = [[c if not isinstance(c, str) else Paragraph(inline(c), S["cellb" if header and i == 0 else "cell"]) for c in row] for i, row in enumerate(rows)]
    n = max(len(r) for r in data)
    data = [r + [""] * (n - len(r)) for r in data]
    t = Table(data, colWidths=widths or [WIDTH / n] * n, repeatRows=1 if header else 0)
    st = [
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LINEBELOW", (0, 0), (-1, -1), 0.4, LINE),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
        ("LEFTPADDING", (0, 0), (-1, -1), 4),
        ("RIGHTPADDING", (0, 0), (-1, -1), 4),
    ]
    if header:
        st += [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f3f5f7")), ("LINEBELOW", (0, 0), (-1, 0), 0.8, MUTED)]
    t.setStyle(TableStyle(st))
    return t


def chart(spec: dict):
    """```chart JSON → 묶음 막대 차트 (선 차트도 막대로 그림)"""
    labels = [str(x) for x in spec.get("labels") or []]
    series = [s for s in spec.get("series") or [] if len(s.get("values") or []) == len(labels)]
    if not labels or not series:
        return None
    vals = [[float(v) if isinstance(v, (int, float)) else 0.0 for v in s["values"]] for s in series]
    h = 62 * mm
    d = Drawing(WIDTH, h)
    title = f"{spec.get('title', '')}" + (f" ({spec['unit']})" if spec.get("unit") else "")
    d.add(String(0, h - 10, title, fontName=BOLD, fontSize=9.5, fillColor=INK))
    bc = VerticalBarChart()
    bc.x, bc.y, bc.width, bc.height = 34, 28, WIDTH - 44, h - 58
    bc.data = vals
    lo, hi = min(0.0, *[v for s in vals for v in s]), max(0.0, *[v for s in vals for v in s])
    bc.valueAxis.valueMin, bc.valueAxis.valueMax = lo * 1.1, (hi * 1.15) or 1
    bc.valueAxis.labels.fontName, bc.valueAxis.labels.fontSize = FONT, 7
    bc.valueAxis.labelTextFormat = lambda v: f"{v:,.0f}" if abs(v) >= 10 else f"{v:,.1f}"
    bc.valueAxis.gridStrokeColor, bc.valueAxis.visibleGrid = LINE, True
    bc.categoryAxis.categoryNames = [x if len(x) <= 10 else x[:9] + "…" for x in labels]
    bc.categoryAxis.labels.fontName, bc.categoryAxis.labels.fontSize = FONT, 7
    bc.categoryAxis.labels.angle = 0 if len(labels) <= 6 else 30
    bc.categoryAxis.labels.boxAnchor = "n" if len(labels) <= 6 else "ne"
    bc.groupSpacing, bc.barSpacing = 6, 1
    for i in range(len(vals)):
        bc.bars[i].fillColor = SERIES[i % len(SERIES)] if len(vals) > 1 else ACCENT
        bc.bars[i].strokeColor = None
    d.add(bc)
    if len(series) > 1:
        lg = Legend()
        lg.x, lg.y = WIDTH - 10, h - 4
        lg.alignment, lg.boxAnchor = "right", "ne"
        lg.columnMaximum, lg.fontName, lg.fontSize = 1, FONT, 7.5
        lg.deltax, lg.dx, lg.dy = 60, 7, 7
        lg.colorNamePairs = [(SERIES[i % len(SERIES)], s.get("name", "")) for i, s in enumerate(series)]
        d.add(lg)
    if spec.get("source"):
        d.add(String(0, 0, f"출처: {spec['source']}", fontName=FONT, fontSize=7, fillColor=MUTED))
    return d


def markdown(md: str, demote: int = 0) -> list:
    """Gemini 리포트 마크다운 → flowable 목록. demote만큼 제목 단계를 낮춤 (# → h2 등)"""
    out: list = []
    lines = md.replace("\r", "").split("\n")
    i = 0
    while i < len(lines):
        line = lines[i].rstrip()
        s = line.strip()
        if s.startswith("```"):
            lang = s[3:].strip()
            block = []
            i += 1
            while i < len(lines) and not lines[i].strip().startswith("```"):
                block.append(lines[i])
                i += 1
            i += 1
            if lang == "chart":
                try:
                    d = chart(json.loads("\n".join(block)))
                    if d:
                        out += [Spacer(1, 4), d, Spacer(1, 6)]
                except (ValueError, TypeError):
                    pass
            continue
        if s.startswith("|"):
            rows = []
            while i < len(lines) and lines[i].strip().startswith("|"):
                cells = [c.strip() for c in lines[i].strip().strip("|").split("|")]
                if not all(re.fullmatch(r":?-{2,}:?", c) for c in cells if c):
                    rows.append(cells)
                i += 1
            if rows:
                out += [Spacer(1, 2), table(rows), Spacer(1, 6)]
            continue
        m = re.match(r"^(#{1,4})\s+(.*)", s)
        if m:
            level = min(3, len(m.group(1)) + demote)
            out.append(para(m.group(2), f"h{level}"))
        elif re.match(r"^[-*•]\s+", s):
            indent = (len(line) - len(line.lstrip())) // 2
            p = Paragraph(inline(re.sub(r"^[-*•]\s+", "", s)), S["bullet"], bulletText="•")
            p.style = ParagraphStyle("b", parent=S["bullet"], leftIndent=10 + indent * 10, bulletIndent=2 + indent * 10)
            out.append(p)
        elif re.match(r"^\d+[.)]\s+", s):
            n, rest = re.match(r"^(\d+)[.)]\s+(.*)", s).groups()
            out.append(Paragraph(inline(rest), S["bullet"], bulletText=f"{n}."))
        elif s in ("---", "***"):
            out.append(Spacer(1, 6))
        elif s:
            out.append(para(s))
        i += 1
    return out


def build(path: str, story: list, footer: str) -> None:
    def deco(canvas, doc):
        canvas.saveState()
        canvas.setFont(FONT, 7.5)
        canvas.setFillColor(MUTED)
        canvas.drawString(MARGIN, 9 * mm, footer)
        canvas.drawRightString(PAGE_W - MARGIN, 9 * mm, f"{doc.page}")
        canvas.restoreState()

    doc = SimpleDocTemplate(path, pagesize=A4, leftMargin=MARGIN, rightMargin=MARGIN, topMargin=14 * mm, bottomMargin=16 * mm,
                            title=footer, author="삐딱인베스팅")
    doc.build(story, onFirstPage=deco, onLaterPages=deco)


__all__ = ["S", "WIDTH", "UP", "DOWN", "MUTED", "para", "table", "markdown", "build", "PageBreak", "Spacer", "KeepTogether", "Paragraph"]
