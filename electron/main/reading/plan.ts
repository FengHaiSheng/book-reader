import type Database from 'better-sqlite3'
import { addDays, localDay } from '@shared/reading'
import {
  dailyTargetPercent,
  estimateFullBookSeconds,
  estimateSeconds,
  planPace,
  planStatusOf,
  predictFinishDate,
  remainingPages,
  targetPositionOf,
  type PlanSnapshot
} from '@shared/reading-plan'
import { appError } from '@shared/errors'
import type {
  BookKind,
  ReadingPlanCandidate,
  ReadingPlanList,
  ReadingPlanView
} from '@shared/types'

type BookRow = { id: string; title: string; kind: string; filePath: string }
type PlanRow = { targetDate: string }

const DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/

function kindOf(value: string): BookKind {
  return value === 'comic' ? 'comic' : 'text'
}

function getBook(db: Database.Database, bookId: string): BookRow | null {
  const row = db
    .prepare('SELECT id, title, kind, file_path AS filePath FROM books WHERE id = ?')
    .get(bookId) as BookRow | undefined
  return row ?? null
}

function currentPercent(db: Database.Database, bookId: string): number {
  const row = db.prepare('SELECT percent FROM reading_progress WHERE book_id = ?').get(bookId) as
    | { percent: number }
    | undefined
  return row?.percent ?? 0
}

/**
 * 计划用的进度：历史上到达过的最大进度，而不是「当前停留位置」。
 *
 * 用户翻回第 2 章重读时，书架的位置应该退回去，但计划不该跟着回退 ——
 * 这本书已经读到过 66% 了。快照只在真正读满 30 秒时写入（见 planTouch），
 * 所以目录里随便跳章不会把这个数字推高。
 */
function planProgressPercent(db: Database.Database, bookId: string): number {
  const row = db
    .prepare('SELECT MAX(percent) AS percent FROM reading_progress_daily WHERE book_id = ?')
    .get(bookId) as { percent: number | null }
  if (row.percent === null) return currentPercent(db, bookId)
  return Math.min(1, Math.max(0, row.percent))
}

function readableChapterCount(db: Database.Database, bookId: string): number {
  const row = db
    .prepare("SELECT COUNT(*) AS count FROM chapters WHERE book_id = ? AND href <> ''")
    .get(bookId) as { count: number }
  return row.count
}

function bookSeconds(db: Database.Database, bookId: string): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(seconds), 0) AS seconds FROM reading_time WHERE book_id = ?')
    .get(bookId) as { seconds: number }
  return row.seconds
}

/** 阅读器上次排版出来的「每章页数」：文字书的全书页数按它 × 章节数折算。 */
function pagesPerChapter(db: Database.Database, bookId: string): number | null {
  const row = db
    .prepare('SELECT value FROM settings WHERE key = ?')
    .get(`reader.pages.${bookId}`) as { value: string } | undefined
  const pages = Number(row?.value)
  return Number.isFinite(pages) && pages >= 1 ? Math.floor(pages) : null
}

/** 今天开始前已经读完的进度。今天还没读过时就是计划进度本身。 */
function progressBeforeToday(
  db: Database.Database,
  bookId: string,
  today: string
): number | null {
  const row = db
    .prepare(
      `SELECT MAX(percent) AS percent FROM reading_progress_daily
       WHERE book_id = ? AND day < ?`
    )
    .get(bookId, today) as { percent: number | null }
  if (row.percent === null) return null
  return Math.min(1, Math.max(0, row.percent))
}

/** 最近 30 天的进度快照。今天没有真正的阅读就不会有今天的行，不拿当前进度补。 */
function recentSnapshots(
  db: Database.Database,
  bookId: string,
  today: string
): PlanSnapshot[] {
  return db
    .prepare(
      `SELECT day, percent FROM reading_progress_daily
       WHERE book_id = ? AND day >= ? ORDER BY day`
    )
    .all(bookId, addDays(today, -29)) as PlanSnapshot[]
}

