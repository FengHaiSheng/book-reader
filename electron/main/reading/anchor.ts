import type Database from 'better-sqlite3'
import { localDay } from '@shared/reading'
import type { ReadingAnchor, ReadingAnchorState } from '@shared/types'

type AnchorRow = { chapterId: number | null; cfi: string; percent: number }

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

/**
 * 取阅读锚点。
 *
 * 锚点表为空时退回 reading_progress：升级前的书没有锚点，
 * 但「上次读到哪」本来就记在进度里，不该让用户第一次打开就失去返回点。
 */
export function anchorGet(
  db: Database.Database,
  bookId: string,
  now: number
): ReadingAnchorState {
  const anchor = db
    .prepare(
      'SELECT chapter_id AS chapterId, cfi, percent FROM reading_anchors WHERE book_id = ?'
    )
    .get(bookId) as AnchorRow | undefined

  let resolved: ReadingAnchor | null = null
  if (anchor) {
    resolved = { chapterId: anchor.chapterId, cfi: anchor.cfi, percent: anchor.percent }
  } else {
    const progress = db
      .prepare(
        'SELECT chapter_id AS chapterId, cfi, percent FROM reading_progress WHERE book_id = ?'
      )
      .get(bookId) as AnchorRow | undefined
    if (progress) {
      resolved = {
        chapterId: progress.chapterId,
        cfi: progress.cfi,
        percent: progress.percent
      }
    }
  }

  const ignore = db
    .prepare('SELECT day FROM reading_jump_ignores WHERE book_id = ?')
    .get(bookId) as { day: string } | undefined

  return {
    anchor: resolved,
    ignoredToday: ignore?.day === localDay(new Date(now))
  }
}

/**
 * 真正读到一个位置后结算。
 *
 * 一次事务里做三件事：更新当前位置（续读用）、推进锚点、给有计划的书补当天快照。
 * 与 saveProgress 的区别就在这里：后者只改当前位置，跳目录不会动锚点与计划。
 */
export function settlePosition(
  db: Database.Database,
  bookId: string,
  chapterId: number | null,
  cfi: string,
  percent: number,
  now: number
): void {
  const value = clampPercent(percent)
  const write = db.transaction(() => {
    db.prepare(
      `INSERT INTO reading_progress (book_id, cfi, chapter_id, percent, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(book_id) DO UPDATE SET
         cfi = excluded.cfi,
         chapter_id = excluded.chapter_id,
         percent = excluded.percent,
         updated_at = excluded.updated_at`
    ).run(bookId, cfi, chapterId, value, now)

    db.prepare(
      `INSERT INTO reading_anchors (book_id, chapter_id, cfi, percent, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(book_id) DO UPDATE SET
         chapter_id = excluded.chapter_id,
         cfi = excluded.cfi,
         percent = excluded.percent,
         updated_at = excluded.updated_at`
    ).run(bookId, chapterId, cfi, value, now)

    const planned = db.prepare('SELECT 1 AS ok FROM reading_plans WHERE book_id = ?').get(bookId)
    if (planned) {
      db.prepare(
        `INSERT INTO reading_progress_daily (book_id, day, percent, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT(book_id, day) DO UPDATE SET
           percent = MAX(percent, excluded.percent),
           updated_at = excluded.updated_at`
      ).run(bookId, localDay(new Date(now)), value, now)
    }

    db.prepare("UPDATE books SET status = ? WHERE id = ? AND status <> 'finished'").run(
      value >= 0.99 ? 'finished' : 'reading',
      bookId
    )
  })
  write()
}

/** 记下「今天已忽略」：同一天同一本书不再弹远端跳转提示。 */
export function jumpIgnore(db: Database.Database, bookId: string, now: number): void {
  db.prepare(
    `INSERT INTO reading_jump_ignores (book_id, day) VALUES (?, ?)
     ON CONFLICT(book_id) DO UPDATE SET day = excluded.day`
  ).run(bookId, localDay(new Date(now)))
}
