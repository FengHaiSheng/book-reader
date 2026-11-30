# 阅读计划（Reading Plan）· 设计文档

- 日期：2026-11-30
- 状态：已确认（2026-11-30）
- 范围：单本书的完成日期计划、每日目标推算、阅读器提醒
- 配套：
  - [阅读报告设计](./2026-11-30-reading-report-design.md)（按书时长与报告页面）
  - [功能清单](./2026-11-03-feature-inventory.md)

---

## 0. 摘要

在阅读报告之上增加 **阅读计划**：用户为一本书选择目标完成日期，系统根据当前进度与最近阅读节奏反推每天要读到哪、还要多久，并在阅读器顶栏下方用一条细提示提醒；落后、超前、超期都能直接看见。计划只存目标日期，其余指标每次现算，避免存下一堆会过期的派生数据。

本功能不调用模型、不联网，全部基于本地进度与时长。

---

## 1. 目标与非目标

### 1.1 目标

1. 一本书一个计划，只设目标完成日期。
2. 按当前进度与最近 30 天节奏，算出今日目标进度、预计完成日、落后/超前天数。
3. 用已有阅读时长估算今日还需时间与剩余总时间；没有数据时不猜。
4. 阅读器顶栏下方展示计划细条，可收起、可改日期；首次达成今日目标时轻提示一次。
5. 报告页集中管理计划：已定计划的书、在读但未计划的书。

### 1.2 非目标

- 跨书的每日总目标、全局阅读打卡。
- 成就徽章、连续阅读奖励。
- 推送通知、系统级提醒、后台自动提醒。
- 按页数或字数做阅读速度建模（沿用「每 1% 所需时间」）。
- 多计划、计划历史版本、计划分享。

---

## 2. 前置与约束

1. **进度口径**：全书进度按可读章节折算（`bookPercent`），文本书没有稳定的全局页码；漫画与 PDF 的页码是文件固定的。
2. **历史缺口**：现有 `reading_progress` 只存当前进度，没有历史，因此本 spec 新增每日进度快照；快照从定计划后、真正读满 30 秒开始记录，升级前的节奏无法补算，界面要说明「从定计划后开始估算」。
3. **时长来源**：按书时长来自阅读报告 spec 的 `reading_time(day, book_id)`；若该迁移尚未落地，时间估算显示为空，其余功能不受影响。
4. **本地日期**：所有日期串由 `localDay` 生成，跨时区与夏令时不影响「今天」的判断。

---

## 3. 数据模型与迁移

### 3.1 表结构

迁移版本 v12（接在阅读报告的 v11 之后）建计划与每日快照；v13 建阅读锚点与「当天忽略」记录：

```sql
CREATE TABLE reading_plans (
  book_id     TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  target_date TEXT NOT NULL,
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);

CREATE TABLE reading_progress_daily (
  book_id    TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  day        TEXT NOT NULL,
  percent    REAL NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (book_id, day)
);

CREATE INDEX idx_progress_daily_book ON reading_progress_daily(book_id, day);
```

```sql
-- v13
CREATE TABLE reading_anchors (
  book_id    TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  chapter_id INTEGER,
  cfi        TEXT NOT NULL,
  percent    REAL NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE reading_jump_ignores (
  book_id TEXT PRIMARY KEY REFERENCES books(id) ON DELETE CASCADE,
  day     TEXT NOT NULL
);
```

### 3.2 语义

- `reading_plans`：一本书最多一个计划；`target_date` 为本地日期串 `YYYY-MM-DD`。
- `reading_progress_daily`：某天达到过的**最大**进度，只增不减；重读回退不覆盖。
- `reading_anchors`：上次**真正阅读**的位置，是「远端跳转」提示与「回到阅读位置」的锚；与续读用的 `reading_progress` 分开，跳过去看一眼不会挪锚点。
- `reading_jump_ignores`：按书记录「当天已忽略远端跳转提示」的本地日期；跨天自然失效，不清理也不影响判断。
- 三张表都跟随书籍删除级联；阅读时长表按阅读报告 spec 保留，不随删书消失。
- 快照从 v12 升级后开始记录，不补历史。

### 3.3 写入时机

