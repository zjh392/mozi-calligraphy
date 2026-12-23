# 墨字帖 · 田英章书法字库

把 PDF 字帖变成随手可查的静态字库：**输入一段文字，看它在楷书、行书里的落笔模样；或者留空，按笔画翻遍每一个字。** 支持按作家、字体与笔画筛选，是一个不需要后端、不需要联网、可以直接双击打开的小应用。

**在线体验：<https://zjh392.github.io/mozi-calligraphy/>**

![墨字帖首页](docs/screenshot.webp)

| 输入文字 · 字帖预览 | 留空 · 按笔画浏览 |
| --- | --- |
| ![字帖预览](docs/screenshot-preview.webp) | ![行书字库总览](docs/screenshot-browse.webp) |

---

## 这个文件夹里实际有什么？

这是构建前必须先说明的一件事：**这个文件夹里没有 `.ttf` / `.otf` 字体文件，也没有多位作家**，只有两本田英章先生的 PDF 字帖。因此本项目没有假装扫描一堆现成字体，而是直接把这两本 PDF 变成了可用的字库：

| 书体 | 来源 PDF | 提取方式 | 收录规模 |
| --- | --- | --- | --- |
| 楷书 | `田英章楷书7000常用字.pdf`（34 页） | PDF 内嵌了按 254 字切分的 CFF 字体子集，逐字对齐 Unicode 后合并、还原为矢量字体 | **6,412** 个不同字形 → `assets/fonts/TianYingZhangKai.woff2`（约 1.3 MB） |
| 行书 | `田英章行书字帖--快写技巧.pdf`（46 页，纯扫描件） | 取原书第 22–31 页《最常用1000字》的 10 个 10×10 字格，逐格裁切、去底、归一化，拼成 10 张字形图集 | **1,000 格 / 986 个不同汉字** → `assets/xing/atlas-22.webp` … `atlas-31.webp`（约 2.6 MB） |

- 两种字体的并集共 **6,425 个不同汉字**。
- 楷书 PDF 标题虽写「7000 常用字」，但其内嵌字体子集实际只有 **6,412** 个不重复字形；行书字表里有 13 个字是楷书 PDF 未收录的（系、娟、治、类、况、消、状、尔、氣、言、春、沿、饭），此时界面会在楷书一栏显示「未收录」提示。
- 行书只覆盖《最常用1000字》，输入其他汉字时行书一栏同样会明确列出未收录的字，而不是悄悄用系统字体冒充。
- 行书有 13 个重见字／异形写法（如「地」出现 3 次），全部保留；点开单字详情可以看到同一字的不同写法。
- 行书字表按**扫描页上的实际字迹**逐格人工校对，与常见网络版《最常用1000字》字序略有出入（例如书里写作「更、页、奶、夸、冬」「秀、金、区」「弄、地、娟、硕、烦」等）。若你发现误标，可修改 `tools/xing_labels.json` 后重新生成图集与目录。

> 因为构建开始时文件夹里只有田英章先生的两本 PDF，目前筛选栏里作家只有「田英章」。界面与数据结构都按**多作家 / 多字体**设计——添加字体文件并重新生成目录后，作家与字体筛选会自动出现新选项（见下文「继续加入其他作家」）。
>
> 另需说明：构建过程中，目录里新出现了 51 张 `微信图片_*.jpg`，内容是《通用规范汉字7000字·行楷教学版》的扫描页（作品欣赏页落款为荆霄鹏）。这属于另一位书家的行楷材料，**尚未纳入当前字库**，原始扫描图也已加入 `.gitignore`，不会随仓库提交；如后续需要收录，可沿用行书图集的切图思路，并先完成字表识别与校对。

---

## 功能

