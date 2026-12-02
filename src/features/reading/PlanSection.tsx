import { useCallback, useEffect, useState } from 'react'
import { readableError } from '@shared/errors'
import { addDays, localDay } from '@shared/reading'
import type { ReadingPlanList, ReadingPlanView } from '@shared/types'
import { formatDuration, percentText, planStatusText } from './stats'
import { PlanDialog } from './PlanDialog'

/**
 * 报告页的「阅读计划」区。
 *
 * 只负责列出现有计划与可定计划的书；所有派生指标由主进程按当前进度现算，
 * 这里不做第二套算法。任何增删改之后重新拉一次 planList。
 */
export function PlanSection({ onOpenBook }: { onOpenBook: (bookId: string) => void }) {
  const [data, setData] = useState<ReadingPlanList | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [candidateId, setCandidateId] = useState('')
  const [candidateDate, setCandidateDate] = useState(() => addDays(localDay(new Date()), 14))
  const [dialog, setDialog] = useState<{
    bookId: string
    title: string
    targetDate: string
  } | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      setData(await window.api.reading.planList())
      setError(null)
    } catch (e) {
      setError(readableError(e, '计划没读出来'))
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  // 候选列表变化后保证下拉里总有一个有效选项
  useEffect(() => {
    if (data === null) return
    setCandidateId((current) =>
      data.candidates.some((item) => item.bookId === current)
        ? current
        : (data.candidates[0]?.bookId ?? '')
    )
  }, [data])

  const create = async (): Promise<void> => {
    if (candidateId === '') return
    setError(null)
    try {
      await window.api.reading.planSet(candidateId, candidateDate)
      await load()
    } catch (e) {
      setError(readableError(e, '计划没有保存成功'))
    }
  }

  const remove = async (bookId: string): Promise<void> => {
    setError(null)
    try {
      await window.api.reading.planRemove(bookId)
      await load()
    } catch (e) {
      setError(readableError(e, '计划没有移除'))
    }
  }

  return (
    <section className="report__section">
      <h2 className="report__section-title">阅读计划</h2>

      {error && (
        <p className="report__notice">
          {error}
          <button type="button" className="report__retry" onClick={() => void load()}>
            重试
          </button>
        </p>
      )}

      {data === null ? (
        <p className="report__hint">加载中…</p>
      ) : (
        <>
          {data.plans.length === 0 ? (
            <p className="report__hint">
              还没有定计划的书。从下面选一本在读的书，设一个完成日期。
            </p>
          ) : (
            <ul className="plan-list">
              {data.plans.map((plan) => (
                <PlanRow
                  key={plan.bookId}
                  plan={plan}
                  onOpenBook={onOpenBook}
                  onEdit={() =>
                    setDialog({
                      bookId: plan.bookId,
                      title: plan.title,
                      targetDate: plan.targetDate
                    })
                  }
                  onRemove={() => void remove(plan.bookId)}
                />
              ))}
            </ul>
          )}

          {data.candidates.length === 0 ? (
            <p className="report__hint">没有可定计划的在读图书。</p>
          ) : (
            <div className="plan-create">
              <select
                className="plan-create__select"
                aria-label="选择在读图书"
                value={candidateId}
                onChange={(event) => setCandidateId(event.target.value)}
              >
                {data.candidates.map((item) => (
                  <option key={item.bookId} value={item.bookId}>
                    {item.title} · {percentText(item.percent)}
                  </option>
                ))}
              </select>
              <input
                type="date"
                className="plan-create__date"
                aria-label="目标完成日期"
                min={localDay(new Date())}
                value={candidateDate}
                onChange={(event) => setCandidateDate(event.target.value)}
              />
              <button
                type="button"
                className="btn btn--primary"
                disabled={candidateId === '' || candidateDate < localDay(new Date())}
                onClick={() => void create()}
              >
                定计划
              </button>
            </div>
          )}
        </>
      )}

      {dialog && (
        <PlanDialog
          bookId={dialog.bookId}
          title={dialog.title}
          initialDate={dialog.targetDate}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null)
            void load()
          }}
          onRemoved={() => {
            setDialog(null)
            void load()
          }}
        />
      )}
    </section>
  )
}

function PlanRow({
  plan,
  onOpenBook,
  onEdit,
  onRemove
}: {
  plan: ReadingPlanView
  onOpenBook: (bookId: string) => void
  onEdit: () => void
  onRemove: () => void
}) {
  const done = plan.status === 'done'
  return (
    <li className="plan-row">
      <div className="plan-row__head">
        <button type="button" className="plan-row__title" onClick={() => onOpenBook(plan.bookId)}>
          {plan.title}
        </button>
        <span className={`plan-tag plan-tag--${plan.status}`}>
          {planStatusText(plan.status, plan.dayDelta)}
        </span>
        <span className="plan-row__spacer" />
        <button type="button" className="btn" onClick={onEdit}>
          改计划
        </button>
        <button type="button" className="btn" onClick={onRemove}>
          移除
        </button>
      </div>
      <div className="plan-row__meta">
        <span>目标 {plan.targetDate}</span>
        <span>{done ? '已完成' : todayState(plan)}</span>
        <span>预计完成 {plan.predictedDate ?? '再读几天可估算'}</span>
        <span>本周 {plan.weekPercent === null ? '—' : percentText(plan.weekPercent)}</span>
      </div>
    </li>
  )
}

/** 今日还差多少：优先给页数；文字书还没排过版时退回百分比。 */
function todayState(plan: ReadingPlanView): string {
  if (plan.todayRemainingPercent <= 0) return '今日已完成'
  const needed =
    plan.todayRemainingPages === null
      ? `还差 ${percentText(plan.todayRemainingPercent)}`
      : `还需读 ${plan.todayRemainingPages} 页`
  if (plan.todayRemainingSeconds === null) return `今日${needed}`
  return `今日${needed} · 约 ${formatDuration(plan.todayRemainingSeconds)}`
}
