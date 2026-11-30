import { useEffect, useState } from 'react'
import { dailyAverageSeconds, localDay, weekDelta } from '@shared/reading'
import type { ReadingBookTime, ReadingStats } from '@shared/types'
import { getUnrecordedMs } from '../features/reading/failures'
import { PlanSection } from '../features/reading/PlanSection'
import {
  formatDuration,
  heatmapCells,
  monthMarkers,
  percentText,
  topBooks
} from '../features/reading/stats'

/** 热力档位（0–4）混进主体底色的比例，与统计纯函数里的 warmLevel 一一对应 */
const LEVEL_MIX = [0, 25, 45, 65, 90]

/**
 * 阅读报告。
 *
 * 时长卡与洞察是全时间口径，年份选择只影响年历与按书分布 ——
 * 切年份时「累计」「连续天数」跟着跳变会让人以为数据变了。
 */
export function ReportPage({ onOpenBook }: { onOpenBook: (bookId: string) => void }) {
  const [stats, setStats] = useState<ReadingStats | null>(null)
  const [year, setYear] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setError(null)
    void window.api.reading.stats(year ?? undefined).then(
      (next) => {
        if (!alive) return
        setStats(next)
        setLoading(false)
      },
      (e: unknown) => {
        if (!alive) return
        setError(e instanceof Error ? e.message : '原因未知')
        setLoading(false)
      }
    )
    return () => {
      alive = false
    }
  }, [year, reloadKey])

  const today = localDay(new Date())

  return (
    <div className="report">
      <header className="report__head">
        <h1 className="report__title">阅读报告</h1>
        {stats !== null && stats.years.length > 1 && (
          <select
            className="report__year"
            aria-label="年份"
            value={stats.year}
            onChange={(event) => setYear(Number(event.target.value))}
          >
            {stats.years.map((item) => (
              <option key={item} value={item}>
                {item} 年
              </option>
            ))}
          </select>
        )}
      </header>

      {error !== null ? (
        <p className="report__notice">
          没能读到阅读统计：{error}。
          <button
            type="button"
            className="report__retry"
            onClick={() => setReloadKey((key) => key + 1)}
          >
            重试
          </button>
        </p>
      ) : loading || stats === null ? (
        <p className="report__hint">加载中…</p>
      ) : stats.total === 0 ? (
        <>
          <PlanSection onOpenBook={onOpenBook} />
          <p className="report__hint">
            还没有阅读记录。在阅读器里读上一会儿就会出现在这里。
          </p>
        </>
      ) : (
        <ReportBody stats={stats} today={today} onOpenBook={onOpenBook} />
      )}

      <p className="report__foot">
        只记「窗口可见 + 有焦点 + 连续 5 分钟内有操作」的时间，人离开就停表。
      </p>
    </div>
  )
}

function ReportBody({
  stats,
  today,
  onOpenBook
}: {
  stats: ReadingStats
  today: string
  onOpenBook: (bookId: string) => void
}) {
  const unrecordedMs = getUnrecordedMs()
  const average = dailyAverageSeconds(stats.total, stats.activeDays)
  const delta = weekDelta(stats.prev7, stats.last7)

  return (
    <>
      {unrecordedMs > 0 && (
        <p className="report__notice">
          有约 {Math.max(1, Math.floor(unrecordedMs / 60000))}{' '}
          分钟没能记入数据库，下一次结算会连同它一起重试。
        </p>
      )}

      <div className="report__cards">
        <StatCard label="今日" value={formatDuration(stats.today)} />
        <StatCard label="近 7 天" value={formatDuration(stats.last7)} />
        <StatCard label="累计" value={formatDuration(stats.total)} />
      </div>

      <div className="report__cards report__cards--insight">
        <StatCard
          label="连续阅读"
          value={`${stats.streak.current} 天`}
          note={`最长 ${stats.streak.longest} 天`}
        />
        <StatCard
          label="日均"
          value={formatDuration(average)}
          note={`${stats.activeDays} 个有记录的日子`}
        />
        <StatCard
          label="最佳单日"
          value={stats.bestDay === null ? '—' : formatDuration(stats.bestDay.seconds)}
          note={stats.bestDay === null ? undefined : stats.bestDay.day.slice(5)}
        />
        <StatCard
          label="本周对比上周"
          value={delta === null ? '—' : `${delta >= 0 ? '+' : ''}${Math.round(delta * 100)}%`}
          note={delta === null ? '上周没有记录' : undefined}
        />
      </div>

      <PlanSection onOpenBook={onOpenBook} />

      <Calendar stats={stats} today={today} />

      <BookBreakdown stats={stats} onOpenBook={onOpenBook} />

      <p className="report__hint">
        连续天数、日均、周对比与累计为全时间口径；年份选择只影响年历与按书分布。
      </p>
    </>
  )
}

function StatCard({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="stats__card">
      <span className="stats__label">{label}</span>
      <span className="stats__num">{value}</span>
      {note !== undefined && <span className="report__note">{note}</span>}
    </div>
  )
}

