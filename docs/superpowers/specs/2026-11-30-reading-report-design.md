# 阅读报告（Reading Report）· 设计文档

- 日期：2026-11-30
- 状态：已确认（2026-11-30）
- 范围：阅读时长采集加书籍维度；设置页「阅读统计」升级为一级导航「报告」；年历重做与洞察指标
- 配套：
  - [功能清单](./2026-11-03-feature-inventory.md)
  - [阅读计划设计](./2026-11-30-reading-plan-design.md)（目标日期、每日目标与阅读器提醒）

---

## 0. 摘要

现有「阅读统计」只有当日、近 7 天、累计三个时长与一张当年热力图，且藏在设置页。本次把它升级为一级页面 **阅读报告**：时长按「天 + 书」落库，报告回答三个问题——最近读了多少、是否在读、时间花在哪本书上；同时重做年历并修掉跨年后汇总卡片消失的问题。

采集与统计保持纯本地：不联网、不调模型、不上报正文。

---

## 1. 目标与非目标

### 1.1 目标

1. 阅读时长按 `(day, book_id)` 落库；升级前的数据保留为「早期记录」，不丢失。
2. 新增一级导航「报告」，页面包含时长卡、洞察卡、年历、按书分布。
3. 年历可读：月份与星期标签、深浅图例、年份切换、窄屏横向滚动；今天不只靠颜色辨认。
4. 洞察指标可用现有数据算出：连续阅读、最长连续、日均、本周对比上周。
5. 统计口径可解释，读不到数据时明确报错，不显示成 0。

### 1.2 非目标

- 成就徽章、打卡奖励。
- 阅读目标、每日目标与阅读器提醒：见《[阅读计划设计](./2026-11-30-reading-plan-design.md)》。
- 小时级时段分布、跨设备同步、报告图片导出。
- 按页数 / 字数统计阅读量（进度体系已有，不重复造）。
- 保留设置页内的统计区块。
- 改变现有采集口径（窗口可见 + 有焦点 + 连续 5 分钟内有操作）。

### 1.3 硬规则

1. 采集与统计零 AI、零网络。
2. 结算累加写，不覆盖；只有 `await` 成功才清零本地增量，失败保留残差重投。
3. 「读不到」不等于「没读过」：读取失败必须明说并给重试。

---

## 2. 现状与问题

| 问题 | 影响 | 落点 |
|---|---|---|
| 表只有 `day / seconds`，没有书籍维度 | 只能回答「哪天读了多久」，无法按书拆分 | `electron/main/store/migrations.ts` |
| 统计 API 只返回当年 `days` 与三个汇总 | 无法切年份，也做不出连续天数、日均、周对比 | `electron/main/reading/repo.ts` |
| `days.length === 0` 时把三张卡一起藏掉 | 跨年后尚未阅读时，累计时长凭空消失 | `src/features/settings/ReadingStatsSection.tsx` |
| 年历只有 9px 色块与 `title` | 没有月份/星期/图例，读不出时间位置；窄窗口横向溢出 | `src/features/settings/ReadingStatsSection.tsx`、`src/styles/base.css` |
| 统计藏在设置页底部 | 属于「阅读结果」却被当成「配置」，发现率低 | `src/pages/SettingsPage.tsx`、`src/shell/Sidebar.tsx` |

---

## 3. 数据模型与迁移

### 3.1 表结构

`reading_time` 重建为按「天 + 书」一行：

```sql
CREATE TABLE reading_time (
  day        TEXT NOT NULL,
  book_id    TEXT NOT NULL DEFAULT '',
  seconds    INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, book_id)
);

CREATE INDEX idx_reading_time_book ON reading_time(book_id);
```

### 3.2 语义

- 一行 = 某天某本书的累计秒数；同一天同一本书重复上报时累加。
- `book_id = ''` 表示升级前无法归属到书的记录，界面标为「早期记录（未分书）」。
- 不设外键：删除书籍不删除时长行，累计时长不会因此变少；查询 join 不到书名时标为「已删除的书」。
- 「今日 / 近 7 天 / 累计」= 所有行按天或全量求和，与是否有书籍维度无关。

### 3.3 迁移 v11

现有迁移最新版本为 10，本次新增 v11，在迁移事务内完成建表、回填、换名与建索引：

```sql
CREATE TABLE reading_time_v11 (
  day        TEXT NOT NULL,
  book_id    TEXT NOT NULL DEFAULT '',
  seconds    INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (day, book_id)
);

INSERT INTO reading_time_v11 (day, book_id, seconds, updated_at)
  SELECT day, '', seconds, updated_at FROM reading_time;

DROP TABLE reading_time;
ALTER TABLE reading_time_v11 RENAME TO reading_time;
CREATE INDEX idx_reading_time_book ON reading_time(book_id);
```

