# 阅读报告与阅读计划 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把设置页的阅读统计升级为一级「报告」页（按书时长、洞察、年历、分布），并在其上增加单本书的完成日期计划、每日目标与阅读器提醒。

**Architecture:** 先做 v11 迁移把 `reading_time` 重建为 `(day, book_id)` 复合主键，统计聚合仍在主进程 SQL，纯函数放 `shared/` 供主进程与渲染层共用；再做 v12 迁移增加 `reading_plans` 与 `reading_progress_daily`，计划派生指标每次现算，不落库。

**Tech Stack:** Electron + React 19 + TypeScript、better-sqlite3、vitest、Playwright。

**Specs:**
- `docs/superpowers/specs/2026-11-30-reading-report-design.md`
- `docs/superpowers/specs/2026-11-30-reading-plan-design.md`

---

## 文件结构

| 文件 | 职责 |
|---|---|
| `electron/main/store/migrations.ts` | v11 / v12 迁移 |
| `electron/main/reading/repo.ts` | 时长写入、统计聚合 |
| `electron/main/reading/plan.ts` | 计划 CRUD、计划视图组装、候选列表 |
| `electron/main/reader/repo.ts` | 保存进度时写每日快照 |
| `electron/main/ipc/reading.ts` | 统计与计划 IPC |
| `shared/ipc.ts` | 通道名与 `API_SHAPE` |
| `shared/reading.ts` | 日期运算、连续天数、日均、周对比、最佳单日 |
| `shared/reading-plan.ts` | 今日目标、节奏、预计完成、状态、位置换算 |
| `shared/types.ts` | `ReadingStats` 扩展、`ReadingPlan*` 类型 |
| `src/features/reading/stats.ts` | 展示计算：月份标签、Top 书、位置文案 |
| `src/pages/ReportPage.tsx` | 报告页 |
| `src/features/reading/PlanSection.tsx` | 报告页「阅读计划」区 |
| `src/features/reading/PlanDialog.tsx` | 改计划弹窗（报告页与阅读器共用） |
| `src/features/reader/PlanStrip.tsx` | 阅读器顶栏下方计划细条 |
| `src/features/reader/ReaderPage.tsx` | 上报 bookId、挂载细条、维护当前进度 |
| `src/features/reader/ComicReader.tsx` | 挂载细条 |
| `src/shell/Sidebar.tsx` | 四页导航与图标 |
| `src/App.tsx` | 渲染报告页 |
| `src/pages/SettingsPage.tsx` | 撤下统计区块 |
| `src/styles/base.css` | 报告页与细条样式 |
| `tests/migrate.test.ts` | v11 / v12 断言 |
| `tests/reading-stats.test.ts` | 统计展示纯函数 |
| `tests/reading-plan.test.ts` | 计划推算纯函数 |
| `e2e/settings.spec.ts` | 统计入口改到报告页 |
| `e2e/report.spec.ts` | 报告页与按书分布 |
| `CHANGELOG.md` / 功能清单 | 版本与能力同步 |

---

## Task 1: v11 迁移把 reading_time 按书拆分

**Files:** `electron/main/store/migrations.ts`、`tests/migrate.test.ts`

- [ ] 迁移 11 在事务内建 `reading_time_v11`、回填 `book_id=''`、换名、建索引。
- [ ] `addReadingSeconds(db, bookId, seconds, now)` 改成复合主键 UPSERT，空串进早期记录桶。
- [ ] 更新迁移测试最新版本到 12，并断言 v11 的列、主键、回填与索引。

```ts
{
  version: 11,
  up: (db) => {
    db.exec(`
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
    `)
  }
}
```

## Task 2: 统计纯函数

**Files:** `shared/reading.ts`、`shared/types.ts`、`tests/reading-stats.test.ts`

- [ ] 在 `shared/reading.ts` 增加 `parseDay`、`addDays`、`daysBetween`（UTC 零点）、`readingStreak`、`dailyAverageSeconds`、`weekDelta`、`bestReadingDay`。
- [ ] `ReadingStats` 扩展 `years / prev7 / activeDays / bestDay / streak / books`。

## Task 3: 统计聚合与 IPC

**Files:** `electron/main/reading/repo.ts`、`electron/main/ipc/reading.ts`、`electron/preload/index.ts`

- [ ] `readingStats(db, year, now)` 返回全部字段；非法年份回落当前年。
- [ ] `reading:stats` 接收可选年份；preload 与 `API_SHAPE` 同步。
- [ ] 阅读器 `flushReading` 上报 `bookId`；e2e 调用同步改签名。

## Task 4: 报告页与导航

**Files:** `src/features/reading/stats.ts`、`src/pages/ReportPage.tsx`、`src/shell/Sidebar.tsx`、`src/App.tsx`、`src/pages/SettingsPage.tsx`、`src/styles/base.css`

- [ ] `monthMarkers`、`topBooks`、`formatPosition` 纯函数。
- [ ] 报告页：年份选择、时长卡、洞察卡、年历（月/星期/图例/今天内描边/横向滚动）、按书分布、空态与错误重试。
- [ ] `PageId` 加 `report`，顺序 书架 / 报告 / 笔记 / 设置；新增柱状图图标。
- [ ] 设置页移除统计组件并删除文件。

## Task 5: v12 迁移与每日快照

**Files:** `electron/main/store/migrations.ts`、`electron/main/reader/repo.ts`、`tests/migrate.test.ts`

- [ ] 迁移 12 建 `reading_plans`、`reading_progress_daily` 与索引。
- [ ] `saveProgress` 同事务 upsert 当天 `MAX(percent)` 快照。

## Task 6: 计划推算纯函数

**Files:** `shared/reading-plan.ts`、`tests/reading-plan.test.ts`

- [ ] `dailyTargetPercent`、`todayRemainingPercent`、`planPace`、`predictFinishDate`、`planStatusOf`、`targetPositionOf`、`crossedTodayTarget`、`fullBookSeconds`。
- [ ] 覆盖已过期、已完成、无历史、重读回退、跨月。

## Task 7: 计划仓储与 IPC

**Files:** `electron/main/reading/plan.ts`、`electron/main/ipc/reading.ts`、`shared/ipc.ts`、`electron/preload/index.ts`、`shared/types.ts`

- [ ] `planList / planSet / planRemove / planStatus`；`planSet` 用 `IpcResult` 回传中文校验错误。
- [ ] 修改计划保留 `created_at`；建计划时写当天快照。

## Task 8: 报告页计划区与改计划弹窗

**Files:** `src/features/reading/PlanSection.tsx`、`src/features/reading/PlanDialog.tsx`、`src/pages/ReportPage.tsx`

- [ ] 已定计划行、在读未计划下拉、增删改后重拉。
- [ ] 弹窗只有日期、保存、移除、取消。

## Task 9: 阅读器计划细条

**Files:** `src/features/reader/PlanStrip.tsx`、`src/features/reader/ReaderPage.tsx`、`src/features/reader/ComicReader.tsx`、`src/styles/base.css`

- [ ] 打开书拉 `planStatus`；翻页用当前进度本地重算；`done` 或无计划不显示；专注模式隐藏。
- [ ] 首次跨过今日目标轻提示一次。

## Task 10: 文档与验证

**Files:** `CHANGELOG.md`、`docs/superpowers/specs/2026-11-03-feature-inventory.md`、`e2e/*`

- [ ] 版本 26.4.6；功能清单导航与报告入口。
- [ ] 更新设置页 e2e；新增报告页 e2e。
- [ ] 运行 `npx vitest run`、`npx tsc --noEmit`、`npm run build`（e2e 视环境）。
