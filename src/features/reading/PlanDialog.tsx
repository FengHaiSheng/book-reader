import { useState } from 'react'
import { readableError } from '@shared/errors'
import { localDay } from '@shared/reading'
import type { ReadingPlanView } from '@shared/types'
import { Modal } from '../../shell/Modal'

/**
 * 改计划弹窗。文字书与漫画共用：计划只有目标日期一个输入。
 *
 * 保存与移除都在这里发起，成功后由调用方刷新自己的视图 ——
 * 报告页与阅读器细条各有一份状态，不能指望一个全局事件把它们同时更新。
 */
export function PlanDialog({
  bookId,
  title,
  initialDate,
  onClose,
  onSaved,
  onRemoved
}: {
  bookId: string
  title: string
  /** null 表示还没有计划；有值时显示「移除计划」 */
  initialDate: string | null
  onClose: () => void
  onSaved: (view: ReadingPlanView) => void
  onRemoved: () => void
}) {
  const today = localDay(new Date())
  const [date, setDate] = useState(initialDate ?? today)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      onSaved(await window.api.reading.planSet(bookId, date))
    } catch (e) {
      setError(readableError(e, '计划没有保存成功'))
    } finally {
      setBusy(false)
    }
  }

  const remove = async (): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      await window.api.reading.planRemove(bookId)
      onRemoved()
    } catch (e) {
      setError(readableError(e, '计划没有移除'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title={`阅读计划 · ${title}`} onClose={onClose}>
      <label className="plan-dialog__field">
        <span>目标完成日期</span>
        <input
          type="date"
          aria-label="目标完成日期"
          min={today}
          value={date}
          disabled={busy}
          onChange={(event) => setDate(event.target.value)}
        />
      </label>
      <p className="plan-dialog__hint">
        根据当前进度反推每天要读到哪；进度节奏从定计划后开始记录。
      </p>
      {error && <p className="plan-dialog__error">{error}</p>}
      <div className="plan-dialog__acts">
        {initialDate !== null && (
          <button type="button" className="btn" disabled={busy} onClick={() => void remove()}>
            移除计划
          </button>
        )}
        <span className="plan-dialog__spacer" />
        <button type="button" className="btn" disabled={busy} onClick={onClose}>
          取消
        </button>
        <button
          type="button"
          className="btn btn--primary"
          disabled={busy || date < today}
          onClick={() => void save()}
        >
          保存
        </button>
      </div>
    </Modal>
  )
}
