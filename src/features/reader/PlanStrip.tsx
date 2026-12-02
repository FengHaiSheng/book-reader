import { useEffect, useRef, useState } from 'react'
import { localDay } from '@shared/reading'
import {
  crossedTodayTarget,
  dailyTargetPercent,
  estimateSeconds,
  planStatusOf,
  remainingPages
} from '@shared/reading-plan'
import type { ReadingPlanView } from '@shared/types'
import { formatDuration, percentText, planStatusText } from '../reading/stats'
import { PlanDialog } from '../reading/PlanDialog'

/**
 * 阅读器顶栏下方的计划细条。
 *
 * 打开书时拉一次 planStatus，之后翻页只用当前进度本地重算 ——
 * 每翻一页发一次 IPC 会把一条只读提示变成高频写入。
 * 收起只对本次阅读生效：重新打开书时组件重新挂载，细条会再出现。
 */
export function PlanStrip({
  bookId,
  title,
  percent,
  chapterCount,
  chapterPages
}: {
  bookId: string
  title: string
  /** 0–1，当前全书进度 */
  percent: number
  chapterCount: number
  /** 当前章的排版页数；文字书按「每章页数 × 章节数」估全书页数 */
  chapterPages: number
}) {
  const [view, setView] = useState<ReadingPlanView | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [toast, setToast] = useState(false)

  const today = localDay(new Date())
  const initializedRef = useRef(false)
  const prevPercentRef = useRef(percent)
  const notifiedRef = useRef(false)

  useEffect(() => {
    let alive = true
    void window.api.reading.planStatus(bookId).then(
      (next) => {
        if (alive) setView(next)
      },
      () => {
        // 计划读不到时静默不显示：它只是提醒，不该挡住阅读
      }
    )
    return () => {
      alive = false
    }
  }, [bookId])

  // 首次跨过今日目标时提示一次；打开书时已经超过目标的不提示。
  // 进度取「当前位置」与「计划进度」的较大值：翻回去重读不该让计划倒退
  useEffect(() => {
    if (view === null) {
      prevPercentRef.current = percent
      return
    }
    const current = Math.max(percent, view.percent)
    // 目标以今天开始前的进度为基准，读一页不会把它往前推
    const target = dailyTargetPercent(view.todayStartPercent, view.targetDate, today)
    if (!initializedRef.current) {
      initializedRef.current = true
      notifiedRef.current = current >= target
    } else if (
      !notifiedRef.current &&
      crossedTodayTarget(prevPercentRef.current, current, target)
    ) {
      notifiedRef.current = true
      setToast(true)
    }
    prevPercentRef.current = current
  }, [percent, view, today])

  useEffect(() => {
    if (!toast) return
    const timer = window.setTimeout(() => setToast(false), 6000)
    return () => window.clearTimeout(timer)
  }, [toast])

  if (view === null || view.status === 'done' || collapsed) {
    return toast ? <p className="reader__degrade">今日阅读目标已完成</p> : null
  }

  const current = Math.max(percent, view.percent)
  const target = dailyTargetPercent(view.todayStartPercent, view.targetDate, today)
  const remaining = Math.max(0, target - current)
  // 全书的页数口径：漫画 / PDF 页码固定；文字书按当前排版估，换窗口或字号会跟着变
  const position = view.position
  const totalPages =
    position.kind === 'page'
      ? position.total
      : Math.max(1, chapterPages) * Math.max(1, chapterCount)
  const pagesLeft = remainingPages(remaining, totalPages)
  const remainingSeconds = estimateSeconds(view.secondsPerFullBook, remaining)
  const { status, dayDelta } = planStatusOf({
    current,
    targetDate: view.targetDate,
    today,
    predictedDate: view.predictedDate
  })

  return (
    <>
      <div className="plan-strip">
        <span className="plan-strip__target">
          {remaining <= 0 ? '今日已完成' : `今日还需读 ${pagesLeft} 页`}
        </span>
        {remaining > 0 && (
          <span className="plan-strip__remain">
            {`还差 ${percentText(remaining)}${
              remainingSeconds === null ? '' : ` · 约 ${formatDuration(remainingSeconds)}`
            }`}
          </span>
        )}
        <span className="plan-strip__spacer" />
        <span className={`plan-tag plan-tag--${status}`}>{planStatusText(status, dayDelta)}</span>
        <button type="button" className="btn" onClick={() => setDialogOpen(true)}>
          改计划
        </button>
        <button type="button" className="btn" onClick={() => setCollapsed(true)}>
          收起
        </button>
      </div>
      {toast && (
        <p className="reader__degrade" role="status">
          今日阅读目标已完成
        </p>
      )}
      {dialogOpen && (
        <PlanDialog
          bookId={bookId}
          title={title}
          initialDate={view.targetDate}
          onClose={() => setDialogOpen(false)}
          onSaved={(next) => {
            setView(next)
            setDialogOpen(false)
          }}
          onRemoved={() => {
            setView(null)
            setDialogOpen(false)
          }}
        />
      )}
    </>
  )
}
