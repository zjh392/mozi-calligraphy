#!/usr/bin/env python3
"""从《通用规范汉字7000字·行楷教学版》扫描页提取「荆霄鹏 · 行楷」字库。

输入：50 张扫描页（默认在当前目录匹配 `微信图片_*_{page}_35.jpg`，page=130..179）。
  * 130–156：一级字表 3,500 字
  * 157–179：二级字表 3,000 字
  * 180：作品欣赏（不使用）
字表顺序取自《通用规范汉字表》一级、二级字表（tools/level1.txt、level2.txt）。

处理流程：
  1. 用蓝色网格线的投影方差估计每页倾斜角，旋转校正；
  2. 由 11 列的网格线覆盖率拟合列边界，由水平线覆盖率链推出每个字行；
  3. 逐格判断：青色填充格为「N画」标题，有墨迹的为字，其余为空；
  4. 按阅读顺序把 3,500 + 3,000 个字与官方字表一一对应；
  5. 逐格裁切、去蓝线/虚线格、归一化为 128px 透明底字形，按页拼成
     11×13 的 WebP 图集，并写出 tools/xingkai_manifest.json。

用法：
    python tools/extract_xingkai.py
    python tools/extract_xingkai.py --images-dir "D:/path/to/scans" --pattern "*_{page}_35.jpg"

依赖：opencv-python-headless、numpy、scipy、pillow。
"""
from __future__ import annotations

import argparse
import glob
import json
import sys
from pathlib import Path

import cv2
import numpy as np
from PIL import Image
from scipy.signal import find_peaks

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
OUT_DEFAULT = ROOT / "assets" / "xingkai"
MANIFEST_DEFAULT = TOOLS / "xingkai_manifest.json"

LEVEL1_PAGES = list(range(130, 157))  # 27 页，一级字表 3,500 字
LEVEL2_PAGES = list(range(157, 180))  # 23 页，二级字表 3,000 字
PAGES = LEVEL1_PAGES + LEVEL2_PAGES
COLS, ROWS = 11, 13
TILE = 128
DEFAULT_QUALITY = 82
DEFAULT_ALPHA_QUALITY = 75  # 4:2:0 下 alpha 75 肉眼无损，体积约为 100 的 3/4；method 4 比 method 6 快 40 倍

# 个别扫描页的版式修正
#   169：扫描件下边缘裁掉了最后一行字符的底线，补一个虚拟下边界保留第 13 行
#   179：末页整体偏淡，水平网格线覆盖率阈值需放宽，否则会漏掉首尾字行
ROW_COVERAGE_OVERRIDE = {179: 0.55}
APPEND_BOTTOM_EDGE = {169}


# ---------------------------------------------------------------------------
# 图像读取与倾斜校正
# ---------------------------------------------------------------------------
def find_image(images_dir: Path, pattern: str, page: int) -> Path:
    matches = sorted(glob.glob(str(images_dir / pattern.format(page=page))))
    if not matches:
        raise FileNotFoundError(
            f"找不到第 {page} 页扫描图（匹配 {pattern.format(page=page)}，目录 {images_dir}）"
        )
    return Path(matches[0])


