import type { ReadingDay } from './types'

/**
 * 本地日期串（YYYY-MM-DD），reading_time.day 的主键形态。
 *
 * 用本地时间而不是 UTC：东八区用户晚上 8 点后写成 UTC 会记到「明天」，
 * 年历上今天那格也就不对了。主进程生成主键、渲染层判断「哪格是今天」共用这一个函数。
 */
export function localDay(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 日期串的算术一律走 UTC 零点。
 *
 * 本地 Date 在夏令时切换那天只有 23 或 25 小时，「加一天」会被算成同一天；
 * UTC 没有这个问题，而日期串本身只是日历上的一个刻度，不携带时区信息。
 */
export function parseDay(day: string): number {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number)
  return Date.UTC(year, month - 1, date)
}

function dayFromUtc(ms: number): string {
  const date = new Date(ms)
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

export function addDays(day: string, n: number): string {
  return dayFromUtc(parseDay(day) + n * 86_400_000)
}

/** to 晚于 from 为正，同一天为 0。 */
export function daysBetween(from: string, to: string): number {
  return Math.round((parseDay(to) - parseDay(from)) / 86_400_000)
}

/**
 * 连续阅读天数。
 *
 * 今天还没读时从昨天起算 —— 早上打开应用不该显示「断签」。
 * 昨天也没有记录才是 0。`longest` 是全时间最长连续段。
 */
export function readingStreak(
  days: readonly ReadingDay[],
  today: string
): { current: number; longest: number } {
  const active = [...new Set(days.filter((item) => item.seconds > 0).map((item) => item.day))].sort()

  let longest = 0
  let run = 0
  let prev: string | null = null
  for (const day of active) {
    run = prev !== null && daysBetween(prev, day) === 1 ? run + 1 : 1
    longest = Math.max(longest, run)
    prev = day
  }

  const set = new Set(active)
  let cursor = today
  if (!set.has(cursor)) {
    cursor = addDays(today, -1)
    if (!set.has(cursor)) return { current: 0, longest }
  }
  let current = 0
  while (set.has(cursor)) {
    current += 1
    cursor = addDays(cursor, -1)
  }
  return { current, longest }
}

/** 日均阅读秒数。没有任何有记录的日子时返回 0，而不是除零。 */
export function dailyAverageSeconds(total: number, activeDays: number): number {
  if (activeDays <= 0) return 0
  return total / activeDays
}

/** 本周相对上周的变化比例；上周为 0 时返回 null（不显示百分比）。 */
export function weekDelta(prev7: number, last7: number): number | null {
  if (prev7 <= 0) return null
  return (last7 - prev7) / prev7
}

/** 全时间单日最大秒数；并列取较近的一天。入参按日期升序即可。 */
export function bestReadingDay(days: readonly ReadingDay[]): ReadingDay | null {
  let best: ReadingDay | null = null
  for (const item of days) {
    if (item.seconds <= 0) continue
    if (best === null || item.seconds >= best.seconds) best = item
  }
  return best
}
