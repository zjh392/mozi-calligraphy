#!/usr/bin/env python3
"""校验字库目录（version 2）、字体、图集、行楷清单与页面引用是否一致。

用法：
    python tools/verify.py
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"

BUILTIN = {
    "tyz-kai": {"kind": "font", "count": 6412},
    "tyz-xing": {"kind": "atlas", "count": 986, "cells": 1000},
    "jxp-xingkai": {"kind": "atlas", "count": 6500, "cells": 7150},
}
BASE_UNION = 6876


def fail(message: str) -> None:
    print(f"[FAIL] {message}")
    raise SystemExit(1)


def main() -> None:
    from fontTools.ttLib import TTFont
    from PIL import Image

    js_path = ROOT / "data" / "catalog.js"
    json_path = ROOT / "data" / "catalog.json"
    if not js_path.exists() or not json_path.exists():
        fail("缺少 data/catalog.js 或 data/catalog.json，请先运行 tools/build_catalog.py")

    catalog = json.loads(json_path.read_text(encoding="utf-8"))
    js = js_path.read_text(encoding="utf-8")
    prefix = "window.MOZI_CATALOG = "
    if not js.startswith("/*"):
        fail("catalog.js 缺少生成说明注释头")
    payload = js[js.index(prefix) + len(prefix) :].strip().rstrip(";")
    if json.loads(payload) != catalog:
        fail("catalog.js 与 catalog.json 内容不一致")
    if catalog.get("version") != 2:
        fail(f"目录版本应为 2，实际 {catalog.get('version')}")

    fonts = catalog["fonts"]
    entries = catalog["entries"]
    atlases = catalog.get("atlases", {})
    font_by_id = {f["id"]: (i, f) for i, f in enumerate(fonts)}

    for fid, expected in BUILTIN.items():
        if fid not in font_by_id:
            fail(f"缺少内置字体 {fid}")
        _, font = font_by_id[fid]
        if font["kind"] != expected["kind"] or font["count"] != expected["count"]:
            fail(f"字体 {fid} 元数据不符：{font}")
        if "cells" in expected and font.get("cells") != expected["cells"]:
            fail(f"字体 {fid} 格数应为 {expected['cells']}，实际 {font.get('cells')}")

    # 每种字体：文件、收字数、位掩码一致性
    for i, font in enumerate(fonts):
        bit = 1 << i
        actual = sum(1 for value in entries.values() if value[1] & bit)
        if actual != font["count"]:
            fail(f"字体 {font['id']} 收字数不一致（元数据 {font['count']} / 条目 {actual}）")
        if font["kind"] == "font":
            path = ROOT / font["file"]
            if not path.exists():
                fail(f"缺少字体文件 {font['file']}")
            tt = TTFont(path, lazy=True)
            cmap = tt.getBestCmap() or {}
            tt.close()
            covered = {chr(cp) for cp in cmap}
            if len(covered) != font["count"]:
                fail(f"字体 {font['id']} cmap 收字 {len(covered)} 与目录 {font['count']} 不一致")
            for ch in covered:
                if ch not in entries or not (entries[ch][1] & bit):
                    fail(f"字体 {font['id']} 的 {ch} 未写入目录")
        elif font["kind"] == "atlas":
            cfg = atlases.get(font["id"])
            if not cfg:
                fail(f"缺少图集配置 atlases.{font['id']}")
            cols, rows, tile = cfg["cols"], cfg["rows"], cfg["tile"]
            labels = cfg["labels"]
            if len(labels) != len(cfg["pages"]) * cols * rows:
                fail(f"{font['id']} labels 长度与 页数×列×行 不符")
            if len(labels) != font["cells"]:
                fail(f"{font['id']} cells 与 labels 长度不符")
            if len(cfg["files"]) != len(cfg["pages"]):
                fail(f"{font['id']} 图集文件数应与页数一致")
            chars = {c for c in labels if c}
            if len(chars) != font["count"]:
                fail(f"{font['id']} 不同汉字数应为 {font['count']}，实际 {len(chars)}")
            for ch in chars:
                if ch not in entries or not (entries[ch][1] & bit):
                    fail(f"{font['id']} 的 {ch} 未写入目录条目")
            for file in cfg["files"]:
                path = ROOT / file
                if not path.exists():
                    fail(f"缺少图集 {file}")
                with Image.open(path) as im:
                    if im.size != (cols * tile, rows * tile):
                        fail(f"图集 {file} 尺寸 {im.size} 应为 {(cols * tile, rows * tile)}")
        else:
            fail(f"未知字体类型：{font['kind']}")

    # 条目字段
    if len(entries) < BASE_UNION:
        fail(f"汉字并集至少应有 {BASE_UNION} 个，实际 {len(entries)}")
    if any(len(v) != 2 for v in entries.values()):
        fail("entries 每项应为 [笔画数, 位掩码]")
    if any(v[0] <= 0 or v[1] <= 0 for v in entries.values()):
        fail("存在没有笔画数或没有任何字体收录的条目")
    if max(v[0] for v in entries.values()) != 36:
        fail("最大笔画数应为 36（行楷收有 36 画字）")

    # 田英章行书：1000 格 / 986 个不同汉字，重见字 13 个（14 个重复格）
    xing = atlases.get("tyz-xing", {})
    xing_labels = xing.get("labels", [])
    if len(xing_labels) != 1000 or len(set(xing_labels)) != 986:
        fail("行书字表应为 1000 格 / 986 个不同汉字")
    from collections import Counter

    dup_chars = [c for c, n in Counter(xing_labels).items() if n > 1]
    if len(dup_chars) != 13 or sum(Counter(xing_labels)[c] - 1 for c in dup_chars) != 14:
        fail("行书重见字应为 13 个不同字 / 14 个重复格")

    # 荆霄鹏行楷：与官方一、二级字表逐字、按页对齐
    xk = atlases.get("jxp-xingkai", {})
    xk_pages = xk.get("pages", [])
    xk_cols, xk_rows = xk.get("cols"), xk.get("rows")
    xk_labels = xk.get("labels", [])
    if xk_pages != list(range(130, 180)) or xk_cols != 11 or xk_rows != 13:
        fail("行楷应为第 130–179 页，11 列 × 13 行")
    if len(xk_labels) != 50 * 11 * 13:
        fail("行楷 labels 长度应为 7150")
    per_page = xk_cols * xk_rows

    def page_chars(page: int) -> list[str]:
        start = (page - 130) * per_page
        return [c for c in xk_labels[start : start + per_page] if c]

    level1 = (TOOLS / "level1.txt").read_text(encoding="utf-8").split()
    level2 = (TOOLS / "level2.txt").read_text(encoding="utf-8").split()
    if len(level1) != 3500 or len(level2) != 3000:
        fail("tools/level1.txt / level2.txt 行数应为 3500 / 3000")
    got1 = [c for page in range(130, 157) for c in page_chars(page)]
    got2 = [c for page in range(157, 180) for c in page_chars(page)]
    if got1 != level1:
        fail("行楷第 130–156 页与一级字表顺序不一致")
    if got2 != level2:
        fail("行楷第 157–179 页与二级字表顺序不一致")
    stats = xk.get("stats", {})
    if stats.get("charCells") != 6500 or stats.get("headers") != 50 or stats.get("emptyCells") != 17:
        fail("行楷清单统计应为 6500 字 / 50 个标题格 / 17 个空格")
    if sum(1 for c in xk_labels if c) != 6500 or len(xk_labels) != 7150:
        fail("行楷 labels 应为 6500 个字 + 650 个空位（标题、空格与不足 13 行的留空）")

    # 页面引用
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    for ref in re.findall(r'(?:src|href)="((?:assets|data)/[^"]+)"', html):
        if not (ROOT / ref.split("?", 1)[0]).exists():
            fail(f"index.html 引用了不存在的文件：{ref}")
    for sel in ("statFonts", "statChars", "statXingkai", "aboutXingkai"):
        if f'id="{sel}"' not in html:
            fail(f"index.html 缺少 #{sel} 占位")

    print("[PASS] 目录、楷书字体、行书图集、行楷图集、官方字表与页面引用全部一致")
    print(
        f"       字体 {len(fonts)} 种 · 汉字 {len(entries)} 个 · 楷书 6412 / 行书 986（1000 格） / 行楷 6500（50 页）"
    )


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
