import type { BookKind, ReadingPlanStatus, ReadingTargetPosition } from './types'
import { addDays, daysBetween } from './reading'

/** 计划的每日进度快照。一天最多一条，取当天达到过的最大进度。 */
export type PlanSnapshot = { day: string; percent: number }

export type PlanPace = {
  pacePerDay: number | null
  weekPercent: number | null
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/** 剩余天数，含今天；已过期也按 1 算 —— 今天读完剩余就是最后的机会。 */
export function daysLeftOf(targetDate: string, today: string): number {
  return Math.max(1, daysBetween(today, targetDate) + 1)
}

/**
 * 今日应达到的全书进度。已完成的书直接是 1。
 *
 * `start` 是今天开始前读完的进度，不是此刻的进度。拿此刻进度现算的话，
 * 每读一页目标就往前挪一截，目标永远追不上，「今日已完成」也就永远到不了。
 */
export function dailyTargetPercent(
  start: number,
  targetDate: string,
  today: string
): number {
  const base = clamp01(start)
  if (base >= 0.99) return 1
  return clamp01(base + (1 - base) / daysLeftOf(targetDate, today))
}

export function todayRemainingPercent(
  start: number,
  targetDate: string,
  today: string
): number {
  return Math.max(0, dailyTargetPercent(start, targetDate, today) - clamp01(start))
}

/**
 * 进度折算成页数。
 *
 * 文字书没有固定页码，全书页数由调用方按当前排版估出来（每章页数 × 章节数）；
 * 漫画 / PDF 直接用总页数。向上取整，没有剩余时是 0。
 */
export function remainingPages(percent: number, totalPages: number): number {
  const total = Math.max(1, Math.floor(totalPages))
  const value = clamp01(percent)
  if (value <= 0) return 0
  return Math.min(total, Math.ceil(value * total))
}

/**
 * 最近 30 天的进度节奏与本周进度。
 *
 * 快照只包含「真正读过」的日子，今天没读就没有今天的行 —— 不能拿当前进度补一条，
 * 否则一次目录跳转会被算成今天的进度暴涨。节奏用窗口内最早的一条做锚点；
 * 不足两个不同日期、或进度没有增长时返回 null，不拿 0 冒充「每天读 0%」。
 */
export function planPace(
  snapshots: readonly PlanSnapshot[],
  current: number,
  today: string
): PlanPace {
  const byDay = new Map<string, number>()
  for (const snapshot of snapshots) {
    if (!Number.isFinite(snapshot.percent)) continue
    byDay.set(snapshot.day, Math.max(byDay.get(snapshot.day) ?? 0, snapshot.percent))
  }

  const sorted = [...byDay.entries()]
    .map(([day, percent]) => ({ day, percent }))
    .sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))
  const anchor = sorted[0]

  let pacePerDay: number | null = null
  if (sorted.length >= 2 && anchor) {
    const delta = clamp01(current) - anchor.percent
    if (delta > 0) {
      pacePerDay = delta / Math.max(1, daysBetween(anchor.day, today))
    }
  }

  let weekPercent: number | null = null
  const cutoff = addDays(today, -7)
  const older = sorted.filter((snapshot) => snapshot.day <= cutoff)
  const base = older[older.length - 1]
  if (base) {
    const span = Math.max(1, daysBetween(base.day, today))
    weekPercent = Math.max(0, ((clamp01(current) - base.percent) / span) * 7)
  }

  return { pacePerDay, weekPercent }
}

/** 按当前节奏预计哪天读完。超过 5 年也记为 null：按这个速度已经谈不上计划。 */
export function predictFinishDate(
  today: string,
  current: number,
  pacePerDay: number | null
): string | null {
  if (pacePerDay === null || !Number.isFinite(pacePerDay) || pacePerDay <= 0) return null
  const days = Math.ceil(Math.max(0, 1 - clamp01(current)) / pacePerDay)
  if (!Number.isFinite(days) || days > 1825) return null
  return addDays(today, days)
}

/** 状态优先级：已完成 > 已超期 > 无法估算 > 落后 / 超前 / 按计划。 */
export function planStatusOf(input: {
  current: number
  targetDate: string
  today: string
  predictedDate: string | null
}): { status: ReadingPlanStatus; dayDelta: number } {
  if (clamp01(input.current) >= 0.99) return { status: 'done', dayDelta: 0 }
  if (input.targetDate < input.today) {
    return { status: 'overdue', dayDelta: daysBetween(input.targetDate, input.today) }
  }
  if (input.predictedDate === null) return { status: 'unknown', dayDelta: 0 }
  if (input.predictedDate > input.targetDate) {
    return { status: 'behind', dayDelta: daysBetween(input.targetDate, input.predictedDate) }
  }
  if (input.predictedDate < input.targetDate) {
    return { status: 'ahead', dayDelta: daysBetween(input.predictedDate, input.targetDate) }
  }
  return { status: 'on-track', dayDelta: 0 }
}

/**
 * 目标进度落在哪。
 *
 * 文本书按可读章节折算，不用页码：页码随窗口与字号变化，给出来立刻失效。
 * 漫画 / PDF 的页码由文件固定，直接按总页数换算。
 */
export function targetPositionOf(
  percent: number,
  kind: BookKind,
  chapterCount: number,
  totalPages: number
): ReadingTargetPosition {
  const value = clamp01(percent)
  if (kind === 'comic') {
    const total = Math.max(1, totalPages)
    const page = Math.min(total, Math.max(1, Math.ceil(value * total)))
    return { kind: 'page', page, total }
  }
  const count = Math.max(1, chapterCount)
  const chapterIndex = Math.min(count - 1, Math.floor(value * count))
  const chapterFraction = Math.min(1, Math.max(0, value * count - chapterIndex))
  return { kind: 'chapter', chapterIndex, chapterFraction }
}

/** 第一次跨过今日目标：用于阅读器里的一次性提示。 */
export function crossedTodayTarget(
  prevPercent: number,
  nextPercent: number,
  targetPercent: number
): boolean {
  return prevPercent < targetPercent && nextPercent >= targetPercent
}

/** 按当前速度外推整本时长；进度太小或时长太少时不猜，返回 null。 */
export function estimateFullBookSeconds(
  bookSeconds: number,
  current: number
): number | null {
  if (current < 0.01 || bookSeconds < 60) return null
  return bookSeconds / current
}

/** 完成一段进度预计还要多久；没有整本速度时为 null。 */
export function estimateSeconds(fullBookSeconds: number | null, percent: number): number | null {
  if (fullBookSeconds === null) return null
  return Math.round(fullBookSeconds * Math.max(0, percent))
}