### 3.4 写入

`addReadingSeconds(db, bookId, seconds, now)`：

- 秒数取整，非有限数或 `<= 0` 直接丢弃。
- `bookId` 去空白；空串写入 `''`（早期记录桶）。
- UPSERT：`ON CONFLICT(day, book_id) DO UPDATE SET seconds = seconds + excluded.seconds`。
- 日期串仍由主进程 `localDay` 生成，渲染层只送 `bookId` 与增量秒数。

---

## 4. 采集链路

1. 阅读器结算时把当前 `bookId` 一起上报：`window.api.reading.addSeconds(bookId, seconds)`。
2. preload 签名改为 `addSeconds(bookId: string, seconds: number)`，仍走 `reading:addSeconds` 通道，不新增 IPC 方法。
3. 主进程校验后写入；书籍不存在也照常写入（之后归入「已删除的书」）。
4. 「`await` 成功才清零本地增量、失败保留残差」的逻辑不变；退出阅读时补一次 flush。

---

## 5. 统计 API 与口径

### 5.1 类型

```ts
export type ReadingBookTime = {
  /** 'legacy' = 早期未分书；'removed' = 书已删除；其余为真实 bookId */
  key: string
  /** 仅真实 bookId 时有值，可直接打开阅读器 */
  bookId: string | null
  title: string
  seconds: number
}

export type ReadingStats = {
  year: number
  years: number[]
  /** 所选年份按天汇总，只含有记录的日子；年历按它染色 */
  days: ReadingDay[]
  today: number
  last7: number
  /** 前一个 7 天（今天往前 7–13 天），用于周对比 */
  prev7: number
  total: number
  /** 全时间有记录（秒数 > 0）的天数 */
  activeDays: number
  /** 全时间单日最大值；并列取较近的一天 */
  bestDay: ReadingDay | null
  streak: { current: number; longest: number }
  /** 所选年份按书汇总，按秒数降序 */
  books: ReadingBookTime[]
}
```

### 5.2 参数

- `reading.stats(year?)`；不传或非法（非整数、不在 1970–3000）时回落到当前年份，不报错。
- `years` = 库中出现过的年份并上当前年份，降序；当年没有记录也包含当前年份。
- 年份切换只重新计算 `days` 与 `books`；其余字段不受影响。

### 5.3 指标口径

| 指标 | 定义 | 作用范围 |
|---|---|---|
| 今日 | 当天所有行 `SUM(seconds)` | 全时间 |
| 近 7 天 | 今天及之前 6 天 | 全时间 |
| 上周 `prev7` | 今天往前 7–13 天（含两端） | 全时间 |
| 累计 | 所有行 `SUM(seconds)` | 全时间 |
| `days` | 所选年份按天 `SUM(seconds)` | 所选年份 |
| `activeDays` | 秒数 > 0 的天数 | 全时间 |
| `bestDay` | 单日最大秒数；并列取较近的一天 | 全时间 |
| `streak.current` | 从今天往回数连续有记录的天数；今天为 0 则从昨天起算；昨天也为 0 时为 0 | 全时间 |
| `streak.longest` | 全时间最长连续段 | 全时间 |
| `books` | 所选年份按 `book_id` 汇总，降序 | 所选年份 |

周对比：`(last7 - prev7) / prev7`；`prev7 = 0` 时不显示百分比，改为「上周没有记录」。

### 5.4 按书聚合

- `book_id = ''` → `key='legacy'`，标题「早期记录（未分书）」，不可点击。
- `book_id` 在 `books` 表里找不到 → 主进程合并为一条 `key='removed'`，标题「已删除的书」，不可点击。
- 其余 → `key = bookId`，标题取当前书名，可点击打开阅读器。
- 页面按秒数降序取前 10；剩余合并为「其他 N 项」一行，不可点击。
- 占比分母 = 所选年份所有 `books` 项的秒数之和（含早期记录与已删除的书）。

### 5.5 纯函数归属

- `shared/reading.ts`：`readingStreak(days, today)`、`dailyAverageSeconds(total, activeDays)`（`activeDays = 0` 时返回 0）、`weekDelta(prev7, last7)`、`bestReadingDay(days)`；主进程与渲染层共用，直接单测。
- `src/features/reading/stats.ts`：`formatDuration`、`warmLevel`、`heatmapCells`、`monthMarkers`、`topBooks`；只做展示计算。
- SQL 只做聚合，不在 SQL 里写连续天数等业务规则。

---

## 6. 报告页