1. `reading.settle(bookId, chapterId, cfi, percent)` 是**唯一**会推进锚点与计划快照的入口：同一章 / 同一页连续读满 30 秒时结算；若当前位置远离锚点（远端跳转过去的），先问一句「要不要更新进度」，用户选「更新进度」才结算，选「当天忽略」则本轮不结算。它在同一事务里写 `reading_progress`、`reading_anchors`、有计划时的当天快照（`MAX(percent)`）与 `books.status`。
2. 锚点直接写最新值，不像快照那样取最大值 —— cfi、chapter_id、percent 必须指向同一个位置，混用最大值会造出一个不存在的落点。
3. `saveProgress` 只写当前位置（`reading_progress`）与 `books.status`，不写锚点、不写计划快照 —— 位置会被目录跳转改掉，而计划要的是「真正读过的进度」。
4. `planSet` 建立或修改计划时，仍把当前进度写入当天快照，保证当天就有基线。
5. `reading.jumpIgnore(bookId)` 把 `reading_jump_ignores.day` 写成今天；同一天内该书的远端跳转不再弹提示。

---

## 4. 推算口径

### 4.1 输入

- `current`：计划进度，取历史快照的最大值（0–1）。翻回前面重读时书架位置会后退，但计划进度不回退。
- `targetDate`：计划目标日期。
- `today`：本地今天 `YYYY-MM-DD`。
- `snapshots`：最近 30 天的每日进度快照；只含真正读过并触发 `settle` 的日子，今天没读就没有今天的行。
- `bookSeconds`：该书累计阅读秒数（阅读报告 spec）。

### 4.2 公式

| 指标 | 公式 |
|---|---|
| 剩余天数 `daysLeft` | `max(1, daysBetween(today, targetDate) + 1)`，含今天；已过期也为 1 |
| 今日目标 `todayTarget` | `min(1, current + (1 - current) / daysLeft)`；`current >= 0.99` 时为 1 |
| 今日还差 `todayRemaining` | `max(0, todayTarget - current)` |
| 节奏 `pacePerDay` | 窗口内最早快照为 anchor：`(current - anchor.percent) / max(1, daysBetween(anchor.day, today))`；不足 2 个不同日期或增量 ≤ 0 时为 `null` |
| 本周进度 `weekPercent` | 找到 `day <= today - 7` 的最近快照；没有则为 `null`；否则 `max(0, (current - 该快照.percent) / daysBetween(该快照.day, today) × 7)`，折算成 7 天口径 |
| 预计完成日 `predictedDate` | `pacePerDay` 为空时为 `null`；否则 `today + ceil((1 - current) / pacePerDay)` 天；超过 1825 天也记为 `null`（按当前速度难以完成） |
| 按当前速度读完一本 `secondsPerFullBook` | `bookSeconds / current`（累计时长，含定计划前）；`current < 0.01` 或 `bookSeconds < 60` 时为 `null` |
| 今日还需时间 | `secondsPerFullBook × todayRemaining`，四舍五入到秒；无速度为 `null` |
| 剩余总时间 | `secondsPerFullBook × (1 - current)`；无速度为 `null` |
| 落后/超前天数 | `daysBetween(targetDate, predictedDate)` 的绝对值；预计晚于目标为落后，早于目标为超前 |

### 4.3 状态

优先级从高到低：

| 状态 | 条件 | 文案 |
|---|---|---|
| `done` | `current >= 0.99` | 已完成 |
| `overdue` | `targetDate < today` 且未完成 | 已超期 N 天 |
| `unknown` | `predictedDate == null` | 再读几天可估算 |
| `behind` | `predictedDate > targetDate` | 落后 N 天 |
| `ahead` | `predictedDate < targetDate` | 超前 N 天 |
| `on-track` | `predictedDate == targetDate` | 按计划 |

- `overdue` 时今日目标仍按剩余天数 1 计算，即「今天读完剩余」；界面同时保留预计完成日。
- `done` 后不再显示今日目标与提醒细条，计划保留在报告页，可手动移除。

### 4.4 纯函数归属

`shared/reading-plan.ts` 集中放推算逻辑，主进程与渲染层共用，直接单测：

- `daysBetween(fromDay, toDay)`、`addDays(day, n)`：按本地日期串计算，内部用 UTC 零点，避开夏令时。
- `dailyTargetPercent(current, targetDate, today)`、`todayRemainingPercent(...)`。
- `planPace(snapshots, current, today)` → `{ pacePerDay, weekPercent }`。
- `predictFinishDate(today, current, pacePerDay)`。
- `planStatusOf({ current, targetDate, today, predictedDate })` → `{ status, dayDelta }`。
- `targetPositionOf(percent, kind, chapterCount, totalPages)`。
- `crossedTodayTarget(prevPercent, nextPercent, targetPercent)`。

---

## 5. 目标位置

### 5.1 文本书

