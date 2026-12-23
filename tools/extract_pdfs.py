#!/usr/bin/env python3
"""从两本田英章 PDF 字帖中提取字形资源。

- 楷书 PDF：合并内嵌的 CFF 子集字体，还原成可用的 WOFF2 矢量字库。
- 行书 PDF：渲染第 22–31 页《最常用 1000 字》并逐格切图，生成 10 张字形图集。

用法：
    python tools/extract_pdfs.py
    python tools/extract_pdfs.py --skip-kai
    python tools/extract_pdfs.py --skip-xing

依赖见 tools/requirements.txt。人工校对过的行书 1000 格字表在
tools/xing_labels.json，切图网格中心在 tools/xing_grid.json。
"""
from __future__ import annotations

import argparse
import io
import json
import re
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
KAI_PDF_DEFAULT = ROOT / "田英章楷书7000常用字.pdf"
XING_PDF_DEFAULT = ROOT / "田英章行书字帖--快写技巧.pdf"
KAI_OUT_DEFAULT = ROOT / "assets" / "fonts" / "TianYingZhangKai.woff2"
XING_OUT_DEFAULT = ROOT / "assets" / "xing"

# 行书图集每页的裁切参数（200 dpi 渲染）
PAD_X = 6      # 左右各留 6 px，避开格线
PAD_Y = 8      # 上下各留 8 px，避开格线
INK_CUT = 112  # 灰度低于此值视为墨迹，用于寻找包围盒
MIN_AREA = 12  # 过滤纸面与虚线格的噪点


