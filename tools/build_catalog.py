#!/usr/bin/env python3
"""生成 data/catalog.js 与 data/catalog.json。

内置字库（默认展示）：
  * 田英章 · 楷书（矢量字体，来自《田英章楷书7000常用字》PDF 内嵌字库）
  * 荆霄鹏 · 行楷（扫描图集，来自《通用规范汉字7000字·行楷教学版》第 130–179 页）
可选：
  * 田英章 · 行书（扫描图集，来自《田英章行书字帖--快写技巧》第 22–31 页）；
    默认不在界面展示，构建时加 --with-xing 恢复

扩展字库：
  把字体文件放进 sources/fonts/，文件名写成「作家-字体.ttf」，
  例如「王羲之-行书.ttf」「颜真卿-楷书.otf」，然后重新运行本脚本。
  支持 .ttf / .otf / .woff / .woff2；构建时会转换为 WOFF2 并统计收字。

数据格式（version 2）：
  fonts[i]                一种字体/图集；位掩码的第 i 位表示该字体是否收录某字
  atlases[fontId]         扫描图集：cols × rows 格，逐页 WebP，labels[格位] = 字或 null
  entries[字] = [笔画数, 字体位掩码]

笔画数据来自 Unicode Unihan 的 kTotalStrokes。若本地没有缓存，
脚本会从 unicode.org 下载 Unihan.zip（可用 --unihan 指定本地文件）。

用法：
    python tools/build_catalog.py
"""
from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import re
import shutil
import sys
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
BUILD = TOOLS / "_build"
DATA = ROOT / "data"
ASSETS = ROOT / "assets"
SOURCES = ROOT / "sources"
UNIHAN_URL = "https://www.unicode.org/Public/UCD/latest/ucd/Unihan.zip"

KAI_FONT = ASSETS / "fonts" / "TianYingZhangKai.woff2"
KAI_COUNT = 6412
XING_PAGES = list(range(22, 32))
KAI_SOURCE = "田英章楷书7000常用字.pdf"
XING_SOURCE = "田英章行书字帖--快写技巧.pdf"
XINGKAI_SOURCE = "通用规范汉字7000字·行楷教学版（扫描页 130–179）"
XINGKAI_MANIFEST = TOOLS / "xingkai_manifest.json"

STYLE_KEYS = [
    ("楷", "kai"),
    ("行楷", "xingkai"),
    ("行", "xing"),
    ("草", "cao"),
    ("隶", "li"),
    ("篆", "zhuan"),
    ("魏", "wei"),
]

DEFAULT_WRITERS = {
    "田英章": {
        "title": "书法家",
        "bio": "本字库当前展示其楷书（行书字形数据保留在仓库中，可用 --with-xing 重新启用）。",
    },
    "荆霄鹏": {
        "title": "书法家",
        "bio": "本字库收录其行楷《通用规范汉字7000字·教学版》，覆盖一级字表 3,500 字与二级字表 3,000 字。",
    },
}


# ---------------------------------------------------------------------------
# 笔画数据
# ---------------------------------------------------------------------------
def load_strokes(unihan_arg: Path | None) -> dict[str, int]:
    candidates = [unihan_arg] if unihan_arg else []
    candidates += [TOOLS / "Unihan.zip", BUILD / "Unihan.zip"]
    zip_path = next((p for p in candidates if p and p.exists()), None)

    if zip_path is None:
        BUILD.mkdir(parents=True, exist_ok=True)
        zip_path = BUILD / "Unihan.zip"
        print("[笔画] 下载 Unihan.zip ...")
        with urllib.request.urlopen(UNIHAN_URL, timeout=60) as resp:
            zip_path.write_bytes(resp.read())

    strokes: dict[str, int] = {}
    with zipfile.ZipFile(zip_path) as zf:
        for raw in zf.open("Unihan_IRGSources.txt"):
            if not raw.startswith(b"U+"):
                continue
            parts = raw.decode("utf-8").strip().split("\t")
            if len(parts) >= 3 and parts[1] == "kTotalStrokes":
                try:
                    strokes[parts[0][2:]] = int(parts[2].split()[0])
                except ValueError:
                    pass
    print(f"[笔画] 载入 {len(strokes)} 个 Unihan 笔画条目")
    return strokes