- **输入即见**：在「书写台」输入或粘贴文字，下方立即为每种选中字体排出一张「字帖」。支持标点、换行、空格、英文数字；标点不会落在行首，字号可拖动调节（44–140px）。
- **覆盖情况透明**：每张字帖显示「覆盖 x / y 字」；未收录的字用虚线框标出，并在底部汇总列出。
- **按作家 / 字体筛选**：顶部的筛选卡可单选作家、书体；预览与字库总览同步生效。筛选状态一目了然，可一键重置。
- **不输入即浏览全部字**：输入框留空时，按**笔画从少到多**分组展示整个字库（一画 … 二十二画），可按具体笔画二次筛选；按批自动加载，也可手动「再展开一些」。6,425 个字全部可以翻到。
- **悬停切换写法**：在「全部字体」下，兼有楷书与行书两种写法的字，鼠标悬停卡片会把楷书切换成行书。只有一种写法的字会显示对应标记。
- **单字详情**：点击任意卡片，弹出大字对比，列出所有收录字体与行书异形写法，可复制字符，或一键「用这个字写一张」。
- **纯静态、离线可用**：没有框架、没有构建步骤、没有 CDN 请求；双击 `index.html` 即可运行，也可以直接部署到 GitHub Pages 或任意静态托管。
- **响应式**：桌面、平板、手机布局都已适配，支持 `prefers-reduced-motion` 与键盘操作。

---

## 快速开始

任选其一：

1. **直接打开**：双击 `index.html`（已在 `file://` 下验证可用）。
2. **本地静态服务器**：

   ```bash
   python -m http.server 8080
   # 浏览器访问 http://localhost:8080
   ```

3. **在线访问**：<https://zjh392.github.io/mozi-calligraphy/>

无需安装任何依赖；只需要一个现代浏览器（Chrome / Edge / Firefox / Safari）。

---

## 继续加入其他作家 / 字体

应用的数据目录由 `tools/build_catalog.py` 生成。要加入真实字体文件：

1. 把字体放进 `sources/fonts/`，文件名写成 `作家-字体.扩展名`，例如：

   ```text
   sources/fonts/王羲之-行书.ttf
   sources/fonts/颜真卿-楷书.otf
   sources/fonts/欧阳询-楷书.woff2
   ```

   支持 `.ttf` / `.otf` / `.woff` / `.woff2`；构建时会自动转换为 WOFF2、读取 cmap 统计收字、补齐笔画数据，并加入作家与字体筛选。
2. 运行：

   ```bash
   python tools/build_catalog.py
   ```

3. 刷新页面即可。新作家、新字体会自动出现在筛选栏和字库总览里；如果不想让某位作家出现在界面，删除 `sources/fonts/` 里对应文件后重新运行即可（脚本会清理不再使用的扩展字体产物）。

可选：在 `sources/writers.json` 里补充作家介绍：

```json
{
  "王羲之": { "title": "东晋书法家", "bio": "……" }
}
```

笔画数据来自 Unicode Unihan 的 `kTotalStrokes`。脚本会优先读取 `tools/Unihan.zip` 或 `tools/_build/Unihan.zip`，都没有时自动从 unicode.org 下载；也可用 `--unihan <path>` 指定本地文件。新字体里若有个别字不在 Unihan 中，会排到字库总览最后并标为「笔画待考」，不会导致构建失败。

---

## 从 PDF 重新生成字库资源

原始 PDF 因为版权原因**没有提交到仓库**。如果你手头有这两本 PDF，可按下面的步骤完整复现：

```bash
# Python 3.10+，仅重建资源时需要安装依赖
pip install -r tools/requirements.txt

# 1) 把两本 PDF 放到项目根目录（文件名需保持一致）
#    田英章楷书7000常用字.pdf
#    田英章行书字帖--快写技巧.pdf

# 2) 提取楷书字体与行书图集
python tools/extract_pdfs.py
#    可单独执行：python tools/extract_pdfs.py --skip-kai / --skip-xing

# 3) 生成字库目录 data/catalog.js 与 data/catalog.json
python tools/build_catalog.py

# 4) 校验目录、字体、图集与页面引用是否一致
python tools/verify.py
```

只改字体或 `sources/fonts/` 时不需要重新执行第 2 步。`tools/xing_grid.json` 记录了行书扫描页 200 dpi 下的字格中心坐标，`tools/xing_labels.json` 是人工校对过的 1,000 格字表。

### 提取原理（简要）