# ---------------------------------------------------------------------------
# 楷书：还原内嵌 CFF 字体
# ---------------------------------------------------------------------------
def _parse_tounicode(buf: bytes) -> dict[int, str]:
    s = buf.decode("latin1")
    mapping: dict[int, str] = {}
    for block in re.findall(r"beginbfchar(.*?)endbfchar", s, re.S):
        for src, dst in re.findall(r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", block):
            mapping[int(src, 16)] = "".join(
                chr(int(dst[i : i + 4], 16)) for i in range(0, len(dst), 4)
            )
    for block in re.findall(r"beginbfrange(.*?)endbfrange", s, re.S):
        for lo, hi, dst in re.findall(
            r"<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>", block
        ):
            lo_i, hi_i, dst_i = int(lo, 16), int(hi, 16), int(dst, 16)
            for code in range(lo_i, hi_i + 1):
                mapping[code] = chr(dst_i + code - lo_i)
    return mapping


def extract_kai(pdf_path: Path, woff2_path: Path) -> int:
    """合并 PDF 内嵌的字体子集，输出 WOFF2，返回字数。"""
    import pymupdf as fitz
    from fontTools.cffLib import CFFFontSet
    from fontTools.fontBuilder import FontBuilder
    from fontTools.misc.psCharStrings import T2CharString
    from fontTools.ttLib import TTFont

    if not pdf_path.exists():
        raise FileNotFoundError(f"找不到楷书 PDF：{pdf_path}")

    doc = fitz.open(pdf_path)
    fonts: dict[int, tuple] = {}
    for pno in range(len(doc)):
        for f in doc.get_page_fonts(pno, full=True):
            if f[1] != "n/a":  # 跳过 Type3（章节标题）
                fonts[f[0]] = f

    upm = 256  # 原字库 FontMatrix = 1/256
    entries: dict[str, tuple[int, str, float]] = {}
    cffs: dict[int, tuple] = {}

    for xref, _info in sorted(fonts.items()):
        _name, _ext, _typ, buf = doc.extract_font(xref)
        cff = CFFFontSet()
        cff.decompile(io.BytesIO(buf), None)
        cff.desubroutinize()
        top = cff[cff.fontNames[0]]
        cffs[xref] = (cff, top)
        code2name = {i: n for i, n in enumerate(top.Encoding) if n != ".notdef"}

        obj = doc.xref_object(xref, compressed=True)
        m = re.search(r"/ToUnicode (\d+) 0 R", obj)
        if not m:
            continue
        tounicode = _parse_tounicode(doc.xref_stream(int(m.group(1))))
        first = int(re.search(r"/FirstChar (\d+)", obj).group(1))
        mw = re.search(r"/Widths\s*\[([^\]]*)\]", obj)
        widths = [float(x) for x in mw.group(1).split()] if mw else []

        for code, uni in tounicode.items():
            uni = uni.strip()
            if not uni:
                continue
            if len(uni) != 1:
                raise ValueError(f"意外的多字符映射：{uni!r}")
            glyph_name = code2name.get(code)
            if not glyph_name:
                raise ValueError(f"code {code:#x} ({uni}) 找不到字形名")
            width = widths[code - first] if 0 <= code - first < len(widths) else 1000.0
            entries.setdefault(uni, (xref, glyph_name, width))

    chars = sorted(entries, key=ord)
    glyph_order = [".notdef"] + [f"uni{ord(c):04X}" for c in chars]
    cmap = {ord(c): f"uni{ord(c):04X}" for c in chars}
    char_strings: dict[str, T2CharString] = {}
    metrics: dict[str, tuple[int, int]] = {".notdef": (upm, 0)}

    notdef = next(iter(cffs.values()))[1].CharStrings[".notdef"]
    notdef.decompile()
    notdef.program = notdef.program[:]
    char_strings[".notdef"] = notdef

    for ch in chars:
        xref, glyph_name, width = entries[ch]
        _cff, top = cffs[xref]
        cs = top.CharStrings[glyph_name]
        gn = f"uni{ord(ch):04X}"
        # desubroutinize 之后每条 charstring 都自带展开后的指令，可以安全合并
        char_strings[gn] = T2CharString(
            program=list(cs.program), private=None, globalSubrs=None
        )
        metrics[gn] = (int(round(width * upm / 1000.0)), 0)

    fb = FontBuilder(upm, isTTF=False)
    fb.setupGlyphOrder(glyph_order)
    fb.setupCharacterMap(cmap)
    fb.setupCFF(
        "TianYingZhangKai",
        {"FullName": "TianYingZhangKai", "FamilyName": "TianYingZhangKai"},
        char_strings,
        {},
    )
    fb.setupHorizontalMetrics(metrics)
    fb.setupHorizontalHeader(ascent=205, descent=-56)
    fb.setupNameTable(
        {
            "familyName": "田英章楷书",
            "styleName": "Regular",
            "uniqueFontIdentifier": "TianYingZhangKai-Extracted-1.0",
            "fullName": "田英章楷书（PDF 提取）",
            "psName": "TianYingZhangKai",
            "version": "Version 1.0",
        }
    )
    fb.setupOS2(
        sTypoAscender=205,
        sTypoDescender=-56,
        usWinAscent=205,
        usWinDescent=56,
    )
    fb.setupPost()

    buf = io.BytesIO()
    fb.save(buf)
    buf.seek(0)
    font = TTFont(buf)
    font.flavor = "woff2"
    woff2_path.parent.mkdir(parents=True, exist_ok=True)
    font.save(woff2_path)
    font.close()
    print(f"[楷书] 合并 {len(chars)} 个字形 -> {woff2_path.relative_to(ROOT)}")
    return len(chars)


# ---------------------------------------------------------------------------
# 行书：扫描页逐格切图 -> 图集
# ---------------------------------------------------------------------------
def _cell_bounds(centers: list[float]) -> list[float]:
    dedup = sorted(centers)
    bounds = [dedup[0] - (dedup[1] - dedup[0]) / 2]
    bounds += [(a + b) / 2 for a, b in zip(dedup, dedup[1:])]
    bounds.append(dedup[-1] + (dedup[-1] - dedup[-2]) / 2)
    return bounds


def _normalize_cell(crop: np.ndarray, tile: int) -> Image.Image:
    import cv2

    mask = (crop < INK_CUT).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
    keep = np.zeros_like(mask)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] >= MIN_AREA:
            keep[labels == i] = 1
    ys, xs = np.where(keep > 0)
    if len(xs) == 0:
        raise ValueError("空白字格")

    pad = 4
    x0 = max(0, int(xs.min()) - pad)
    y0 = max(0, int(ys.min()) - pad)
    x1 = min(crop.shape[1] - 1, int(xs.max()) + pad)
    y1 = min(crop.shape[0] - 1, int(ys.max()) + pad)

    gray = crop[y0 : y1 + 1, x0 : x1 + 1].astype(np.float32)
    alpha = np.clip((140.0 - gray) / (140.0 - 70.0), 0, 1)
    near_ink = cv2.dilate(keep.astype(np.uint8), np.ones((3, 3), np.uint8))[
        y0 : y1 + 1, x0 : x1 + 1
    ]
    alpha *= near_ink

    h, w = alpha.shape
    target = tile - 20
    scale = min(target / w, target / h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    alpha_img = Image.fromarray((alpha * 255).astype(np.uint8), "L").resize(
        (nw, nh), Image.LANCZOS
    )
    ink = Image.new("RGBA", (nw, nh), (28, 25, 23, 255))
    ink.putalpha(alpha_img)
    tile_img = Image.new("RGBA", (tile, tile), (0, 0, 0, 0))
    tile_img.alpha_composite(ink, ((tile - nw) // 2, (tile - nh) // 2))
    return tile_img


def extract_xing(pdf_path: Path, out_dir: Path) -> int:
    """渲染扫描页并生成图集，返回图集页数。"""
    import cv2
    import pymupdf as fitz

    if not pdf_path.exists():
        raise FileNotFoundError(f"找不到行书 PDF：{pdf_path}")

    spec = json.loads((TOOLS / "xing_labels.json").read_text(encoding="utf-8"))
    grid = json.loads((TOOLS / "xing_grid.json").read_text(encoding="utf-8"))
    pages = spec["pages"]
    labels = spec["labels"]
    if len(labels) != len(pages) * 100:
        raise ValueError("xing_labels.json 应包含 每页 100 字 × 页数 个字")

    tile = int(grid["tile"])
    doc = fitz.open(pdf_path)
    out_dir.mkdir(parents=True, exist_ok=True)
    dpi = int(grid["base_dpi"])

    for p_index, page_no in enumerate(pages):
        page = doc[page_no - 1]
        pix = page.get_pixmap(dpi=dpi, colorspace=fitz.csGRAY)
        img = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
        c = grid["centers"][str(page_no)]
        cols, rows = c["cols"], c["rows"]
        xb, yb = _cell_bounds(cols), _cell_bounds(rows)
        atlas = Image.new("RGBA", (10 * tile, 10 * tile), (0, 0, 0, 0))

        for ri in range(10):
            for ci in range(10):
                x0 = int(round(xb[ci] + PAD_X))
                x1 = int(round(xb[ci + 1] - PAD_X))
                y0 = int(round(yb[ri] + PAD_Y))
                y1 = int(round(yb[ri + 1] - PAD_Y))
                crop = img[y0:y1, x0:x1]
                cell_img = _normalize_cell(crop, tile)
                atlas.alpha_composite(cell_img, (ci * tile, ri * tile))

        out_file = out_dir / f"atlas-{page_no}.webp"
        atlas.save(out_file, "WEBP", quality=88, method=6, lossless=False)
        ch = labels[p_index * 100]
        print(f"[行书] 第 {page_no} 页（起首字：{ch}）-> {out_file.relative_to(ROOT)}")

    doc.close()
    print(f"[行书] 共 {len(pages)} 张图集，每张 10×10 格，每格 {tile}px")
    return len(pages)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--kai-pdf", type=Path, default=KAI_PDF_DEFAULT)
    parser.add_argument("--xing-pdf", type=Path, default=XING_PDF_DEFAULT)
    parser.add_argument("--kai-out", type=Path, default=KAI_OUT_DEFAULT)
    parser.add_argument("--xing-out", type=Path, default=XING_OUT_DEFAULT)
    parser.add_argument("--skip-kai", action="store_true")
    parser.add_argument("--skip-xing", action="store_true")
    args = parser.parse_args()

    if not args.skip_kai:
        extract_kai(args.kai_pdf, args.kai_out)
    if not args.skip_xing:
        extract_xing(args.xing_pdf, args.xing_out)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