# ---------------------------------------------------------------------------
# 字符集工具
# ---------------------------------------------------------------------------
def is_cjk(ch: str) -> bool:
    cp = ord(ch)
    return (
        0x3400 <= cp <= 0x4DBF
        or 0x4E00 <= cp <= 0x9FFF
        or 0xF900 <= cp <= 0xFAFF
        or 0x20000 <= cp <= 0x2EBEF
        or 0x30000 <= cp <= 0x323AF
        or cp == 0x3007
    )


def clean_chars(chars) -> set[str]:
    return {c for c in chars if len(c) == 1 and is_cjk(c)}


def cmap_chars_from_font(path: Path) -> set[str]:
    from fontTools.ttLib import TTFont

    font = TTFont(path, lazy=True)
    try:
        cmap = font.getBestCmap() or {}
        return clean_chars(chr(cp) for cp in cmap)
    finally:
        font.close()


# ---------------------------------------------------------------------------
# 扩展字体
# ---------------------------------------------------------------------------
def style_key(style: str) -> str:
    for needle, key in STYLE_KEYS:
        if needle in style:
            return key
    return "other"


def writer_id(name: str) -> str:
    if name == "田英章":
        return "tian-yingzhang"
    if name == "荆霄鹏":
        return "jing-xiaopeng"
    return "w-" + hashlib.md5(name.encode("utf-8")).hexdigest()[:6]


