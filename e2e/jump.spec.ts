import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from '@playwright/test'
import { longBookFiles, writeEpub } from '../fixtures/make-epub'
import { exitReading, launchAppWithUserData } from './helpers'

type Page = import('playwright').Page

/** 读满 30 秒才会问「要不要更新进度」，加上 5 秒心跳，留一点余量 */
const SETTLE_PROMPT_TIMEOUT = 45_000

test.setTimeout(120_000)

async function openFirstBook(win: Page): Promise<void> {
  await win.getByRole('button', { name: '列表' }).click()
  await win.getByRole('button', { name: '打开' }).click()
}

async function waitForChapterLoaded(win: Page): Promise<void> {
  await win.waitForFunction(() => {
    const frame = document.querySelector('iframe.reader__view') as HTMLIFrameElement | null
    return frame?.contentDocument?.getElementById('reader-theme') != null
  })
}

/**
 * 第一次开书时库里还没有进度，锚点只能是 null；退出后 reading_progress 已落库，
 * 再进来 anchorGet 才会回退到它。所以涉及锚点的用例都要开两次书。
 */
async function openWithAnchor(win: Page): Promise<void> {
  await openFirstBook(win)
  await expect(win.locator('.reader__chapter')).toHaveText('第一章 河边')
  await waitForChapterLoaded(win)
  // 等 600ms 的进度落库定时器走完，退出时再 flush 一次就够了
  await win.waitForTimeout(1000)
  await exitReading(win)
  await expect(win.locator('.reader')).toBeHidden()

  await openFirstBook(win)
  await expect(win.locator('.reader__chapter')).toHaveText('第一章 河边')
  await waitForChapterLoaded(win)
}

async function clickTocChapter(win: Page, title: string): Promise<void> {
  await win.locator('.toc__item', { hasText: title }).click()
}

test('远跳不打断：读满 30 秒才问要不要更新进度，当天忽略后可回到上次阅读位置', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'book-read-jump-'))
  const epubPath = join(userDataDir, 'long.epub')
  await writeEpub(epubPath, longBookFiles())

  const app = await launchAppWithUserData(userDataDir)
  try {
    const win = await app.firstWindow()
    // 计时要求窗口有焦点：不置前会把这段读白记成 0，提示永远不出现
    await win.bringToFront()
    await win.evaluate(async (file) => (window as any).api.library.importPath(file), epubPath)
    await win.reload()

    const bookId = await win.evaluate(
      async () => ((await (window as any).api.library.list()) as { id: string }[])[0]!.id
    )

    await openWithAnchor(win)

    // 目录跨章：位置先过去，不弹窗，顶栏留「回到阅读位置」
    await clickTocChapter(win, '第二章 夏夜')
    await expect(win.locator('.reader__chapter')).toHaveText('第二章 夏夜')
    await waitForChapterLoaded(win)
    await expect(win.getByRole('dialog')).toHaveCount(0)
    await expect(win.getByRole('button', { name: '回到阅读位置' })).toBeVisible()

    // 真读满一段，才问「进度要不要跟过来」
    const dialog = win.getByRole('dialog', { name: '把阅读进度更新到这里？' })
    await dialog.waitFor({ state: 'visible', timeout: SETTLE_PROMPT_TIMEOUT })

    // 当天忽略：进度不动，弹窗收起，回到锚点的入口还在
    await dialog.getByRole('button', { name: '当天忽略' }).click()
    await expect(dialog).toBeHidden()
    await expect(win.getByRole('button', { name: '回到阅读位置' })).toBeVisible()

    const progress = await win.evaluate(
      async (id: string) => (await (window as any).api.reader.open(id)).progress,
      bookId
    )
    expect(progress.chapterId).not.toBeNull()
    expect(progress.percent).toBeLessThan(0.3)

    // 一键回到上次阅读的位置
    await win.getByRole('button', { name: '回到阅读位置' }).click()
    await expect(win.locator('.reader__chapter')).toHaveText('第一章 河边')
    await expect(win.getByRole('button', { name: '回到阅读位置' })).toBeHidden()

    // 当天忽略按书 + 日期持久化：重开应用后当天跳过提示，直接进入「随便看看」
    await win.reload()
    const ignored = await win.evaluate(
      async (id: string) => (await (window as any).api.reading.anchorGet(id)).ignoredToday,
      bookId
    )
    expect(ignored).toBe(true)

    await openFirstBook(win)
    await expect(win.locator('.reader__chapter')).toHaveText('第一章 河边')
    await waitForChapterLoaded(win)
    await clickTocChapter(win, '第二章 夏夜')
    await expect(win.locator('.reader__chapter')).toHaveText('第二章 夏夜')
    await expect(win.getByRole('button', { name: '回到阅读位置' })).toBeVisible()
  } finally {
    await app.close().catch(() => {})
  }
})

test('读满 30 秒后选「更新进度」：锚点前移到新章，不再显示「回到阅读位置」', async () => {
  const userDataDir = mkdtempSync(join(tmpdir(), 'book-read-jump-confirm-'))
  const epubPath = join(userDataDir, 'long.epub')
  await writeEpub(epubPath, longBookFiles())

  const app = await launchAppWithUserData(userDataDir)
  try {
    const win = await app.firstWindow()
    await win.bringToFront()
    await win.evaluate(async (file) => (window as any).api.library.importPath(file), epubPath)
    await win.reload()

    const bookId = await win.evaluate(
      async () => ((await (window as any).api.library.list()) as { id: string }[])[0]!.id
    )
    const secondChapterId = await win.evaluate(
      async (id: string) => {
        const opened = await (window as any).api.reader.open(id)
        return opened.chapters[1].id as number
      },
      bookId
    )

    await openWithAnchor(win)

    await clickTocChapter(win, '第二章 夏夜')
    await expect(win.locator('.reader__chapter')).toHaveText('第二章 夏夜')
    await waitForChapterLoaded(win)

    const dialog = win.getByRole('dialog', { name: '把阅读进度更新到这里？' })
    await dialog.waitFor({ state: 'visible', timeout: SETTLE_PROMPT_TIMEOUT })
    await dialog.getByRole('button', { name: '更新进度' }).click()

    // 确认更新 = 位置、锚点、计划快照一起前移
    await expect
      .poll(() =>
        win.evaluate(
          async (id: string) => (await (window as any).api.reading.anchorGet(id)).anchor,
          bookId
        )
      )
      .toMatchObject({ chapterId: secondChapterId })
    await expect(win.getByRole('button', { name: '回到阅读位置' })).toBeHidden()
  } finally {
    await app.close().catch(() => {})
  }
})