def imread_unicode(path: Path) -> np.ndarray:
    data = np.fromfile(str(path), dtype=np.uint8)
    img = cv2.imdecode(data, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError(f"无法读取图片：{path}")
    return img


def _blueness(img: np.ndarray) -> np.ndarray:
    b = img[:, :, 0].astype(np.float32)
    g = img[:, :, 1].astype(np.float32)
    r = img[:, :, 2].astype(np.float32)
    return np.clip((b + g) / 2 - r, 0, 80)


def _skew_score(blue: np.ndarray, angle: float) -> float:
    h, w = blue.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    rot = cv2.warpAffine(blue, m, (w, h), flags=cv2.INTER_LINEAR, borderValue=0)
    rp = rot[:, int(w * 0.12) : int(w * 0.88)].mean(axis=1)
    cp = rot[int(h * 0.12) : int(h * 0.88), :].mean(axis=0)
    return float(rp.var() + cp.var())


def estimate_skew_angle(img: np.ndarray) -> float:
    small = cv2.resize(img, None, fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    blue = _blueness(small)
    best_score, best_angle = -1.0, 0.0
    for angle in np.arange(-4.0, 4.01, 0.2):
        score = _skew_score(blue, angle)
        if score > best_score:
            best_score, best_angle = score, float(angle)
    for angle in np.arange(best_angle - 0.2, best_angle + 0.21, 0.05):
        score = _skew_score(blue, angle)
        if score > best_score:
            best_score, best_angle = score, float(angle)
    return round(best_angle, 2)


def deskew(img: np.ndarray, angle: float) -> np.ndarray:
    if abs(angle) < 0.01:
        return img
    h, w = img.shape[:2]
    m = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    return cv2.warpAffine(
        img,
        m,
        (w, h),
        flags=cv2.INTER_CUBIC,
        borderMode=cv2.BORDER_CONSTANT,
        borderValue=(250, 250, 250),
    )


# ---------------------------------------------------------------------------
# 网格检测
# ---------------------------------------------------------------------------
def detect_columns(blue: np.ndarray) -> tuple[float, float, float]:
    """拟合 11 列的 12 条竖线：x0, 间距 s，以及评分。"""
    h, w = blue.shape[:2]
    y0, y1 = int(h * 0.12), int(h * 0.86)
    coverage = (blue[y0:y1, :] > 12).mean(axis=0)
    coverage = np.convolve(coverage, np.ones(3) / 3, mode="same")

    best_score, best_x0, best_s = -1.0, 0.0, 72.0
    for x0 in np.arange(80, 280, 0.5):
        for s in np.arange(68, 76, 0.1):
            xs = np.round(x0 + np.arange(COLS + 1) * s).astype(int)
            ms = np.round(x0 + (np.arange(COLS) + 0.5) * s).astype(int)
            if xs[-1] >= w - 5:
                continue
            score = coverage[xs].sum() - 0.45 * coverage[ms].sum()
            if score > best_score:
                best_score, best_x0, best_s = float(score), float(x0), float(s)
    if best_x0 == 0.0:
        raise ValueError("列网格拟合失败")
    return best_x0, best_s, best_score


def detect_rows(blue: np.ndarray, x0: float, s: float, page: int) -> list[int]:
    h = blue.shape[0]
    xa, xb = int(round(x0 + 6)), int(round(x0 + COLS * s - 6))
    coverage = (blue[:, xa:xb] > 12).mean(axis=1)
    coverage = np.convolve(coverage, np.ones(3) / 3, mode="same")
    peaks, _ = find_peaks(coverage, height=0.4, distance=22, prominence=0.1)

    threshold = ROW_COVERAGE_OVERRIDE.get(page, 0.80)
    candidates = [
        (int(p), float(coverage[p]))
        for p in peaks
        if coverage[p] >= threshold and 50 < p < h - 2
    ]
    if not candidates:
        raise ValueError(f"第 {page} 页未找到水平网格线")

    # 动态规划：在间距 55–112 px 的候选线中找一条最长的连续链
    m = len(candidates)
    dp = [-1e9] * m
    prev = [-1] * m
    for i, (y, cov) in enumerate(candidates):
        dp[i] = cov
        for j in range(i):
            gap = y - candidates[j][0]
            if 55 <= gap <= 112 and dp[j] + cov > dp[i]:
                dp[i] = dp[j] + cov
                prev[i] = j

    ends = [i for i in range(m) if candidates[i][0] > h - 230]
    end = max(ends, key=lambda i: dp[i]) if ends else m - 1
    chain = []
    while end != -1:
        chain.append(candidates[end][0])
        end = prev[end]
    chain.reverse()

    if page in APPEND_BOTTOM_EDGE:
        chain.append(h)
    return chain


def classify_cells(
    img: np.ndarray,
    blue: np.ndarray,
    gray: np.ndarray,
    x0: float,
    s: float,
    bounds: list[int],
) -> list[list[str]]:
    """返回每一行、每一列的类型：header / char / empty。"""
    rows: list[list[str]] = []
    for ri in range(len(bounds) - 1):
        ya, yb = bounds[ri], bounds[ri + 1]
        cells: list[str] = []
        for ci in range(COLS):
            xa = int(round(x0 + ci * s))
            xb = int(round(x0 + (ci + 1) * s))
            y0, y1 = ya + 10, yb - 10
            x0c, x1c = xa + 10, xb - 10
            cell_blue = blue[y0:y1, x0c:x1c]
            cell_gray = gray[y0:y1, x0c:x1c]
            cyan_ratio = float((cell_blue > 25).mean())
            ink_ratio = float((cell_gray < 150).mean())
            if cyan_ratio > 0.5:
                cells.append("header")
            elif ink_ratio > 0.015:
                cells.append("char")
            else:
                cells.append("empty")
        rows.append(cells)
    return rows


# ---------------------------------------------------------------------------
# 字形裁切与归一化
# ---------------------------------------------------------------------------
def normalize_glyph(
    img: np.ndarray,
    blue: np.ndarray,
    gray: np.ndarray,
    x0: float,
    s: float,
    bounds: list[int],
    ri: int,
    ci: int,
    tile: int,
) -> Image.Image:
    ya, yb = bounds[ri], bounds[ri + 1]
    xa = int(round(x0 + ci * s))
    xb = int(round(x0 + (ci + 1) * s))
    # 字格外留 7px，去掉边框线与青色格子
    mx, my = 7, 7
    crop = img[ya + my : yb - my, xa + mx : xb - mx]
    crop_blue = blue[ya + my : yb - my, xa + mx : xb - mx]
    crop_gray = gray[ya + my : yb - my, xa + mx : xb - mx]

    # 墨迹：深色且不偏蓝；过滤虚线格 / 纸面噪点
    mask = ((crop_gray < 130) & (crop_blue < 20)).astype(np.uint8)
    n, labels, stats, _ = cv2.connectedComponentsWithStats(mask, 8)
    keep = np.zeros_like(mask)
    for i in range(1, n):
        if stats[i, cv2.CC_STAT_AREA] >= 8:
            keep[labels == i] = 1

    ys, xs = np.where(keep > 0)
    if len(xs) == 0:
        raise ValueError("字格中没有墨迹")

    pad = 3
    x_a = max(0, int(xs.min()) - pad)
    y_a = max(0, int(ys.min()) - pad)
    x_b = min(crop.shape[1] - 1, int(xs.max()) + pad)
    y_b = min(crop.shape[0] - 1, int(ys.max()) + pad)

    g = crop_gray[y_a : y_b + 1, x_a : x_b + 1].astype(np.float32)
    alpha = np.clip((160.0 - g) / (160.0 - 80.0), 0, 1)
    near_ink = cv2.dilate(keep.astype(np.uint8), np.ones((3, 3), np.uint8))[
        y_a : y_b + 1, x_a : x_b + 1
    ]
    alpha *= near_ink

    h, w = alpha.shape
    target = tile - 18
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


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def run(args: argparse.Namespace) -> None:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8", line_buffering=True)
    images_dir = Path(args.images_dir).resolve()
    out_dir = Path(args.out_dir).resolve()
    manifest_path = Path(args.manifest).resolve()

    level1 = (TOOLS / "level1.txt").read_text(encoding="utf-8").split()
    level2 = (TOOLS / "level2.txt").read_text(encoding="utf-8").split()
    if len(level1) != 3500 or len(level2) != 3000:
        raise ValueError("字表文件行数异常：应为一级 3500、二级 3000")

    queues = {1: list(level1), 2: list(level2)}
    cursor = {1: 0, 2: 0}
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest_labels: list[str | None] = []
    files: list[str] = []
    page_rows: dict[int, int] = {}
    header_count = {1: 0, 2: 0}
    empty_count = 0

    for page in PAGES:
        level = 1 if page in LEVEL1_PAGES else 2
        path = find_image(images_dir, args.pattern, page)
        raw = imread_unicode(path)
        angle = estimate_skew_angle(raw)
        img = deskew(raw, angle)
        h, w = img.shape[:2]
        img_f = img.astype(np.float32)
        blue = _blueness(img)
        gray = img_f.mean(axis=2)

        x0, s, _score = detect_columns(blue)
        bounds = detect_rows(blue, x0, s, page)
        kinds = classify_cells(img, blue, gray, x0, s, bounds)
        page_rows[page] = len(kinds)

        atlas = Image.new("RGBA", (COLS * args.tile, ROWS * args.tile), (0, 0, 0, 0))

        for ri in range(ROWS):
            for ci in range(COLS):
                kind = kinds[ri][ci] if ri < len(kinds) else None
                if kind == "char":
                    seq = queues[level]
                    idx = cursor[level]
                    if idx >= len(seq):
                        raise ValueError(f"第 {page} 页第 {ri + 1} 行第 {ci + 1} 列超出字表长度")
                    ch = seq[idx]
                    cursor[level] += 1
                    glyph = normalize_glyph(
                        img, blue, gray, x0, s, bounds, ri, ci, args.tile
                    )
                    atlas.alpha_composite(glyph, (ci * args.tile, ri * args.tile))
                    manifest_labels.append(ch)
                elif kind == "header":
                    manifest_labels.append(None)
                    header_count[level] += 1
                else:
                    manifest_labels.append(None)
                    if kind == "empty":
                        empty_count += 1

        file_rel = f"assets/xingkai/atlas-{page}.webp"
        atlas.save(
            out_dir / f"atlas-{page}.webp",
            "WEBP",
            quality=args.quality,
            method=4,
            alpha_quality=args.alpha_quality,
        )
        files.append(file_rel)
        print(
            f"[行楷] 第 {page} 页  倾斜 {angle:+.2f}°  x0={x0:.1f} s={s:.1f}  "
            f"字行 {len(kinds)}  本页已收 {cursor[level]} 字"
        )

    if cursor[1] != len(level1) or cursor[2] != len(level2):
        raise ValueError(
            f"字表未完全对齐：一级 {cursor[1]}/{len(level1)}，二级 {cursor[2]}/{len(level2)}"
        )
    expected_headers = {1: 24, 2: 26}
    if header_count != expected_headers:
        raise ValueError(f"标题格数量异常：{header_count}，预期 {expected_headers}")

    labels = manifest_labels
    if len(labels) != len(PAGES) * COLS * ROWS:
        raise ValueError("图集标签长度与 50 页 × 11 × 13 不符")
    unique_chars = {c for c in labels if c is not None}
    if len(unique_chars) != 6500:
        raise ValueError(f"行楷不同汉字应为 6500，实际 {len(unique_chars)}")

    manifest = {
        "fontId": "jxp-xingkai",
        "pages": PAGES,
        "cols": COLS,
        "rows": ROWS,
        "tile": args.tile,
        "files": files,
        "labels": labels,
        "stats": {
            "charCells": sum(1 for c in labels if c is not None),
            "uniqueChars": len(unique_chars),
            "headers": sum(header_count.values()),
            "emptyCells": empty_count,
            "level1": len(level1),
            "level2": len(level2),
        },
    }
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )
    print(
        f"[行楷] 完成：{len(unique_chars)} 个不同汉字，{sum(header_count.values())} 个笔画标题格，"
        f"{empty_count} 个空格；{len(files)} 张 {COLS}×{ROWS} 图集"
    )
    print(f"[行楷] 清单 -> tools/{manifest_path.name}" if manifest_path.parent == TOOLS else f"[行楷] 清单 -> {manifest_path}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--images-dir", default=str(ROOT), help="扫描图所在目录（默认项目根目录）")
    parser.add_argument("--pattern", default="微信图片_*_{page}_35.jpg", help="扫描图文件名模式")
    parser.add_argument("--out-dir", default=str(OUT_DEFAULT), help="图集输出目录")
    parser.add_argument("--manifest", default=str(MANIFEST_DEFAULT), help="清单输出路径")
    parser.add_argument("--tile", type=int, default=TILE, help="图格边长（默认 128）")
    parser.add_argument("--quality", type=int, default=DEFAULT_QUALITY, help="WebP 质量（默认 82）")
    parser.add_argument(
        "--alpha-quality",
        type=int,
        default=DEFAULT_ALPHA_QUALITY,
        help="WebP alpha 质量（默认 75）",
    )
    args = parser.parse_args()
    run(args)


if __name__ == "__main__":
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    main()