- `chapterCount = max(1, 可读章节数)`；可读章节与阅读器一致，取 `href <> ''` 的章节，不用 `books.chapter_count`。
- `chapterIndex = min(chapterCount - 1, floor(percent × chapterCount))`，0 起。
- `chapterFraction = percent × chapterCount - chapterIndex`，夹到 0–1。
- 显示「第 N 章 · 章内 X%（全书 Y%）」。
- 只有阅读器内目标章等于当前章时，才用当前排版页数折算「本章约第 P 页」；跨章不显示页码。

### 5.2 漫画 / PDF

- `totalPages = max(1, href <> '' 的章节数)`，与漫画阅读器的页数口径一致。
- `page = min(totalPages, max(1, ceil(percent × totalPages)))`。
- 显示「第 P 页 / 共 M 页」。

---

## 6. API

### 6.1 类型

```ts
export type ReadingPlanStatus =
  | 'on-track'
  | 'ahead'
  | 'behind'
  | 'overdue'
  | 'done'
  | 'unknown'

export type ReadingTargetPosition =
  | { kind: 'chapter'; chapterIndex: number; chapterFraction: number }
  | { kind: 'page'; page: number; total: number }

export type ReadingPlanView = {
  bookId: string
  title: string
  kind: BookKind
  percent: number
  targetDate: string
  todayTargetPercent: number
  todayRemainingPercent: number
  /** 无时长数据时为 null；按当前速度外推的整本时长 */
  secondsPerFullBook: number | null
  todayRemainingSeconds: number | null
  remainingSeconds: number | null
  /** 最近 30 天日均进度；无法估算为 null */
  pacePerDay: number | null
  /** 近 7 天进度百分比，0–1；无更早快照为 null */
  weekPercent: number | null
  /** 预计完成日；无法估算为 null */
  predictedDate: string | null
  status: ReadingPlanStatus
  /** 落后 / 超前 / 超期天数；其余状态为 0 */
  dayDelta: number
  position: ReadingTargetPosition
}

export type ReadingPlanCandidate = {
  bookId: string
  title: string
  kind: BookKind
  percent: number
}

export type ReadingPlanList = {
  plans: ReadingPlanView[]
  candidates: ReadingPlanCandidate[]
}

export type ReadingAnchor = {
  chapterId: number | null
  cfi: string
  percent: number
}

export type ReadingAnchorState = {
  /** 上次真正阅读的位置；从未读过为 null */
  anchor: ReadingAnchor | null
  /** 今天是否已经忽略过这本书的远端跳转提示 */
  ignoredToday: boolean
}
```

### 6.2 IPC

新增（同步 `shared/ipc.ts` → `API_SHAPE` 与 preload）：

- `reading.planList()` → `ReadingPlanList`
- `reading.planSet(bookId, targetDate)` → `ReadingPlanView`
- `reading.planRemove(bookId)` → `void`
- `reading.planStatus(bookId)` → `ReadingPlanView | null`
- `reading.anchorGet(bookId)` → `ReadingAnchorState`：优先读 `reading_anchors`，没有则回退 `reading_progress`（老库升级后第一本书也能用）
- `reading.settle(bookId, chapterId, cfi, percent)` → `void`：推进当前位置、锚点与当天快照；「连续读满 30 秒」与「确认更新进度」共用
- `reading.jumpIgnore(bookId)` → `void`：记录「今天已忽略」

校验（主进程）：

- 书必须存在；`targetDate` 必须是 `YYYY-MM-DD` 且不早于今天。
- `percent >= 0.99` 时拒绝建计划，返回「这本书已经读完了，不需要计划」。
- 修改已有计划时保留 `created_at`，只更新 `target_date` 与 `updated_at`。
- `planRemove` 幂等。
- `planList` 中计划按 `target_date` 升序；候选为 `status = 'reading'` 且没有计划的书，按 `last_opened_at` 倒序，最多 20 本。

---

## 7. 远端跳转与阅读锚点

### 7.1 要解决的问题

目录、书签、搜索、引用都是「跳过去看一眼」的显式动作。这种动作既不该悄悄把续读位置挪走，也不该推进阅读计划 —— 但用户确实需要临时跳过去查一段，再回到刚才读的地方。

### 7.2 距离口径

只在**显式跳转**时判定，正常翻页与滚动不经过这道闸：

- 跨章一律算远（文本书一章远不止两页）。
- 同章按排版页比较：`|目标页 - 当前页| > 2` 算远。
- 页码算不出来（引用 / 搜索只给了摘录、分页器还没就位）按「不远」处理：宁可少打扰一次，也不要拿一个猜出来的页数弹窗。