export function buildPlanView(
  db: Database.Database,
  bookId: string,
  now: number
): ReadingPlanView | null {
  const plan = db
    .prepare('SELECT target_date AS targetDate FROM reading_plans WHERE book_id = ?')
    .get(bookId) as PlanRow | undefined
  if (!plan) return null
  const book = getBook(db, bookId)
  if (!book) return null

  const today = localDay(new Date(now))
  const current = planProgressPercent(db, bookId)
  const snapshots = recentSnapshots(db, bookId, today)
  const { pacePerDay, weekPercent } = planPace(snapshots, current, today)
  const predictedDate = predictFinishDate(today, current, pacePerDay)
  const { status, dayDelta } = planStatusOf({
    current,
    targetDate: plan.targetDate,
    today,
    predictedDate
  })

  /**
   * 今日目标以「今天开始前」的进度为基准：拿此刻进度现算的话，
   * 每读一页目标就往前挪一截，永远追不上。
   */
  const todayStartPercent = progressBeforeToday(db, bookId, today) ?? current
  const todayTargetPercent = dailyTargetPercent(todayStartPercent, plan.targetDate, today)
  const todayRemainingPercent = Math.max(0, todayTargetPercent - current)
  const fullBook = estimateFullBookSeconds(bookSeconds(db, bookId), current)
  const kind = kindOf(book.kind)
  const pageCount = readableChapterCount(db, bookId)
  /**
   * PDF 在库里仍是 text（正文从页文本抽取），但它的章节就是页，页码是文件固定的。
   * 计划按页展示更贴近用户手里的 PDF；文本书仍按章节折算。
   */
  const paged = kind === 'comic' || /\.pdf$/i.test(book.filePath)
  // 今日还需读多少页：漫画 / PDF 一章就是一页，文字书按上次排版的每章页数折算
  const pagesPer = paged ? 1 : pagesPerChapter(db, bookId)
  const totalPages = pagesPer === null ? null : pagesPer * Math.max(1, pageCount)
  const todayRemainingPages =
    totalPages === null ? null : remainingPages(todayRemainingPercent, totalPages)

  return {
    bookId,
    title: book.title,
    kind,
    percent: current,
    targetDate: plan.targetDate,
    todayStartPercent,
    todayTargetPercent,
    todayRemainingPercent,
    todayRemainingPages,
    secondsPerFullBook: fullBook,
    todayRemainingSeconds: estimateSeconds(fullBook, todayRemainingPercent),
    remainingSeconds: estimateSeconds(fullBook, 1 - current),
    pacePerDay,
    weekPercent,
    predictedDate,
    status,
    dayDelta,
    // 文本书按可读章节折算，漫画 / PDF 按页；两种口径与各自阅读器一致
    position: targetPositionOf(todayTargetPercent, paged ? 'comic' : 'text', pageCount, pageCount)
  }
}

/**
 * 建立或修改计划。
 *
 * 只存目标日期；今日目标、节奏、预计完成日全部每次现算。
 * 修改已有计划时保留 created_at，只改 target_date —— 计划的「起始时刻」不该被改日期重置。
 */
export function planSet(
  db: Database.Database,
  bookId: string,
  targetDate: string,
  now: number
): ReadingPlanView {
  const book = getBook(db, bookId)
  if (!book) throw appError('UNKNOWN', '这本书不在书库里，无法定计划')

  const today = localDay(new Date(now))
  if (!DAY_PATTERN.test(targetDate) || addDays(targetDate, 0) !== targetDate) {
    throw appError('UNKNOWN', '目标日期格式不对，请重新选择')
  }
  if (targetDate < today) throw appError('UNKNOWN', '目标日期不能早于今天')

  const percent = currentPercent(db, bookId)
  if (planProgressPercent(db, bookId) >= 0.99) {
    throw appError('UNKNOWN', '这本书已经读完了，不需要计划')
  }

  db.prepare(
    `INSERT INTO reading_plans (book_id, target_date, created_at, updated_at)
     VALUES (@bookId, @targetDate, @now, @now)
     ON CONFLICT(book_id) DO UPDATE SET
       target_date = excluded.target_date,
       updated_at = excluded.updated_at`
  ).run({ bookId, targetDate, now })

  // 定计划的当天就留一个节奏样本，否则最早也要等第二次阅读才有历史
  db.prepare(
    `INSERT INTO reading_progress_daily (book_id, day, percent, updated_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(book_id, day) DO UPDATE SET
       percent = MAX(percent, excluded.percent),
       updated_at = excluded.updated_at`
  ).run(bookId, today, percent, now)

  const view = buildPlanView(db, bookId, now)
  if (view === null) throw appError('UNKNOWN', '计划没有保存成功')
  return view
}

/** 幂等：没有计划时也返回成功。 */
export function planRemove(db: Database.Database, bookId: string): void {
  db.prepare('DELETE FROM reading_plans WHERE book_id = ?').run(bookId)
}

export function planStatus(
  db: Database.Database,
  bookId: string,
  now: number
): ReadingPlanView | null {
  return buildPlanView(db, bookId, now)
}

/** 已定计划按目标日期升序；候选是在读且没有计划的书，按最近打开倒序。 */
export function planList(db: Database.Database, now: number): ReadingPlanList {
  const planned = db
    .prepare('SELECT book_id AS bookId FROM reading_plans ORDER BY target_date ASC')
    .all() as { bookId: string }[]

  const plans: ReadingPlanView[] = []
  for (const row of planned) {
    const view = buildPlanView(db, row.bookId, now)
    if (view !== null) plans.push(view)
  }

  const candidates = db
    .prepare(
      `SELECT b.id AS bookId, b.title, b.kind, COALESCE(p.percent, 0) AS percent
       FROM books b
       LEFT JOIN reading_progress p ON p.book_id = b.id
       WHERE b.status = 'reading'
         AND NOT EXISTS (SELECT 1 FROM reading_plans rp WHERE rp.book_id = b.id)
       ORDER BY COALESCE(b.last_opened_at, b.added_at) DESC
       LIMIT 20`
    )
    .all() as { bookId: string; title: string; kind: string; percent: number }[]

  return {
    plans,
    candidates: candidates.map(
      (row): ReadingPlanCandidate => ({
        bookId: row.bookId,
        title: row.title,
        kind: kindOf(row.kind),
        percent: row.percent
      })
    )
  }
}
