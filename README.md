<div align="center">

# 阅微

**本地读书 × AI 理解 —— 把书读进脑子里，把疑问留给模型**

纯本地桌面阅读器，内建划词解释 / 翻译 / 问答、章节与全书分析、AI 笔记钉住；书库与密钥都留在本机，AI 走 BYOK（自带密钥）。

[![Electron](https://img.shields.io/badge/Electron-44-47848F?logo=electron&logoColor=white)](https://www.electronjs.org/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.9-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![SQLite](https://img.shields.io/badge/SQLite-better--sqlite3-003B57?logo=sqlite&logoColor=white)](https://github.com/WiseLibs/better-sqlite3)
[![AI](https://img.shields.io/badge/AI-BYOK%20%7C%20DeepSeek%20%2F%20Qwen%20%2F%20GLM%20%2F%20Kimi-B4462F)](#ai-配置byok)
[![Platform](https://img.shields.io/badge/platform-macOS%20%7C%20Windows-2B2723)](#下载与安装)
[![License](https://img.shields.io/badge/license-ISC-2B2723)](#许可)

[界面预览](#界面预览) · [功能](#功能) · [图文教程](#图文教程) · [下载与安装](#下载与安装) · [从源码运行](#从源码运行) · [AI 配置](#ai-配置byok) · [技术栈](#技术栈与架构) · [设计文档](#设计文档) · [赞赏](#赞赏)

</div>

---

**读是主线，AI 是读中的第二双手。** 无账号、无云同步、无遥测——书库、笔记与阅读进度全部只存在这台电脑上，首次启动不联网、不需要登录。配上 DeepSeek / 通义千问 / 智谱 GLM / Kimi 任一密钥，即可在划词处解释、翻译、追问，并生成章节要点与全书提纲；不配置也能完整读书。

> **功能现状**（2026-12-02）：书架、多格式导入、文字/漫画阅读、**系统朗读与自建 CosyVoice**、**专注模式**、划词标注、**BYOK AI（问答 / 解释 / 翻译 / 分析）**、笔记导出、**阅读报告与阅读计划**、整库备份均已落地。完整条目见 [功能清单](docs/superpowers/specs/2026-11-03-feature-inventory.md)。安装包发布在 [Releases](https://github.com/FengHaiSheng/book-reader/releases)。下方界面图来自设计样板，与产品视觉一致。

---

## 界面预览

打开的是一本**装帧好的书**，不是一个阅读器软件：应用外壳是书桌，阅读面是纸，面板是抽屉。层次来自表面与投影，不来自特效。

| 书架 | 阅读器 |
|---|---|
| ![书架](docs/images/bookshelf.png) | ![阅读器](docs/images/reader.png) |
| 网格 / 列表双视图，封面按真实装帧渲染（投影 + 书脊），末尾即拖放终点，支持一次拖入多本。 | 单章 iframe + CSS 多栏横向翻页；划词即可高亮、写批注，并一键 **解释 / 翻译 / 问 AI**。窗口够宽时自动对开双页；右侧 **AI 面板** 可继续对话与跑章节/全书分析。 |

| 笔记 |
|---|
| ![笔记](docs/images/notes.png) |
| 跨书汇总，按书分组、分组头吸顶；左侧色条对应书内高亮颜色；右栏给出所选笔记的原文上下文，并可筛出 **有 AI 笔记** 的条目；可导出 Markdown / Anki / HTML（可选含 AI 回答）。 |

---

## 功能

对照当前代码与 IPC 白名单整理；与早期「仅 EPUB」设计稿不一致处以本节为准。

### 书架

- **主流格式**：EPUB、PDF、TXT、MOBI / AZW / AZW3、FB2、HTMLZ，以及漫画 CBZ / CBR
- **导入入口**：选文件、选文件夹扫描、拖放多文件；原文件**复制进书库**，之后移动或删除都不影响阅读
- **去重**：优先按 ISBN，其次同名同作者，最后 sha256 —— 同一本书不会被导入第二遍
- **书名取书内**：优先书籍元数据里的书名；TXT 从开头几行识别《书名》/「书名：」，PDF 缺元数据时取第一页首行，漫画读 ComicInfo.xml
- **导入后打标签**：批量导入会逐本弹出标签框，可「下一本」跳过当前这本，也可「全部跳过」
- **网格 / 列表**双视图；排序：最近阅读 / 书名 / 加入时间
- **状态筛选**：全部 / 在读 / 已完成 / 未开始（侧栏含计数与体积汇总）
- **标签**：创建、重命名、删除、给书打标；侧栏与搜索均可按标签找书
- **搜索**：输入过滤书名 / 作者 / 标签；显式「搜正文」走全库 FTS（`⌘K` / `Ctrl+K` 聚焦）；结果浮层可收起，进阅读后仍可点下一条
- 删除书会二次确认；笔记、高亮与进度一并删除

### 阅读

- **文字书**：CSS 多栏横向翻页；进度与高亮以 **CFI** 为准，改字号重排后位置依然准
- **漫画模式**：CBZ / CBR 整页图片；单页 / 双页；方向键、空格、点左右半屏翻页
- **排版全可调**：字体（宋 / 黑）、字号 15–32、行距 1.5–2.2、亮 / 暗主题；**版心吃满纸面可用宽**，字号只改字体大小、不牵动行宽
- **系统朗读**：顶栏「朗读」从当前页开始，按句高亮、自动翻页，读完本章接着读下一章；默认用系统语音，离线可用，声音与语速可调；也可切换到自建 CosyVoice 服务，享受更高音质与音色克隆。离开阅读器时若朗读还开着，从书架「继续阅读」进来会从停下的那一句自动续读
- **专注模式**：进入前可设专注时长，进入后全屏并隐藏侧栏与全部工具按钮，屏幕上只留正文；按 Esc 退出，倒计时结束自动退出
- 窄窗口会降字号时界面明说实际字号，不静默降级
- **自适应**：≥1900px 自动切对开双页；进入阅读时目录自动展开，可收起（收起轨顶部仍留「目录」入口），也可拖右缘调宽
- **书内查找**：本地 FTS5 bigram，不调模型、不花钱
- **书签**：当前页添加 / 移除，列表可跳回
- **阅读计划细条**：给这本书定了完成日期后，顶栏下方显示**今日还需读多少页**、还差百分比与预计时间；首次达成今日目标时轻提示一次，可收起、可就地改计划
- **跳过去看一眼不算读**：目录、书签、搜索与引用跨章（或同章跳 2 页以上）时只挪位置、不推进进度；在目标位置读满 30 秒才问「要不要把阅读进度更新到这里」，可选「当天忽略」，之后仍能一键「回到阅读位置」
- **暗色主题是一等公民**，夜间阅读不是可选项

### 标注与笔记

- 划词浮条：**四色高亮**、写批注、复制、**解释 / 翻译 / 问 AI**
- 高亮用 CSS Custom Highlight API，不往正文里插 `<mark>`，避免定位漂移；环境不支持时会明说「只保存不显示」
- AI 回答可**钉到划线**（解释 / 翻译 / 问答来源）
- 笔记页跨书汇总：按书分组；筛选全部 / 仅高亮 / 仅有批注 / 有 AI 笔记；关键字搜索；右侧原文上下文；点击跳回阅读定位
- **导出**：Markdown / Anki / HTML；可选含批注、位置、上下文、AI 笔记；支持全部或当前筛选结果
- 全部落在本机 SQLite，杀进程重开零丢失

### AI 能力（与阅读器深度结合 · BYOK）

阅微不是「旁边挂个聊天框」——AI 嵌在划词、笔记与阅读流程里：选中即问、回答可钉回原文、分析任务结果落库复用。

- **划词即 AI**：解释 / 翻译 / 问答，流式回答，附带可回跳的正文引用；发送前 token 预估，回答下显示本次用量
- **读中分析**：本章小结、全书要点、关键词与概念、思维导图；固定提示词与结构，结果落库复用；思维导图**不调模型**（重组关键词结果）
- **AI 笔记钉住**：回答可钉到划线，笔记页可按「有 AI 笔记」筛选并随 Markdown / Anki / HTML 导出
- **中文检索默认可用**：FTS5 bigram，不依赖 embedding；也可显式为某本书建立向量索引
- 支持 **DeepSeek / 通义千问 / 智谱 GLM / Kimi** 四家 OpenAI 兼容接口
- **单通道串行**：同一时刻只有一个 AI 请求；切章、关面板、取消即中断
- 错误分四类：网络（重试）/ 配置（去设置）/ 模型（换模型）/ 内容（拒答、截断）

### 报告

- **时长**：今日 / 近 7 天 / 累计，以及连续阅读、最长连续、日均、本周对比上周
- **年历**：按天热力格，含月份与星期标签、深浅图例与今天描边，窄窗口可横向滚动
- **按书分布**：每本书的累计时长与占比
- **阅读计划**：为一本书设目标完成日期，反推**今日还需读多少页**、预计完成日与落后 / 超前天数；今日目标以当天开始前的进度为基准，读一页不会往前跑；计划进度只认真正读满 30 秒的位置，目录跳章不会推进

### 设置与数据

- **阅读偏好**：与阅读器共用同一套边界（字体、字号、行距、主题等）
- **数据**：占用统计、打开目录、备份列表、整库导出 / 导入恢复（**不含 API Key**）、清理日志

### 三条贯穿全局的硬规则

1. **AI 永不后台自动调用。** BYOK 下 token 是真金白银，任何「打开书就自动跑全书分析」都是产品事故。所有 AI 调用必须由你显式触发或确认。
2. **能力降级要明说。** 国内厂商接口能力不齐（embedding、结构化输出），遇到不支持会在界面上明确说明降级成什么，不静默失败。
3. **渲染进程零能力。** 文件系统、解析、数据库、AI 调用、密钥全部留在主进程，preload 只暴露具名白名单方法。

### 明确不做

账号与云同步、多端、独立向量数据库产品、自动更新、扫描版 PDF 的 OCR、打开书即自动全书 AI 分析。纯本地是产品定位，不是还没做。

---

## 图文教程

从安装到日常使用的推荐路径。截图来自设计样板（视觉与产品一致）；设置页示意为教程专用稿，控件与真实设置页一一对应。

### 1. 导入书籍，整理书架

![导入与书架](docs/images/guide-01-library.png)

1. 打开应用，左侧点 **书架**（首次启动无需登录、可不联网）。
2. 点标题栏 **导入图书**，或把文件**拖进窗口**（可一次多本）；也可选文件夹批量扫描。
3. 支持 **EPUB、PDF、TXT、MOBI / AZW / AZW3、FB2、HTMLZ、CBZ / CBR**。书会复制进本地书库，原文件之后怎么挪都不影响阅读；同一文件重复导入会自动去重。
4. 用侧栏筛 **在读 / 已完成 / 未开始**，或按 **标签** 分类；标题栏搜索可滤书名、作者、标签，回车可发起全库正文搜索（`⌘K` / `Ctrl+K` 聚焦搜索框）。
5. 舞台栏可切换 **网格 / 列表**，并按最近阅读、书名、加入时间排序。

> 漫画（CBZ / CBR）没有文字层，不参与全文检索与 AI；其它文字格式导入后会生成可重排章节，划词、查找与 AI 能力一致。

### 2. 打开来读

![阅读与划词](docs/images/guide-02-reader.png)

1. 在书架点封面进入阅读器。进入文字书时 **目录** 自动展开；收起侧栏后点顶部的「目录」或底部的「展开」都能重新打开，也可拖右缘调宽。
2. **文字书**：`←` `→` 或点左右页边翻页。窗口拉到够宽会自动对开双页；版心吃满正文区可用宽。
3. 顶部或设置里可调 **Aa 排版**：宋 / 黑、字号（15–32）、行距、亮 / 暗主题。改字号不改变行宽；改完排版位置不丢——进度与高亮都以 CFI 为准。
4. 需要时打开 **书内查找**（本地检索，不花 AI 钱）；可给当前页加 **书签**。
5. **漫画**：整页图片；右上角切单页 / 双页；方向键、空格、PageUp / PageDown，或点左 / 右半屏翻页。

### 3. 划词标注，并（可选）问 AI

![划词与 AI 面板](docs/images/reader.png)

1. 选中一段正文，浮条出现：**四色高亮**、**笔记**、**复制**、**解释**、**翻译**、**问 AI**。
2. 点已有高亮可改色、改批注，或查看 / 删除钉在上面的 AI 笔记。
3. 配好密钥后：
   - **解释 / 翻译** 会打开 AI 面板并直接发送；
   - **问 AI** 只把原文放进引用槽，由你确认后再发（避免误触烧额度）。
4. 右侧 **AI 面板** 可继续对话，引用可点回正文；也可切到「分析」跑本章小结、全书要点、关键词、思维导图。发送前会看到 token 预估，回答下会显示本次用量。
5. 需要把某次回答留在书里时，用 **记到划线** 钉到对应高亮。

> 未配置 API Key 时，划词高亮与笔记照常可用，仅 AI 按钮会引导你去设置。

### 4. 在笔记页回顾与导出

![笔记页](docs/images/notes.png)

![导出笔记](docs/images/guide-03-notes-export.png)

1. 左侧进 **笔记**：所有书的高亮与批注按书分组；右侧看原文上下文，不必先跳回书里。
2. 按类型筛：**全部 / 仅高亮 / 仅有批注 / 有 AI 笔记**；也可按书、按关键字过滤。
3. 点一条笔记可 **回到原文**（带章节与 CFI 打开阅读器）。
4. 标题栏打开 **导出**：选全部或当前筛选结果；格式选 **Markdown / Anki / HTML**；勾选是否含批注、位置、上下文、AI 笔记；预览无误后落盘。

### 5. 设置与报告：模型、排版、统计与备份

![设置页示意](docs/images/guide-05-settings.png)

1. 左侧进 **设置 → 模型**：选服务商（DeepSeek / 通义千问 / 智谱 GLM / Kimi），填 API Key，选模型，可点 **测试连接**。能力表会标出支持项与降级策略。
2. **阅读偏好**：字体、字号、行距、主题；与阅读器内改动共用同一份偏好。
3. **报告**（左侧导航）：今日 / 近 7 天 / 累计时长、年历与按书分布；也能给一本书设完成日期，阅读器里会提示今天还需读多少页、是否落后。
4. **数据**：查看占用、打开书库 / 备份目录；**导出全部数据**做迁移（不含密钥）；导入前会自动备份当前数据库；可清理运行日志。

更细的密钥与降级说明见下方 [AI 配置](#ai-配置byok)。

---

## 下载与安装

安装包发布在 **[GitHub Releases](https://github.com/FengHaiSheng/book-reader/releases)**，到页面下载与你系统对应的文件即可（`x.y.z` 为版本号）：

| 你的系统 | 下载文件 |
|---|---|
| macOS（Apple 芯片 / M 系列） | `阅微-x.y.z-arm64.dmg` |
| macOS（Intel） | `阅微-x.y.z-x64.dmg` |
| Windows 10 / 11（64 位） | `阅微 Setup x.y.z.exe` |

### 系统要求

- **macOS** 12 及以上，Apple 芯片或 Intel
- **Windows** 10 / 11，64 位

### macOS 安装

1. 双击下载到的 `.dmg`
2. 把 **阅微** 拖进「应用程序」文件夹
3. 在启动台或「应用程序」里打开

### Windows 安装

1. 双击下载到的 `.exe`
2. 安装向导里可以**修改安装目录**（默认不装到系统盘也可以），也可以勾选创建桌面快捷方式
3. 安装完成后从开始菜单或桌面打开

### 首次打开被系统拦住了怎么办

这是**未签名应用的必然结果，不是装错了**：

- **macOS**：双击会提示「无法打开，因为 Apple 无法检查其是否包含恶意软件」。在「应用程序」里 **右键（或按住 Control 点击）阅微 → 打开 → 再点一次「打开」** 即可放行，之后正常双击启动。
- **Windows**：会出现 SmartScreen 蓝色提示。点 **「更多信息」→「仍要运行」**。

放行这一步只需要做一次。如果希望双击即可打开（需要 Apple Developer Program 账号，99 USD/年），可参考 [打包](#打包) 一节开启签名与公证。

### 首次启动

不联网、不需要注册登录。导入一本书就能开始读；要启用划词解释、翻译、问答与章节分析，在「设置 → 模型」填入任一支持厂商的 API Key 即可（BYOK）。建议按 [图文教程](#图文教程) 走一遍。

---

## 从源码运行

用于开发或自行构建安装包。

**前置**：Node.js 22.12 及以上（仓库用 [volta](https://volta.sh/) 锁定了 `22.12.0`）、Git。

```bash
git clone https://github.com/FengHaiSheng/book-reader.git
cd book-reader
npm install
npm run dev
```

`npm install` 会自动执行 `postinstall`，把原生模块 `better-sqlite3` 按 Electron 的 ABI 重编译。**这一步不能省**——缺了它，应用启动时会报 `NODE_MODULE_VERSION` 不匹配。若你跳过了 postinstall，手动补一次：

```bash
npx electron-builder install-app-deps
```

构建并以生产模式预览：

```bash
npm run build
npm start
```

---

## 开发

| 命令 | 作用 |
|---|---|
| `npm run dev` | 开发模式启动（主进程 + preload 热重载，渲染进程 HMR） |
| `npm run build` | 构建 main / preload / renderer 到 `out/` |
| `npm start` | 用构建产物启动应用 |
| `npm test` | 跑纯函数单测（vitest，不依赖原生模块） |
| `npm run e2e` | 构建后跑 Electron 端到端测试（Playwright） |
| `npm run dist:dir` | 只产出解包后的 `.app`，不签名不打 dmg，用于验证「包起来能不能跑」 |
| `npm run dist:mac` | 打 macOS dmg（arm64 + x64） |
| `npm run dist:win` | 打 Windows nsis 安装包（**需在 Windows 机器上执行**） |

**测试分工**：不碰原生模块的纯逻辑（元数据抽取、XHTML→纯文本、chunk 划分与 bigram 切词、错误归一化、密钥脱敏等）用 vitest 跑；必须碰真实数据库与真实 IPC 的部分放进 Electron 里用 Playwright 跑——为 Electron 编译的二进制无法在 Node 进程里加载，与其两套构建来回 rebuild，不如让它在真实运行环境里验证。AI 真实调用不进 CI（要钱、不稳定），改用录制式夹具 + 一份真机手测清单。

### 打包

打包用 [electron-builder](https://www.electron.build/)，配置在 `electron-builder.yml`。两个必须解包到 asar 之外的东西：`better-sqlite3` 的原生 `.node`（`dlopen` 不认 asar 虚拟路径），以及抽取 worker（epub / pdf / kindle，都要被 `worker_threads` 加载）。

应用图标是手绘的 `build/icon.svg`（配色取自设计 token：纸 `#FCFAF6`、墨 `#2B2723`、朱红 `#B4462F`），栅格化成 1024×1024 的 `build/icon.png`：

```bash
sips -s format png build/icon.svg --out build/icon.png
```

electron-builder 会由这张 PNG 自动生成 macOS 的 `icns` 与 Windows 的 `ico`，不需要分别维护两个文件。

改图标时有两个坑：

- **按 macOS 图标网格排版。** 主体占 `824/1024` 居中，四周留透明边距（`<rect>` 用 `x/y=100 w/h=824`）。铺满整张画布会让它在 Dock 里比系统 App 大一圈。
- **`sips` 用的 CoreSVG 不支持 `feDropShadow`**，写了也不报错、直接不渲染。投影要手动拼：同形矩形下移 18px + `feGaussianBlur stdDeviation="20"`，再用 `clipPath` 裁掉纸面上方的溢出。改完务必抽查像素，别只看渲染没报错。

未签名的 macOS dmg 首次打开会被 Gatekeeper 拦住（自己用右键「打开」放行）。要给别人双击即可打开，需要 Apple Developer Program 账号，拿到 Developer ID 后设置 `CSC_LINK` / `CSC_KEY_PASSWORD` 环境变量，并把配置里的 `notarize` 改成 `true`。Windows 侧同理，未签名时会触发 SmartScreen 警告。

---

## AI 配置（BYOK）

阅微把 AI 嵌进阅读流程（划词问答、解释/翻译、章节与全书分析），密钥自备、按次计费；不配也能当普通阅读器。

打开 **设置 → 模型**：

1. 选择服务商（DeepSeek / 通义千问 / 智谱 GLM / Kimi）
2. 填入该服务商的 API Key，点「保存」

Key 会用系统钥匙串（macOS Keychain / Windows DPAPI）加密后只存本机，**明文永远不会离开主进程**，设置页只回显脱敏形态：

```
sk-••••••••3f7a
```

输入框里的明文在失焦后立即清除。「导出全部数据」也**不包含密钥**——换机器要重填，这是安全的默认。

模型分组下方常驻一张**能力表**，把 chat / 流式 / 向量检索 / 结构化输出逐项标出「支持 / 不支持（将降级为 X）」，让你在配置阶段就知道会降到什么程度，而不是提问时才发现：

| 缺失能力 | 降级做法 | 界面上会怎么说 |
|---|---|---|
| 无 embedding | 退化为关键词检索 + 当前章节窗口 | 当前模型不提供向量检索，已改用关键词检索，跨章节召回会变弱 |
| 无 JSON mode | 提示词要求 JSON + 解析容错，仍失败则按文本展示 | 本次未能生成结构化大纲，已按纯文本呈现 |
| 上下文窗口小 | 按 token 预算截断，优先当前段落所在窗口 + 召回片段 | 本次只送入了本书 N 段，回答范围受限 |

> **关于费用**：embedding 同样不会后台自动计算。默认不建向量索引；需要全书级检索时，应用既不偷偷降级也不偷偷花钱，而是在回答里明说并给出「建立向量索引」按钮，点击前会告知将发起多少次请求、预计消耗多少。

## 自建朗读服务（CosyVoice）

默认朗读走系统语音（Web Speech），离线可用。想用 CosyVoice 的高品质音色或音色克隆，可以让它在自己的机器或局域网里跑一个 HTTP 服务，然后在阅读器 **声音 → 引擎** 里选「自建 CosyVoice 服务」。

仓库内的 [tts-server/](tts-server/) 已经提供这层服务端代码，并按官方接口把 CosyVoice 包好；从装环境、下模型到启动、验证的完整步骤见 [tts-server/README.md](tts-server/README.md)。CosyVoice 本体和模型不随仓库分发，需按教程自行下载。

服务只需实现两个接口：

```
GET /health
→ 200 application/json
  {"ok": true, "voices": [{"id": "default", "name": "默认音色", "lang": "zh-CN"}]}

POST /tts
  {"text": "这一句要朗读的文字", "voice": "default", "speed": 1.0}
→ 200 audio/wav
```

- `voices` 也可以直接是字符串数组；没有 `/health` 时面板允许手动填音色 id。
- 默认地址 `http://127.0.0.1:8000`，只接受 http(s)。
- 应用按「服务地址 + 接口形态 + 音色 + 语速 + 原文」缓存合成结果，存于应用数据目录的 `tts-cache/`，上限 200 MB，不随书库备份导出。
- 请求由主进程发出，渲染进程不需要为本地端口放宽 CSP。读到第 N 句时会预合成 N+1、N+2，用来掩盖首句之外的合成延迟。

### 直接用官方 FastAPI

不想写上面那个包装层时，把 **服务类型** 选成「CosyVoice 官方 FastAPI」，地址填官方服务的地址（默认 `http://127.0.0.1:50000`）即可：

```
POST /inference_sft
  tts_text=这一句要朗读的文字
  spk_id=中文女
→ 200 application/octet-stream
  裸 PCM：16 bit 单声道小端，没有 WAV 头，也没有采样率
```

- 探活看 `GET /openapi.json` 里有没有 `/inference_*` —— 官方服务没有 `/health`。
- 采样率必须手选：CosyVoice2/3 是 `24000`，CosyVoice1 是 `22050`。应用按它给裸 PCM 补 WAV 头；选错会变调或变速。
- 说话人就是 `spk_id`，留空按 `中文女` 发送。官方接口不暴露可用音色列表，应用里内置了常见的说话人选项；自行注册的说话人可切到「手动输入 spk_id」填写。
- 部分 `CosyVoice2-0.5B` 快照不带 `spk2info.pt`，此时 `/inference_sft` 会报 `KeyError`。先用官方脚本调用 `add_zero_shot_spk(...)` 再 `save_spkinfo()` 注册说话人（SFT 还需要在对应条目里补 campplus `embedding`），或改用 `/inference_zero_shot` 自带参考音频。
- 官方接口没有语速参数，语速由播放端 `playbackRate` 实现；通用 `/tts` 模式则由服务自己按 `speed` 合成。

---

## 技术栈与架构

Electron + React + TypeScript，支持 epub / pdf 与常见文字类电子书格式及漫画压缩包，不用 LangChain（这一层逻辑很薄，框架的抽象成本大于收益）。

| 进程 | 职责 | 明确不做 |
|---|---|---|
| 渲染进程（React） | 只负责 UI 与交互状态 | 不碰 fs、不碰 sqlite、不持有密钥、不发 AI 请求 |
| preload | 用 `contextBridge` 暴露**具名白名单方法** | 不提供通用 `invoke(channel, args)` 透传 |
| 主进程（Node） | 文件读写、书籍解析（EPUB / PDF / TXT / MOBI / AZW3 / FB2 / HTMLZ / CBZ / CBR）、SQLite、AI Provider 调用、密钥管理 | 不承载业务 UI 逻辑 |

安全基线：`contextIsolation: true` + `nodeIntegration: false` + `sandbox: true`；自定义 `epub://` 协议注册时校验路径前缀，拒绝 `..` 穿越；**禁止执行书内脚本**（CSP `script-src 'none'`）——epub 是外来文件，执行它等于允许任意代码在渲染进程里跑；书内外链一律交给系统浏览器。

### 项目结构

```
electron/
  main/
    index.ts        # 应用生命周期、单实例锁
    window.ts       # BrowserWindow 创建与安全配置
    ipc/            # IPC 路由，每个域一个模块，方法名即白名单
    library/        # 书库：导入、删除、去重、封面缓存
    epub/           # zip 读取、OPF 解析、纯文本抽取、chunk 划分、中文 bigram
    pdf/            # 文字抽取与书签分章（worker 线程）
    txt/            # 编码识别与中文章节标题切分
    kindle/         # MOBI / AZW / AZW3 / FB2 解包（worker 线程）
    htmlz/          # 单文件 HTML 包的分章与资源改写
    comic/          # CBZ / CBR 漫画页
    store/          # better-sqlite3 封装、迁移、查询
    ai/             # Provider 抽象、检索、任务提示词、并发与中断
    reading/        # 阅读时长、每日进度快照、阅读计划与阅读锚点
    notes/          # 笔记导出与 AI 钉住
    data/           # 整库备份迁移
    secrets/        # safeStorage 密钥读写
  preload/
src/
  features/
    library/        # 书架
    reader/         # 阅读器（iframe 宿主、划词、高亮、排版、计划细条）
    notes/          # 笔记汇总与导出
    ai/             # AI 面板、引用渲染、任务进度
    settings/       # 模型 / 阅读偏好 / 数据
    reading/        # 阅读报告、统计与计划
  shell/            # 标题栏、侧栏、阅读壳
  pages/            # 书架 / 笔记 / 报告 / 设置
  styles/           # Design Tokens 与基础样式
shared/             # 类型、IPC 契约、错误模型
design/mockups/     # 视觉样板（书架 / 阅读器 / 笔记 / 设置示意）
docs/superpowers/   # 设计文档、功能清单与实现计划
```

### 数据放在哪

| 平台 | 位置 |
|---|---|
| macOS | `~/Library/Application Support/book-read/` |
| Windows | `%APPDATA%\book-read\` |

```
db.sqlite          # 书库、目录、章节、chunk、进度、高亮、笔记、AI 结果、阅读时长与计划
secrets.json       # 加密后的密钥密文（与数据库分开，导出时天然不含）
library/<bookId>/  # book.<原扩展名> + cover.<ext>；文字格式另有 chapters/ 与 media/，漫画只有 media/
backups/           # 迁移前的数据库备份，保留最近 3 份
logs/              # 按天切分，保留 7 天
```

**隐私红线**：日志只记 bookId、字数、token 数、耗时——绝不记 API Key，绝不记书籍正文。无遥测、无崩溃上报。

---

## 设计文档

| 文档 | 内容 |
|---|---|
| [功能清单（现状）](docs/superpowers/specs/2026-11-03-feature-inventory.md) | 已落地能力对照代码沉淀 |
| [设计文档](docs/superpowers/specs/2026-09-29-book-reader-design.md) | 定位、进程模型、数据模型、渲染管线、AI 能力层 |
| [设计语境](.uicraft.md) | Design Tokens、三层表面、自适应断点表、排版规范 |
| [实现计划](docs/superpowers/plans/) | 应用骨架 → 导入 → 阅读器 → 标注笔记 → AI → 书架与打包等 |

视觉样板（可直接在浏览器打开）：[书架](design/mockups/bookshelf.html) · [阅读器](design/mockups/reader.html) · [笔记](design/mockups/notes.html) · [设置示意](design/mockups/settings-guide.html)

---

## 赞赏

如果「阅微」帮到了你，觉得好用，欢迎扫码请我喝杯咖啡——完全自愿，谢谢支持。

<div align="center">

<img src="docs/images/wechat-appreciate.jpg" alt="风海生的微信赞赏码" width="280" />

</div>

---

## 许可

[ISC](https://opensource.org/licenses/ISC)