- **楷书**：用 PyMuPDF 读取字体对象与 ToUnicode 映射，把每个字符对应到内嵌 CFF 中的字形名；对各子集做 `desubroutinize()` 展开子程序后，用 fontTools `FontBuilder` 重建 a CFF OpenType 字体（`unitsPerEm = 256`，与原字库 FontMatrix 一致），最后转成 WOFF2。空字格与未映射字形不会进入字库。
- **行书**：以 200 dpi 渲染第 22–31 页；按每页 10×10 字格的中心坐标留边裁切；用连通域面积过滤掉纸面噪点与虚线格线；由灰度生成透明通道并统一缩放进 128×128 图格，拼成 1280×1280 的 WebP 图集。页面通过 `background-position` 取字，所以不需要 1,000 个独立图片请求。

---

## 项目结构

```text
.
├── index.html                  # 单页应用
├── assets/
│   ├── css/style.css           # 全部样式（暖纸、墨色、朱砂印）
│   ├── js/app.js               # 全部交互逻辑（无依赖）
│   ├── favicon.svg
│   ├── fonts/
│   │   └── TianYingZhangKai.woff2
│   └── xing/
│       └── atlas-22.webp … atlas-31.webp
├── data/
│   ├── catalog.js              # 页面加载的字库目录（window.MOZI_CATALOG）
│   └── catalog.json            # 同一份目录的纯 JSON
├── sources/
│   ├── fonts/.gitkeep          # 放入「作家-字体.ttf」即可扩展
│   └── writers.json（可选）
├── tools/
│   ├── extract_pdfs.py         # 从两本 PDF 提取楷书字体 + 行书图集
│   ├── build_catalog.py        # 生成目录、合并扩展字体、补齐笔画
│   ├── verify.py               # 资源一致性校验
│   ├── xing_labels.json        # 1,000 格行书字表（人工校对）
│   ├── xing_grid.json          # 行书扫描页字格中心
│   └── requirements.txt
├── docs/                       # README 截图
├── .gitignore                  # 忽略原始 PDF、构建缓存等
└── README.md
```

`data/catalog.js` 的结构很简单：

```js
window.MOZI_CATALOG = {
  xing: { pages, labels, tile, cols, files },
  writers: [{ id, name, title, bio }],
  fonts: [{
    id, writerId, writer, style, styleKey,
    kind: "font" | "atlas",
    cssFamily, file, format, count, source, note
  }],
  entries: {
    "永": [5, 3, 974]   // [笔画数, 字体位掩码, 行书首选格位]
  },
  xingVariants: { "地": [106, ...] }
};
```

字体位掩码按 `fonts` 数组下标置位：第 0 位是楷书，第 1 位是行书，第 2 位起是 `sources/fonts/` 扩展字体。

---

## 验证记录

- `python tools/verify.py`：通过（字体、cmap、图集尺寸、条目掩码、重见字、页面引用全部一致）。
- 浏览器实测（Orca 内置 Chromium）：
  - 1440×960 与 390×844 两种视口下的首页、字帖预览、字库总览、单字详情、`关于字库` 区域；
  - 示例句「永和九年，岁在癸丑。」：楷书覆盖 8/8，行书覆盖 6/8 并列出未收录的「癸、丑」；
  - 逐批展开至 6,425 字，分组为一画至二十二画，末字正确；
  - 筛选「田英章 · 行书」时共 986 字、重见字详情出现 4 个字形（楷书 1 + 行书 3）；
  - 复制字符、用单字生成字帖、重置筛选、空状态、「关于字库」跳转；
  - `file://` 直接打开时 WOFF2 字体与图集正常加载，控制台无报错；
  - 额外放入一个测试字体 `sources/fonts/样例作家-楷书.otf` 重建后，作家筛选出现「样例作家」，选择后只显示该字体的字帖且字体成功加载（测试后已移除该字体并恢复目录）。

---

## 版权与许可

- **代码**（`index.html`、`assets/css`、`assets/js`、`tools/`）采用 [MIT License](LICENSE)。
- **字形与图集数据**（`assets/fonts/`、`assets/xing/` 及其派生目录）取自田英章先生的 PDF 字帖，仅供学习、研究与个人欣赏；原书著作权归作者与出版方所有，**不在 MIT 许可范围内**。仓库不包含 PDF 原件，如相关权利人认为不妥，请联系删除。
- 笔画数据来自 Unicode Unihan 数据库（Unicode License v3）。
