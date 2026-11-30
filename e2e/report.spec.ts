import { expect, test } from '@playwright/test'
import { launchApp } from './helpers'

/**
 * 报告页从设置页独立出来，至少要经得起三件事：
 * ① 导航里能直接进；② 没数据时给一句话而不是一排 0；③ 非法年份不会把统计打崩。
 */
test('报告是一级导航，空态给引导，非法年份回落到当前年', async () => {
  const app = await launchApp()
  try {
    const win = await app.firstWindow()
    await win.getByRole('button', { name: '报告' }).click()

    await expect(win.getByRole('heading', { name: '阅读报告' })).toBeVisible()
    await expect(win.getByText('还没有阅读记录')).toBeVisible()

    const stats = await win.evaluate(async () =>
      (window as any).api.reading.stats(12345)
    )
    const currentYear = new Date().getFullYear()
    expect(stats.year).toBe(currentYear)
    expect(stats.years).toContain(currentYear)
    expect(stats.books).toEqual([])

    const plans = await win.evaluate(async () => (window as any).api.reading.planList())
    expect(plans.plans).toEqual([])
    expect(plans.candidates).toEqual([])

    // 校验失败要回传可直接展示的中文，而不是被 Electron 套上英文前缀
    const message = await win.evaluate(async () => {
      try {
        await (window as any).api.reading.planSet('missing-book', '2030-01-01')
        return 'no-error'
      } catch (e) {
        return (e as Error).message
      }
    })
    expect(message).toContain('不在书库里')
    await win.evaluate(async () => (window as any).api.reading.planRemove('missing-book'))

    // 设置页不再保留统计区块
    await win.getByRole('button', { name: '设置' }).click()
    await expect(win.getByText('阅读统计')).toHaveCount(0)
  } finally {
    await app.close().catch(() => {})
  }
})