def load_extra_fonts(strokes: dict[str, int]):
    """扫描 sources/fonts，返回 (writers, fonts, coverage)。"""
    folder = SOURCES / "fonts"
    writers_meta = dict(DEFAULT_WRITERS)
    meta_file = SOURCES / "writers.json"
    if meta_file.exists():
        writers_meta.update(json.loads(meta_file.read_text(encoding="utf-8")))

    writers: list[dict] = []
    fonts: list[dict] = []
    coverage: dict[str, set[str]] = {}
    if not folder.exists():
        return writers, fonts, coverage

    out_dir = ASSETS / "fonts" / "extra"
    files = sorted(
        p
        for p in folder.iterdir()
        if p.is_file() and p.suffix.lower() in {".ttf", ".otf", ".woff", ".woff2"}
    )
    if files:
        out_dir.mkdir(parents=True, exist_ok=True)

    for path in files:
        stem = path.stem
        parts = re.split(r"[-_—]", stem, maxsplit=1)
        if len(parts) == 2 and parts[0].strip() and parts[1].strip():
            writer, style = parts[0].strip(), parts[1].strip()
        else:
            writer, style = "未分类", stem
        wid = writer_id(writer)

        if not any(w["id"] == wid for w in writers):
            meta = writers_meta.get(writer, {})
            writers.append(
                {
                    "id": wid,
                    "name": writer,
                    "title": meta.get("title", "字体作者"),
                    "bio": meta.get("bio", ""),
                }
            )

        fid = f"font-{len(fonts) + 1}"
        css_family = f"MoZiFont-{fid}"
        target = out_dir / f"{fid}.woff2"
        try:
            from fontTools.ttLib import TTFont

            font = TTFont(path)
            font.flavor = "woff2"
            font.save(target)
            font.close()
            file_rel = target.relative_to(ROOT).as_posix()
            fmt = "woff2"
        except Exception as exc:  # noqa: BLE001 - 转换失败时退回原文件
            print(f"[扩展] {path.name} 转 WOFF2 失败，直接拷贝原文件：{exc}")
            target = out_dir / f"{fid}{path.suffix.lower()}"
            shutil.copyfile(path, target)
            file_rel = target.relative_to(ROOT).as_posix()
            fmt = path.suffix.lower().lstrip(".")

        chars = cmap_chars_from_font(target)
        missing_strokes = sorted(c for c in chars if f"{ord(c):04X}" not in strokes)
        if missing_strokes:
            print(
                f"[扩展] {path.name} 有 {len(missing_strokes)} 个字缺少笔画数据，"
                "将在字库总览中排到最后"
            )
        fonts.append(
            {
                "id": fid,
                "writerId": wid,
                "writer": writer,
                "style": style,
                "styleKey": style_key(style),
                "kind": "font",
                "cssFamily": css_family,
                "file": file_rel,
                "format": fmt,
                "count": len(chars),
                "bytes": target.stat().st_size,
                "source": path.name,
                "note": f"由 sources/fonts/{path.name} 构建",
            }
        )
        coverage[fid] = chars
        print(f"[扩展] {writer} · {style}：{len(chars)} 字 -> {file_rel}")

    # 清理已不存在的扩展字体输出
    if out_dir.exists():
        keep = {Path(f["file"]).name for f in fonts}
        for old in out_dir.iterdir():
            if old.is_file() and old.name not in keep:
                old.unlink()
        if not any(out_dir.iterdir()):
            out_dir.rmdir()

    return writers, fonts, coverage


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def build_catalog(unihan_arg: Path | None, with_xing: bool = False) -> dict:
    strokes = load_strokes(unihan_arg)

    # 行书：默认不展示（数据与图集仍保留在仓库里，--with-xing 可重新启用）
    xing_labels: list[str] = []
    xing_pages: list[int] = []
    xing_chars: set[str] = set()
    xing_files: list[str] = []
    xing_file_bytes: list[int] = []
    if with_xing:
        label_spec = json.loads((TOOLS / "xing_labels.json").read_text(encoding="utf-8"))
        grid = json.loads((TOOLS / "xing_grid.json").read_text(encoding="utf-8"))
        xing_labels = label_spec["labels"]
        xing_pages = label_spec["pages"]
        if xing_pages != XING_PAGES or len(xing_labels) != 1000:
            raise ValueError("xing_labels.json 格式应为 10 页 × 100 格")
        xing_files = [f"assets/xing/atlas-{p}.webp" for p in xing_pages]
        for file in xing_files:
            if not (ROOT / file).exists():
                raise FileNotFoundError(f"缺少行书图集 {file}，请先运行 tools/extract_pdfs.py")
            xing_file_bytes.append((ROOT / file).stat().st_size)
        xing_chars = set(xing_labels)

    # 行楷：50 页 × 11 × 13 格，字符格与标题/空格由提取脚本给出
    if not XINGKAI_MANIFEST.exists():
        raise FileNotFoundError(
            f"缺少行楷清单 {XINGKAI_MANIFEST}，请先运行 tools/extract_xingkai.py"
        )
    xk = json.loads(XINGKAI_MANIFEST.read_text(encoding="utf-8"))
    xk_labels: list[str | None] = xk["labels"]
    xk_cols, xk_rows, xk_tile = int(xk["cols"]), int(xk["rows"]), int(xk["tile"])
    if len(xk_labels) != len(xk["pages"]) * xk_cols * xk_rows:
        raise ValueError("xingkai_manifest.json 的 labels 长度与页数 × 列 × 行不符")
    xk_file_bytes: list[int] = []
    for file in xk["files"]:
        if not (ROOT / file).exists():
            raise FileNotFoundError(f"缺少行楷图集 {file}，请先运行 tools/extract_xingkai.py")
        xk_file_bytes.append((ROOT / file).stat().st_size)
    xk_chars = {c for c in xk_labels if c}
    if len(xk_chars) != 6500:
        raise ValueError(f"行楷应有 6500 个不同汉字，实际 {len(xk_chars)}")

    # 楷书：从还原出的 WOFF2 读取 cmap
    kai_chars = cmap_chars_from_font(KAI_FONT)
    if len(kai_chars) != KAI_COUNT:
        print(f"[警告] 楷书字库收字 {len(kai_chars)}，与预期 {KAI_COUNT} 不一致")
    kai_bytes = KAI_FONT.stat().st_size
    xk_total_bytes = sum(xk_file_bytes)

    writers = [
        {"id": "tian-yingzhang", "name": "田英章", **DEFAULT_WRITERS["田英章"]},
        {"id": "jing-xiaopeng", "name": "荆霄鹏", **DEFAULT_WRITERS["荆霄鹏"]},
    ]
    fonts: list[dict] = [
        {
            "id": "tyz-kai",
            "writerId": "tian-yingzhang",
            "writer": "田英章",
            "style": "楷书",
            "styleKey": "kai",
            "kind": "font",
            "cssFamily": "MoZiFont-tyz-kai",
            "file": "assets/fonts/TianYingZhangKai.woff2",
            "format": "woff2",
            "count": len(kai_chars),
            "bytes": kai_bytes,
            "source": KAI_SOURCE,
            "note": "由楷书 PDF 内嵌的书写字体子集合并还原为矢量字库",
        },
    ]
    atlases: dict[str, dict] = {}
    coverage: dict[str, set[str]] = {"tyz-kai": kai_chars}

    if with_xing:
        fonts.append(
            {
                "id": "tyz-xing",
                "writerId": "tian-yingzhang",
                "writer": "田英章",
                "style": "行书",
                "styleKey": "xing",
                "kind": "atlas",
                "count": len(xing_chars),
                "cells": len(xing_labels),
                "bytes": sum(xing_file_bytes),
                "source": XING_SOURCE,
                "note": "扫描页《最常用1000字》逐格提取（原书第 22–31 页）",
            }
        )
        atlases["tyz-xing"] = {
            "pages": xing_pages,
            "files": xing_files,
            "fileBytes": xing_file_bytes,
            "totalBytes": sum(xing_file_bytes),
            "cols": 10,
            "rows": 10,
            "tile": int(grid["tile"]),
            "labels": xing_labels,
        }
        coverage["tyz-xing"] = xing_chars

    fonts.append(
        {
            "id": "jxp-xingkai",
            "writerId": "jing-xiaopeng",
            "writer": "荆霄鹏",
            "style": "行楷",
            "styleKey": "xingkai",
            "kind": "atlas",
            "count": len(xk_chars),
            "cells": len(xk_labels),
            "bytes": xk_total_bytes,
            "source": XINGKAI_SOURCE,
            "note": "《通用规范汉字7000字·行楷教学版》逐格提取：一级字表 3500 字 + 二级字表 3000 字",
        }
    )
    atlases["jxp-xingkai"] = {
        "pages": xk["pages"],
        "files": xk["files"],
        "fileBytes": xk_file_bytes,
        "totalBytes": xk_total_bytes,
        "cols": xk_cols,
        "rows": xk_rows,
        "tile": xk_tile,
        "labels": xk_labels,
        "stats": xk.get("stats", {}),
    }
    coverage["jxp-xingkai"] = xk_chars

    extra_writers, extra_fonts, extra_coverage = load_extra_fonts(strokes)
    existing_writer_ids = {w["id"] for w in writers}
    writers += [w for w in extra_writers if w["id"] not in existing_writer_ids]
    fonts += extra_fonts
    coverage.update(extra_coverage)

    # 字表并集；位掩码与 fonts 数组下标一一对应
    all_chars: set[str] = set()
    for chars in coverage.values():
        all_chars |= chars
    char_bits: dict[str, int] = {}
    for i, font in enumerate(fonts):
        bit = 1 << i
        for ch in coverage.get(font["id"], ()):
            char_bits[ch] = char_bits.get(ch, 0) | bit

    entries: dict[str, list[int]] = {}
    missing_stroke: list[str] = []
    for ch in sorted(all_chars):
        stroke = strokes.get(f"{ord(ch):04X}")
        if stroke is None:
            missing_stroke.append(ch)
            stroke = 0
        entries[ch] = [stroke, char_bits.get(ch, 0)]

    catalog = {
        "version": 2,
        "generated": dt.date.today().isoformat(),
        "totalBytes": sum(f.get("bytes", 0) for f in fonts),
        "writers": writers,
        "fonts": fonts,
        "atlases": atlases,
        "entries": entries,
    }

    DATA.mkdir(parents=True, exist_ok=True)
    js = "/* 由 tools/build_catalog.py 自动生成，请勿手改 */\nwindow.MOZI_CATALOG = "
    js += json.dumps(catalog, ensure_ascii=False, separators=(",", ":")) + ";\n"
    (DATA / "catalog.js").write_text(js, encoding="utf-8")
    (DATA / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )

    parts = [f"楷书 {len(kai_chars)}"]
    if with_xing:
        parts.append(f"行书 {len(xing_chars)}")
    parts.append(f"行楷 {len(xk_chars)}")
    print(
        f"[目录] 共 {len(entries)} 个不同汉字（{' / '.join(parts)}，展示 {len(fonts)} 种字体，"
        f"资源合计 {catalog['totalBytes'] / 1048576:.2f} MB）"
    )
    if missing_stroke:
        print(f"[目录] 缺笔画 {len(missing_stroke)} 字：{''.join(missing_stroke[:30])}")
    print("[目录] 已写出 data/catalog.js 与 data/catalog.json（version 2）")
    return catalog


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--unihan", type=Path, default=None, help="本地 Unihan.zip 路径")
    parser.add_argument(
        "--with-xing",
        action="store_true",
        help="同时展示田英章行书（默认只展示田英章楷书与荆霄鹏行楷）",
    )
    args = parser.parse_args()
    build_catalog(args.unihan, with_xing=args.with_xing)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