判为远跳**只做一件事**：把位置跳过去、进入「随便看看」，不弹窗。提示留到真正要结算进度时。

### 7.3 提示时机与三种选择

远跳之后在目标位置**连续读满 30 秒**（`PLAN_TOUCH_MS`）、且当前位置仍远离锚点时，结算前弹「把阅读进度更新到这里？」：

| 选择 | 行为 |
|---|---|
| 更新进度 | 结算把位置、锚点与计划快照一起前移到当前位置 |
| 当天忽略 | 保持原进度与锚点不动；今天不再提示这本书，继续读也不写进度 |
| 回到阅读位置 | 回到锚点，进度不变 |
| 关掉提示（Esc / 关闭 / 点遮罩） | 保持现状；再读满一段会重新问一次 |

- 提示问的是「进度要不要跟过来」，不是「能不能跳」——进章节的当下就问，等于拦住了一次正常浏览。
- 弹窗文案带上锚点位置（`第 N 章 · 全书 X%`），让用户知道「上次读到哪」再决定。
- 还没读满 30 秒、或用户已自己翻回锚点附近（同章 ≤2 页）时，静默结算，不打扰。
- 还没有锚点（第一次打开、从未读过）时不进入「随便看看」，按普通阅读结算。
- 弹窗打开期间暂停阅读计时：那一段是在做选择，不是在读书。

### 7.4 随便看看状态

远跳后立即进入「随便看看」（`wander`），直到确认更新进度或回到锚点：

- 顶栏出现「回到阅读位置」按钮，鼠标悬停显示锚点位置。
- 这段时间不写 `reading_progress`：退出后重新打开书回到锚点，而不是跳转位置。
- 点「回到阅读位置」：同章直接 `goToCfi`；跨章走 pending，等新文档就位再定位；随后恢复正常的进度写入。
- 读满 30 秒弹出提示；选「更新进度」即把锚点前移到当下，自动退出「随便看看」——用户在这里读进去了，这里就是新的阅读位置。
- 已在「随便看看」里继续跳时不再重复进入判定，但读满仍会按上述时机问一次。

### 7.5 持久化

- 「当天忽略」按书 + 本地日期存库，重启应用后当天仍然生效，第二天自动恢复提示。
- 锚点只在 `settle` 时前移，不设过期时间；即使隔很久再打开，也仍能回到上次真正读的位置（如果那章还在书里）。

---

## 8. 界面

### 8.1 报告页「阅读计划」区

位置：洞察卡之后、年历之前。

- 已定计划：每行显示书名、目标日期、今日目标位置、状态标签、预计完成日、本周进度、今日还需时间；操作「改计划」「移除」。
- 在读未计划：一个下拉选择在读的书 + 「定计划」按钮；没有候选时显示「没有可定计划的在读图书」。
- 点击书名打开阅读器。
- 任何增删改后重新拉取 `planList`。

### 8.2 阅读器计划细条

- 位置：阅读器顶栏下方；文字书与漫画阅读器都挂载。
- 只在有计划且状态不是 `done` 时显示；专注模式隐藏。
- 左侧：今日目标位置（章节 + 百分比或页码）。
- 中间：`还差 8% · 约 18 分钟` 或 `今日已完成`。
- 右侧：状态标签（按计划 / 落后 2 天 / 超前 1 天 / 已超期 3 天）、`改计划`、`收起`。
- `收起` 只对本次阅读生效；重新打开书再出现。
- 翻页时用「当前进度」与「计划进度」的较大值本地重算今日目标、还差多少与时间，不额外发 IPC；翻回去重读不会让计划倒退。
- 数据流：打开书时调 `reading.planStatus(bookId)`，为空则不显示；之后用 `shared/reading-plan.ts` 的纯函数按当前进度重算展示；改计划后重新拉取。
- 无时长数据时隐藏时间，只显示进度。
- 首次跨过今日目标时，轻提示一次「今日阅读目标已完成」，约 6 秒；打开书时已经超过目标则不提示。

### 8.3 改计划弹窗

- 文字书与漫画共用一个弹窗组件。
- 只有目标日期输入（`min = 今天`）、保存、移除、取消。
- 保存成功后就地刷新细条；移除后细条消失。

---

## 9. 边界

