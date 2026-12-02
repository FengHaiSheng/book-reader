import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { longBookFiles, writeEpub } from '../fixtures/make-epub'
import { launchAppWithUserData } from './helpers'

/** 本地日期串，和主进程的 localDay 同口径 */
function futureDay(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() + days)
  const pad = (value: number): string => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * 计划这条链路要经得起三件事：① 报告页能看到已定计划；② 打开书出现细条；
 * ③ 改日期与移除都要立刻反映到细条上，而不是等重新进书。
 */
test('定计划后报告页可见，打开书出现细条，改期与移除都生效', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'book-read-plan-'))
  const epubPath = join(userDataDir, 'long.epub')
  await writeEpub(epubPath, longBookFiles())

  const app = await launchAppWithUserData(userDataDir)
  try {
    const win = await app.firstWindow()
    await win.evaluate(async (file) => (window as any).api.library.importPath(file), epubPath)
    await win.reload()

    const bookId = await win.evaluate(
      async () => ((await (window as any).api.library.list()) as { id: string }[])[0]!.id
    )
    const target = futureDay(14)
    const view = await win.evaluate(
      async (input: { id: string; date: string }) =>
        (window as any).api.reading.planSet(input.id, input.date),
      { id: bookId, date: target }
    )
    expect(view.targetDate).toBe(target)

    // 报告页出现计划行；点书名直接进阅读器
    await win.getByRole('button', { name: '报告' }).click()
    await expect(win.locator('.plan-row')).toHaveCount(1)
    await win.locator('.plan-row__title').click()
    await expect(win.locator('.plan-strip')).toBeVisible()
    await expect(win.locator('.plan-strip')).toContainText('今日还需读')

    // 改计划：保存到库，细条仍在
    await win.getByRole('button', { name: '改计划' }).click()
    const next = futureDay(30)
    await win.getByLabel('目标完成日期').fill(next)
    await win.getByRole('button', { name: '保存' }).click()
    await expect
      .poll(() =>
        win.evaluate(
          async (id: string) =>
            (await (window as any).api.reading.planStatus(id))?.targetDate ?? null,
          bookId
        )
      )
      .toBe(next)
    await expect(win.locator('.plan-strip')).toBeVisible()

    // 移除后细条消失
    await win.getByRole('button', { name: '改计划' }).click()
    await win.getByRole('button', { name: '移除计划' }).click()
    await expect(win.locator('.plan-strip')).toBeHidden()

    // 只改位置不算读过：目录跳到 80% 不能推进计划快照
    const planPercent = await win.evaluate(
      async (input: { id: string; date: string }) => {
        const api = (window as any).api
        await api.reading.planSet(input.id, input.date)
        await api.reader.saveProgress({
          bookId: input.id,
          cfi: 'jump-to-80',
          chapterId: 1,
          percent: 0.8
        })
        return (await api.reading.planStatus(input.id)).percent
      },
      { id: bookId, date: next }
    )
    expect(planPercent).toBe(0)
  } finally {
    await app.close().catch(() => {})
  }
})