function Calendar({ stats, today }: { stats: ReadingStats; today: string }) {
  const cells = heatmapCells(stats.year, stats.days, today)
  const weeks = Math.max(1, cells.length / 7)
  const months = monthMarkers(stats.year)
  const recordedDays = stats.days.filter((item) => item.seconds > 0).length
  const yearSeconds = stats.days.reduce((sum, item) => sum + item.seconds, 0)
  const summary = `${stats.year} 年共阅读 ${recordedDays} 天，累计 ${formatDuration(yearSeconds)}`
  /** 悬停提示的坐标与内容。格子只有 10px，靠原生 title 既慢又容易被漏看 */
  const [tip, setTip] = useState<{
    day: string
    seconds: number
    x: number
    y: number
  } | null>(null)

  return (
    <section className="report__section">
      <div className="report__section-head">
        <h2 className="report__section-title">年历</h2>
        <span className="report__section-note">{stats.year} 年</span>
      </div>

      {stats.days.length === 0 ? (
        <p className="report__hint">这一年没有记录。</p>
      ) : (
        <>
          <div className="report__calendar" role="img" aria-label={summary}>
            <div
              className="report__months"
              style={{ gridTemplateColumns: `repeat(${weeks}, var(--report-cell))` }}
              aria-hidden="true"
            >
              {months.map((marker) => (
                <span
                  key={marker.key}
                  className="report__month"
                  style={{ gridColumn: `${marker.column + 1} / span ${marker.span}` }}
                >
                  {marker.month} 月
                </span>
              ))}
            </div>
            <div className="report__calendar-body">
              <div className="report__weekdays" aria-hidden="true">
                {['一', '', '三', '', '五', '', '日'].map((label, index) => (
                  <span key={index}>{label}</span>
                ))}
              </div>
              <div
                className="report__heat"
                style={{ gridTemplateColumns: `repeat(${weeks}, var(--report-cell))` }}
              >
                {cells.map((cell) => {
                  const day = cell.day
                  if (day === null) {
                    return (
                      <span
                        key={cell.key}
                        className="report__cell report__cell--pad"
                        aria-hidden="true"
                      />
                    )
                  }
                  return (
                    <span
                      key={cell.key}
                      className={`report__cell${cell.isToday ? ' report__cell--today' : ''}`}
                      style={
                        cell.seconds > 0
                          ? {
                              background: `color-mix(in srgb, var(--accent-mark) ${LEVEL_MIX[cell.level]}%, var(--panel))`
                            }
                          : undefined
                      }
                      aria-label={
                        cell.seconds > 0 ? `${day} · ${formatDuration(cell.seconds)}` : undefined
                      }
                      aria-hidden={cell.seconds > 0 ? undefined : true}
                      onMouseEnter={(event) =>
                        setTip({
                          day,
                          seconds: cell.seconds,
                          x: event.clientX,
                          y: event.clientY
                        })
                      }
                      onMouseLeave={() => setTip(null)}
                    />
                  )
                })}
              </div>
            </div>
            <div className="report__legend" aria-hidden="true">
              <span>少</span>
              {LEVEL_MIX.map((mix, level) => (
                <span
                  key={level}
                  className="report__cell"
                  style={
                    level === 0
                      ? undefined
                      : {
                          background: `color-mix(in srgb, var(--accent-mark) ${mix}%, var(--panel))`
                        }
                  }
                />
              ))}
              <span>多</span>
            </div>
          </div>
          {tip && (
            <div
              className="report__tip"
              aria-hidden="true"
              style={{
                left: Math.min(tip.x + 12, window.innerWidth - 168),
                top: tip.y + 16
              }}
            >
              <span className="report__tip-day">{tip.day}</span>
              <span className="report__tip-value">
                {tip.seconds > 0 ? formatDuration(tip.seconds) : '没有记录'}
              </span>
            </div>
          )}
        </>
      )}
    </section>
  )
}

function BookBreakdown({
  stats,
  onOpenBook
}: {
  stats: ReadingStats
  onOpenBook: (bookId: string) => void
}) {
  const { rows, rest, totalSeconds } = topBooks(stats.books)
  const shareOf = (seconds: number): number => (totalSeconds > 0 ? seconds / totalSeconds : 0)

  return (
    <section className="report__section">
      <div className="report__section-head">
        <h2 className="report__section-title">按书分布</h2>
        <span className="report__section-note">{stats.year} 年</span>
      </div>

      {rows.length === 0 ? (
        <p className="report__hint">这一年没有按书的阅读记录。</p>
      ) : (
        <ul className="report-books">
          {rows.map((book) => {
            const bookId = book.bookId
            return (
              <li key={book.key}>
                {bookId === null ? (
                  <BookRow book={book} share={shareOf(book.seconds)} />
                ) : (
                  <button
                    type="button"
                    className="report-books__row report-books__row--link"
                    onClick={() => onOpenBook(bookId)}
                  >
                    <BookRow book={book} share={shareOf(book.seconds)} />
                  </button>
                )}
              </li>
            )
          })}
          {rest !== null && (
            <li>
              <div className="report-books__row report-books__row--muted">
                <span className="report-books__name">其他 {rest.count} 项</span>
                <span className="report-books__time">{formatDuration(rest.seconds)}</span>
                <span className="report-books__share">{percentText(shareOf(rest.seconds))}</span>
                <span className="report-books__bar" />
              </div>
            </li>
          )}
        </ul>
      )}
    </section>
  )
}

function BookRow({ book, share }: { book: ReadingBookTime; share: number }) {
  return (
    <>
      <span className="report-books__name">{book.title}</span>
      <span className="report-books__time">{formatDuration(book.seconds)}</span>
      <span className="report-books__share">{percentText(share)}</span>
      <span className="report-books__bar">
        <span style={{ width: `${Math.max(2, Math.round(share * 100))}%` }} />
      </span>
    </>
  )
}
