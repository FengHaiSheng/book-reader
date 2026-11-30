import type {
  ReadingBookTime,
  ReadingDay,
  ReadingPlanStatus,
  ReadingTargetPosition
} from '@shared/types'
import { localDay } from '@shared/reading'

/** 时长的中文写法：秒 / 分钟 / 小时+分 */
export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds))
  if (total < 60) return `${total} 秒`
  const minutes = Math.floor(total / 60)
  if (minutes < 60) return `${minutes} 分钟`
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return rest === 0 ? `${hours} 小时` : `${hours} 小时 ${rest} 分`
}

/** 热力档位，共五档（0–4）。阈值按「这天读了多久」定，不按相对排名。 */
export function warmLevel(seconds: number): number {
  if (seconds <= 0) return 0
  if (seconds < 10 * 60) return 1
  if (seconds < 30 * 60) return 2
  if (seconds < 60 * 60) return 3
  return 4
}

export type HeatCell = {
  /** React key。补白格没有日期，用位置序号 */
  key: string
  /** YYYY-MM-DD；补白格为 null */
  day: string | null
  seconds: number
  level: number
  isToday: boolean
}

function daysInYear(year: number): number {
  const start = new Date(year, 0, 1).getTime()
  const end = new Date(year + 1, 0, 1).getTime()
  return Math.round((end - start) / 86_400_000)
}

/**
 * 年历格子。
 *
 * 布局是 `grid-template-rows: repeat(7, …)` + `grid-auto-flow: column`，
 * 所以格子必须按「一列一周、周一起头」的顺序铺出来：
 * 先补上 1 月 1 日之前那几个空位，再补末尾凑满最后一周的空位。
 */
export function heatmapCells(
  year: number,
  days: readonly ReadingDay[],
  today: string
): HeatCell[] {
  const secondsByDay = new Map(days.map((item) => [item.day, item.seconds]))
  const total = daysInYear(year)
  // getDay() 的 0 是周日，想让周一落在第 0 行就得挪一格
  const lead = (new Date(year, 0, 1).getDay() + 6) % 7
  const cellCount = Math.ceil((lead + total) / 7) * 7

  const cells: HeatCell[] = []
  for (let i = 0; i < cellCount; i += 1) {
    const offset = i - lead
    if (offset < 0 || offset >= total) {
      cells.push({ key: `pad-${i}`, day: null, seconds: 0, level: 0, isToday: false })
      continue
    }
    const day = localDay(new Date(year, 0, 1 + offset))
    const seconds = secondsByDay.get(day) ?? 0
    cells.push({ key: day, day, seconds, level: warmLevel(seconds), isToday: day === today })
  }
  return cells
}

export type MonthMarker = {
  key: string
  month: number
  /** 该月 1 日落在第几列（0 起） */
  column: number
  /** 从本月列到下一月列之间的列数，用于 grid-column: span */
  span: number
}

/**
 * 年历的月份标签位置。
 *
 * 年历是一列一周，所以月份标签必须按「1 日所在列」对齐；
 * 标签跨度到下一个月的列，避免最后几周没有归属。
 */
export function monthMarkers(year: number): MonthMarker[] {
  const total = daysInYear(year)
  const lead = (new Date(year, 0, 1).getDay() + 6) % 7
  const weeks = Math.ceil((lead + total) / 7)
  const jan1 = Date.UTC(year, 0, 1)
  const columns: number[] = []
  for (let month = 0; month < 12; month += 1) {
    const offset = Math.round((Date.UTC(year, month, 1) - jan1) / 86_400_000)
    columns.push(Math.floor((lead + offset) / 7))
  }
  return columns.map((column, index) => ({
    key: `month-${index + 1}`,
    month: index + 1,
    column,
    span: (index + 1 < 12 ? columns[index + 1]! : weeks) - column
  }))
}

export type TopBooks = {
  rows: ReadingBookTime[]
  /** 截断后剩余的部分；没有更多时为 null */
  rest: { count: number; seconds: number } | null
  totalSeconds: number
}

/** 按书分布取前 N 项，剩余合并成「其他 N 项」。占比分母含早期记录与已删除的书。 */
export function topBooks(books: readonly ReadingBookTime[], limit = 10): TopBooks {
  const sorted = [...books].sort((a, b) => b.seconds - a.seconds)
  const totalSeconds = sorted.reduce((sum, item) => sum + Math.max(0, item.seconds), 0)
  const rows = sorted.slice(0, limit)
  const restRows = sorted.slice(limit)
  const rest =
    restRows.length === 0
      ? null
      : {
          count: restRows.length,
          seconds: restRows.reduce((sum, item) => sum + Math.max(0, item.seconds), 0)
        }
  return { rows, rest, totalSeconds }
}

/** 百分比文案。0–1 转成整数百分比；不四舍五入出 100% 之外的值。 */
export function percentText(percent: number): string {
  return `${Math.round(Math.min(1, Math.max(0, percent)) * 100)}%`
}

/** 今日目标落点的中文写法。文本书给章节，漫画 / PDF 给页码。 */
export function positionText(position: ReadingTargetPosition): string {
  if (position.kind === 'page') {
    return `第 ${position.page} 页 / 共 ${position.total} 页`
  }
  return `第 ${position.chapterIndex + 1} 章 · 章内 ${percentText(position.chapterFraction)}`
}

/** 计划状态标签。dayDelta 只对落后 / 超前 / 超期有意义。 */
export function planStatusText(status: ReadingPlanStatus, dayDelta: number): string {
  if (status === 'done') return '已完成'
  if (status === 'overdue') return `已超期 ${dayDelta} 天`
  if (status === 'behind') return `落后 ${dayDelta} 天`
  if (status === 'ahead') return `超前 ${dayDelta} 天`
  if (status === 'unknown') return '再读几天可估算'
  return '按计划'
}
