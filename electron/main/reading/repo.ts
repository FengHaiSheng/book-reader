import type Database from 'better-sqlite3'
import {
  addDays,
  bestReadingDay,
  localDay,
  readingStreak
} from '@shared/reading'
import type { ReadingBookTime, ReadingDay, ReadingStats } from '@shared/types'

/** 年份只接受这个区间；越界或非整数都回落到当前年份，不报错。 */
const YEAR_MIN = 1970
const YEAR_MAX = 3000

function resolveYear(input: number | undefined, fallback: number): number {
  if (input === undefined) return fallback
  if (!Number.isInteger(input) || input < YEAR_MIN || input > YEAR_MAX) return fallback
  return input
}

/**
 * 累加写，不是覆盖写 —— 这是本表与 reading_progress 最大的不同。
 *
 * 渲染层会分批上报增量，所以必须按「天 + 书」相加；日期串由主进程生成（它是主键的一部分）。
 * 空 bookId 进早期记录桶：升级前的数据无法追溯书籍归属，如实标出来，不猜。
 * 同一时刻的重复投递会真的把秒数记两遍，所以调用方要 `await` 成功后才清本地增量（见 tracker）。
 */
export function addReadingSeconds(
  db: Database.Database,
  bookId: string,
  seconds: number,
  now: number
): void {
  const amount = Math.floor(seconds)
  if (!Number.isFinite(amount) || amount <= 0) return
  const owner = typeof bookId === 'string' ? bookId.trim() : ''
  db.prepare(
    `INSERT INTO reading_time (day, book_id, seconds, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(day, book_id) DO UPDATE SET
       seconds = seconds + excluded.seconds,
       updated_at = excluded.updated_at`
  ).run(localDay(new Date(now)), owner, amount, now)
}

type BookRow = { bookId: string; seconds: number; title: string | null }

function listBooks(db: Database.Database, year: number): ReadingBookTime[] {
  const rows = db
    .prepare(
      `SELECT r.book_id AS bookId, SUM(r.seconds) AS seconds, b.title AS title
       FROM reading_time r
       LEFT JOIN books b ON b.id = r.book_id
       WHERE r.day LIKE ?
       GROUP BY r.book_id`
    )
    .all(`${year}-%`) as BookRow[]

  const books: ReadingBookTime[] = []
  let removed: ReadingBookTime | null = null
  for (const row of rows) {
    if (row.seconds <= 0) continue
    if (row.bookId === '') {
      books.push({
        key: 'legacy',
        bookId: null,
        title: '早期记录（未分书）',
        seconds: row.seconds
      })
    } else if (row.title === null) {
      // 书删了但时长留着：合并成一行，避免逐本出现「已删除的书」
      if (removed === null) {
        removed = { key: 'removed', bookId: null, title: '已删除的书', seconds: row.seconds }
        books.push(removed)
      } else {
        removed.seconds += row.seconds
      }
    } else {
      books.push({ key: row.bookId, bookId: row.bookId, title: row.title, seconds: row.seconds })
    }
  }
  books.sort((a, b) => b.seconds - a.seconds)
  return books
}

function listYears(db: Database.Database, currentYear: number): number[] {
  const rows = db
    .prepare('SELECT DISTINCT substr(day, 1, 4) AS year FROM reading_time')
    .all() as { year: string }[]
  const years = new Set<number>([currentYear])
  for (const row of rows) {
    const value = Number(row.year)
    if (Number.isInteger(value) && value >= YEAR_MIN && value <= YEAR_MAX) years.add(value)
  }
  return [...years].sort((a, b) => b - a)
}

/**
 * 年历、按书分布与全部汇总。
 *
 * 聚合放在 SQL 里；连续天数、日均、最佳单日这些业务规则走 `shared/reading.ts`，
 * 主进程与渲染层共用同一份实现。日期串一律走 `localDay` / `addDays`，
 * 不用 SQLite 的 `date('now')` —— 东八区晚上用 UTC 算会整体错一天。
 */
export function readingStats(
  db: Database.Database,
  year: number | undefined,
  now: number
): ReadingStats {
  const date = new Date(now)
  const currentYear = date.getFullYear()
  const selected = resolveYear(year, currentYear)
  const today = localDay(date)
  const last7Start = addDays(today, -6)
  const prev7Start = addDays(today, -13)
  const prev7End = addDays(today, -6)

  const days = db
    .prepare(
      `SELECT day, SUM(seconds) AS seconds
       FROM reading_time WHERE day LIKE ?
       GROUP BY day ORDER BY day`
    )
    .all(`${selected}-%`) as ReadingDay[]

  const sums = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN day = @today THEN seconds ELSE 0 END), 0) AS today,
              COALESCE(SUM(CASE WHEN day >= @last7Start AND day <= @today THEN seconds ELSE 0 END), 0) AS last7,
              COALESCE(SUM(CASE WHEN day >= @prev7Start AND day < @prev7End THEN seconds ELSE 0 END), 0) AS prev7,
              COALESCE(SUM(seconds), 0) AS total
       FROM reading_time`
    )
    .get({ today, last7Start, prev7Start, prev7End }) as {
    today: number
    last7: number
    prev7: number
    total: number
  }

  const active = db
    .prepare(
      `SELECT day, SUM(seconds) AS seconds
       FROM reading_time GROUP BY day HAVING SUM(seconds) > 0 ORDER BY day`
    )
    .all() as ReadingDay[]

  return {
    year: selected,
    years: listYears(db, currentYear),
    days,
    today: sums.today,
    last7: sums.last7,
    prev7: sums.prev7,
    total: sums.total,
    activeDays: active.length,
    bestDay: bestReadingDay(active),
    streak: readingStreak(active, today),
    books: listBooks(db, selected)
  }
}
