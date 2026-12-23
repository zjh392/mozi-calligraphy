#!/usr/bin/env python3
"""校验字库目录、字体、图集与页面引用是否一致。

用法：
    python tools/verify.py
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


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

    fonts = catalog["fonts"]
    entries = catalog["entries"]
    xing = catalog["xing"]
    labels = xing["labels"]

    # 基础数量
    if len(labels) != 1000:
        fail(f"行书字表应为 1000 格，实际 {len(labels)}")
    if len(set(labels)) != 986:
        fail(f"行书不同汉字应为 986，实际 {len(set(labels))}")
    if len(entries) != 6425:
        fail(f"字表并集应为 6425，实际 {len(entries)}")

    # 字体文件与 cmap
    for i, font in enumerate(fonts):
        if font["kind"] == "font":
            path = ROOT / font["file"]
            if not path.exists():
                fail(f"缺少字体文件 {font['file']}")
            tt = TTFont(path, lazy=True)
            cmap = tt.getBestCmap() or {}
            tt.close()
            covered = {chr(cp) for cp in cmap}
            actual = sum(1 for e in entries.values() if e[1] & (1 << i))
            if actual != font["count"] or len(covered) != font["count"]:
                fail(f"字体 {font['id']} 收字数不一致（目录 {font['count']} / cmap {len(covered)} / 条目 {actual}）")
            for ch in covered:
                if ch not in entries or not (entries[ch][1] & (1 << i)):
                    fail(f"字体 {font['id']} 的 {ch} 未写入目录")
        elif font["kind"] == "atlas":
            for file in xing["files"]:
                path = ROOT / file
                if not path.exists():
                    fail(f"缺少图集 {file}")
                with Image.open(path) as im:
                    if im.size != (xing["tile"] * 10, xing["tile"] * 10):
                        fail(f"图集 {file} 尺寸异常：{im.size}")
            actual = sum(1 for e in entries.values() if e[1] & (1 << i))
            if actual != font["count"]:
                fail(f"图集 {font['id']} 收字数不一致")

    # 条目字段
    if any(e[0] <= 0 for e in entries.values()):
        fail("存在没有笔画数的条目")
    if max(e[0] for e in entries.values()) != 22:
        fail("最大笔画数应为 22")
    for ch, (strokes, mask, cell) in entries.items():
        if len(ch) != 1:
            fail(f"条目的字不是单字符：{ch!r}")
        if mask & 2:
            if cell < 0 or cell >= 1000 or labels[cell] != ch:
                fail(f"{ch} 的行书格位 {cell} 与字表不符")
        elif cell != -1:
            fail(f"{ch} 没有行书字形却带格位 {cell}")

    # 重见字写法
    variants = catalog.get("xingVariants", {})
    if len(variants) != 13:
        fail(f"行书重见字应为 13 个，实际 {len(variants)}")
    for ch, cells in variants.items():
        if len(cells) < 2 or any(labels[c] != ch for c in cells):
            fail(f"{ch} 的重见字格位有误：{cells}")
    if sum(len(c) - 1 for c in variants.values()) != 1000 - 986:
        fail("重见字额外格位数量不一致")

    # 页面引用
    html = (ROOT / "index.html").read_text(encoding="utf-8")
    for ref in re.findall(r'(?:src|href)="((?:assets|data)/[^"]+)"', html):
        if not (ROOT / ref).exists():
            fail(f"index.html 引用了不存在的文件：{ref}")

    print("[PASS] 目录、字体、图集与页面引用全部一致")
    print(f"       字体 {len(fonts)} 种 · 汉字 {len(entries)} 个 · 行书 {len(labels)} 格 / {len(set(labels))} 字")


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