### 6.1 导航与挂载

- `PageId` 改为 `'library' | 'report' | 'notes' | 'settings'`。
- 导航顺序：**书架 / 报告 / 笔记 / 设置**；新增柱状图线框图标。
- 阅读态图标轨同样出现「报告」；点击走既有离开阅读确认流程。
- `App.tsx` 渲染 `<ReportPage onOpenBook={openBook} />`；报告页文件为 `src/pages/ReportPage.tsx`。

### 6.2 信息架构

自上而下：

1. 页头：标题「阅读报告」+ 年份选择（仅 `years.length > 1` 时出现）。
2. 时长卡：今日 / 近 7 天 / 累计。
3. 洞察卡：连续阅读、最长连续、日均（累计 ÷ 有记录天数）、本周对比上周。
4. 年历。
5. 按书分布（标题带所选年份）。

页面文案写明：连续天数、日均、周对比与累计为全时间口径，年份选择只影响年历与按书分布。

### 6.3 年历

- 月份标签：每月 1 日所在列上方标「N 月」。
- 星期标签：左侧只标「一、三、五、日」，避免拥挤。
- 图例：0–4 五档色块 + 「少 / 多」，档位沿用 `warmLevel`。
- 今天：内描边，不只靠颜色区分。
- 可访问性：年历容器给 `aria-label` 汇总「当年共阅读 N 天、累计时长」；有记录的日子带 `title` 与 `aria-label`「YYYY-MM-DD · 时长」，没有记录的日子 `aria-hidden`，避免读屏逐格念 365 个空格。
- 窄屏：外层横向滚动，格子尺寸不变，不压缩到不可读。

### 6.4 空态、加载与错误

- 加载中：显示「加载中…」。
- 读取失败：明确显示错误与「重试」，不渲染 0。
- `total === 0`：显示一句引导与采集口径，不渲染卡片与年历。
- `total > 0` 但所选年份无记录：三张时长卡与洞察照常显示，年历下提示「这一年没有记录」。
- 结算残差 `getUnrecordedMs() > 0`：在报告页顶部提示，沿用现有文案。

### 6.5 设置页

- `SettingsPage` 移除 `ReadingStatsSection`，删除该组件文件。
- 设置页不再保留统计区块；残差提示只在报告页出现。
- 功能清单更新：导航由三页改为四页，§7.2 指向报告页。

---

## 7. 测试

| 层 | 覆盖 |
|---|---|
| 单元 | `monthMarkers` 列位置、`readingStreak`（今天未读、昨天未读、跨月跨年）、`dailyAverageSeconds`、`weekDelta`（上周为 0）、`topBooks` 截断与「其他」、`formatDuration` 与档位边界 |
| 迁移 | `migrate.test.ts` 断言 v11 含 `book_id`、复合主键、回填 `book_id=''`、索引 |
| e2e | 读完一本书后 `stats().books` 出现该书且秒数 > 0；「报告」导航可见；无数据时为空态；设置页不再出现「阅读统计」 |
| 回归 | 现有 `window.api.reading.stats().today` 调用保持不变 |

---

## 8. 分期

| 刀 | 内容 |
|---|---|
| 1 | v11 迁移、`addReadingSeconds` 加 `bookId`、IPC / preload、阅读器上报、迁移与 e2e 断言 |
| 2 | `ReadingStats` 类型与 SQL 聚合、`shared/reading.ts` 纯函数、单元测试 |
| 3 | 「报告」导航与页面、年历、按书分布、设置页撤下统计、样式 |
| 4 | 空态与错误态打磨、CHANGELOG（26.4.6）、功能清单更新、报告页 e2e |

---

## 9. 决策记录

| 决策 | 选择 | 原因 |
|---|---|---|
| 数据底座 | 重建 `reading_time`，主键 `(day, book_id)` | 单一事实来源，日汇总与按书汇总都直接；避免双表双写的长期对账 |
| 删除书籍 | 不删时长行、不设外键 | 阅读历史不应因删书而减少；查不到书名时标为「已删除的书」 |
| 旧数据 | 全部归入 `book_id=''` | 无法追溯书籍归属，如实标为「早期记录」而不是猜测 |
| 年份作用范围 | 只影响年历与按书分布 | 切年份时今日、累计、连续天数不应跳变 |
| 连续天数 | 今天没读时从昨天起算 | 避免早上打开就显示断签 |
| 入口 | 一级导航「报告」 | 报告是阅读结果，不是配置；比藏在设置页更符合使用时机 |
| 采集口径 | 不改 | 现有「可见 + 有焦点 + 5 分钟内有操作」已验证，本次只加书籍维度 |
