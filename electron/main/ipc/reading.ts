import { ipcMain } from 'electron'
import { CH } from '@shared/ipc'
import { toAppError } from '@shared/errors'
import type { IpcResult, ReadingAnchorState, ReadingPlanList, ReadingPlanView } from '@shared/types'
import { addReadingSeconds, readingStats } from '../reading/repo'
import { planList, planRemove, planSet, planStatus } from '../reading/plan'
import { anchorGet, jumpIgnore, settlePosition } from '../reading/anchor'
import { getDatabase } from '../store/db'

export function registerReadingIpc(): void {
  // year 只影响年历与按书分布；不传或非法时由仓储回落到当前年份
  ipcMain.handle(CH.readingStats, (_event, year?: number) =>
    readingStats(getDatabase(), year, Date.now())
  )

  // 只收增量：日期串是主键的一部分，由主进程生成，渲染层送 bookId 与秒数
  ipcMain.handle(CH.readingAddSeconds, (_event, bookId: string, seconds: number) => {
    addReadingSeconds(getDatabase(), bookId, seconds, Date.now())
  })

  ipcMain.handle(CH.readingPlanList, (): ReadingPlanList =>
    planList(getDatabase(), Date.now())
  )

  ipcMain.handle(CH.readingPlanStatus, (_event, bookId: string): ReadingPlanView | null =>
    planStatus(getDatabase(), bookId, Date.now())
  )

  // 校验失败要回传可直接展示的中文，统一走结果信封。Electron 会给 throw 的错误套英文前缀。
  ipcMain.handle(
    CH.readingPlanSet,
    (_event, bookId: string, targetDate: string): IpcResult<ReadingPlanView> => {
      try {
        return { ok: true, value: planSet(getDatabase(), bookId, targetDate, Date.now()) }
      } catch (error) {
        return { ok: false, error: toAppError(error, '计划没有保存成功') }
      }
    }
  )

  ipcMain.handle(CH.readingPlanRemove, (_event, bookId: string) => {
    planRemove(getDatabase(), bookId)
  })

  ipcMain.handle(CH.readingAnchorGet, (_event, bookId: string): ReadingAnchorState =>
    anchorGet(getDatabase(), bookId, Date.now())
  )

  // 真正读满一段后结算：更新位置、推进锚点、给有计划的书补快照
  ipcMain.handle(
    CH.readingSettle,
    (_event, bookId: string, chapterId: number | null, cfi: string, percent: number) => {
      settlePosition(getDatabase(), bookId, chapterId, cfi, percent, Date.now())
    }
  )

  ipcMain.handle(CH.readingJumpIgnore, (_event, bookId: string) => {
    jumpIgnore(getDatabase(), bookId, Date.now())
  })
}