| 情况 | 行为 |
|---|---|
| 目标日期已过且未完成 | 状态 `overdue`；今日目标 = 读完剩余；仍显示预计完成日 |
| 没有进度历史 | 节奏与预计完成日为 `null`，文案「再读几天可估算」；今日目标仍可算 |
| 重读导致进度回退 | 快照取当天最大值，计划进度取历史最大值，节奏按单调前沿计算，不出现负节奏 |
| 目录里随便跳章 / 翻到末尾看一眼 | 位置先过去、进度不跟；读满 30 秒才问是否更新，计划进度在此之前不变 |
| 当天已忽略后又跳 | 不再询问，直接进入「随便看看」，顶栏保留「回到阅读位置」 |
| 远跳后自己翻回锚点附近 | 同章 ≤2 页内视为回到原位，按普通阅读静默结算 |
| 锚点所在章节已不在书里 | 不弹提示；也不显示「回到阅读位置」（定位不到就不假装能回） |
| 已完成的书 | 不允许新建计划；已有计划转为 `done`，细条隐藏 |
| 删除书 | 计划、锚点、忽略记录与每日快照级联删除；阅读时长按阅读报告 spec 保留 |
| 目标日期设为今天 | `daysLeft = 1`，今日目标为 100%；细条提示今日读完 |
| 计划修改 | `created_at` 不变；今日目标按新日期重算 |

---

## 10. 测试

| 层 | 覆盖 |
|---|---|
| 单元 | 今日目标（含已过期、已完成）、节奏（不足两天、零增量、跨月）、本周进度、预计完成日、落后/超前天数、章节与页码换算、时间估算为空的分支；`isFarJump` 的跨章 / 同章 ≤2 页 / 同章 >2 页 / 页码未知 |
| 迁移 | `migrate.test.ts` 断言 v12 两张表、复合主键、索引、级联；v13 的 `reading_anchors` 与 `reading_jump_ignores` |
| e2e 计划 | 报告页给在读的书定计划 → 打开书出现细条 → 改日期后细条更新 → 重启应用计划仍在 → 移除后细条消失 |
| e2e 远端跳转 | 目录跨章不弹窗、直接进入「随便看看」→ 读满 30 秒才问「要不要更新进度」→ 当天忽略后进度不变、可「回到阅读位置」→ 重开应用当天仍不提示；选「更新进度」后锚点前移到新章 |
| 回归 | 无计划的书不出现细条；阅读器翻页与保存进度不受影响；正常翻页不触发远端跳转提示 |

「首次达成目标提示」用纯函数 `crossedTodayTarget(prevPercent, nextPercent, targetPercent)` 单测，e2e 只验证细条状态。

---

## 11. 分期

| 刀 | 内容 |
|---|---|
| 1 | v12 迁移、每日进度快照、计划 CRUD 主进程与 IPC、迁移测试 |
| 2 | 推算纯函数（今日目标、节奏、预计完成、位置换算）与单测 |
| 3 | 报告页「阅读计划」区与改计划弹窗 |
| 4 | 阅读器细条、达成提示、改动刷新与 e2e |
| 5 | v13 锚点与忽略记录、远端跳转提示、「回到阅读位置」与 e2e |

---

## 12. 决策记录

| 决策 | 选择 | 原因 |
|---|---|---|
| 计划主形态 | 设完成日期，反推每日目标 | 最贴近「计划什么时候读完」；每日目标自动适配落后与超前 |
| 目标表达 | 文本书章节 + 百分比；漫画/PDF 页码 | 文本书页码随排版变化，给页码会立刻失效 |
| 节奏来源 | 每日进度快照 | 现有进度是覆盖写，没有历史；时长只能算速度，算不出进度节奏 |
| 派生数据 | 不落库，每次现算 | 目标日期、当前进度、时长一变，派生指标就过期；避免对账 |
| 提醒形态 | 顶栏下可收起细条 + 首次达成轻提示 | 不打断阅读，又能随时看见差距；不做系统通知 |
| 时间估算 | 按当前速度外推整本时长 | 不引入字数/页数速度模型；没有数据就显示为空，不猜 |
| 计划入口 | 报告页管理 + 阅读器细条内修改 | 设置不散落到书架卡片；阅读中也能就地调整 |
| 远端跳转判定 | 只标显式跳转，跨章或同章 >2 页 | 翻页是线性阅读，判定只会影响「要不要进入随便看看」 |
| 提示时机 | 读满 30 秒、真要结算时才问 | 进入就弹等于拦住正常浏览；读满一段再问，问的是「进度要不要跟过来」 |
| 返回锚点 | 上次真正阅读的位置，长期保留 | 「跳到哪了」和「读到哪了」是两件事，续读位置不该被一次查看覆盖 |
| 忽略持久化 | 按书 + 本地日期 | 用户说「今天别问了」就该管到明天；换一天重新提醒 |

