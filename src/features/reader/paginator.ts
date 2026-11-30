import { toRange } from 'foliate-js/epubcfi.js'
import type { ReaderLayout } from './layout'
import { localParts, pointCfi } from './cfi'
import { flashRange } from './highlights'
import { rangeFromExcerpt } from './locate'

/** 取页首位置时探的坐标：正文区左上角往里缩一点，保证落在第一行文字里 */
const PROBE_X = 2
const PROBE_Y = 2

/** 书签摘录取多长。够列表辨认与回跳匹配，又不至于把一整段塞进列表 */
const EXCERPT_CHARS = 40

/** 脚本、样式这类节点里的文字不是正文，摘录不收 */
const SKIP_EXCERPT_TAGS = new Set(['SCRIPT', 'STYLE', 'TEMPLATE', 'NOSCRIPT'])

/**
 * 从 `from` 之后接着收文本，最多 `need` 个字。
 *
 * 跨 realm：`from` 是 iframe 里的节点，不能判 instanceof，只按 nodeType 走；
 * `NodeFilter.SHOW_TEXT` 是个常量（4），跨 realm 传没有语义问题。
 */
function collectAfter(doc: Document, from: Node, need: number): string {
  const root = doc.body
  if (!root) return ''
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  try {
    // 元素节点上 current = 它自己时，nextNode() 会落到它内部第一个文本节点
    walker.currentNode = from
  } catch {
    return ''
  }
  let rest = ''
  let current = walker.nextNode()
  while (current && rest.length < need) {
    const text = current as Text
    const parent = text.parentElement
    if (!(parent && SKIP_EXCERPT_TAGS.has(parent.tagName))) rest += text.data
    current = walker.nextNode()
  }
  return rest.slice(0, need)
}

/**
 * 一章的分页与定位。
 *
 * 排版交给 CSS 多栏：章节文档是一个固定页高、`column-fill: auto` 的多栏容器，
 * 内容横向溢出到看不见的地方。翻页就是给 body 加一个负的 translateX ——
 * 不逐字测量，也不去加宽 iframe（加宽了浏览器会自己多开一栏，页数就全错了）。
 *
 * 位置的真身是 `offset`（当前位移，像素），页码由它除以步长换算出来。
 * 这样重排时只要把 offset 按新步长缩放一次、再用 CFI 纠正一次，
 * 就不会出现「读到第 8 页，改个字号跳回第 1 页」。
 *
 * 用 translate 而不是 scrollLeft，是因为 XHTML 章节可能被解析成 XML 文档，
 * 而 XML 文档没有 `document.scrollingElement`，滚动语义不可靠。
 */
export class ChapterPaginator {
  private pagination: ReaderLayout
  private offset = 0
  /** 上一次闪烁的取消函数。同一章里连点两条引用时，先把上一条收掉 */
  private cancelFlash: (() => void) | null = null

  constructor(
    private readonly doc: Document,
    pagination: ReaderLayout,
    /** 本章在 spine 中的下标，用来拼 CFI 的第一段 */
    private readonly spineIndex: number
  ) {
    this.pagination = pagination
    this.apply()
  }

  private get step(): number {
    return this.pagination.step
  }

  /** 本章在 spine 中的下标。换章时用它确认分页器已经切到新文档 */
  get spine(): number {
    return this.spineIndex
  }

  private apply(): void {
    const body = this.doc.body
    if (!body) return
    body.style.transform = this.offset === 0 ? '' : `translateX(${-this.offset}px)`
  }

  /** 位移落位并夹在 [0, 最后一页]，防止翻过头出现空白页 */
  private settle(offset: number): void {
    const max = Math.max(0, (this.pages - 1) * this.step)
    this.offset = Math.min(Math.max(0, offset), max)
    this.apply()
  }

  /**
   * 内容的真实总宽。
   *
   * `scrollWidth` 在 Chromium 上是否把多栏溢出的列算进来并不稳定，
   * 所以同时看最后一个元素的右边界，取大者。两个量都是「客户端坐标之差」，
   * 与当前 translate 无关。
   */
  private contentWidth(): number {
    const body = this.doc.body
    if (!body) return this.pagination.frameWidth
    const last = body.lastElementChild
    const fromLast = last
      ? last.getBoundingClientRect().right - body.getBoundingClientRect().left
      : 0
    return Math.max(this.pagination.frameWidth, body.scrollWidth, fromLast)
  }

  get pages(): number {
    return Math.max(1, Math.ceil(this.contentWidth() / this.step))
  }

  get page(): number {
    return Math.round(this.offset / this.step)
  }

  goToPage(page: number): void {
    this.settle(page * this.step)
  }

  /** 返回是否真的翻了页；到边界返回 false，由调用方决定要不要换章 */
  next(): boolean {
    if (this.page >= this.pages - 1) return false
    this.goToPage(this.page + 1)
    return true
  }

  prev(): boolean {
    if (this.page <= 0) return false
    this.goToPage(this.page - 1)
    return true
  }

  /** 本章内的阅读比例（0–1）：翻到本章最后一页即为 1 */
  chapterFraction(): number {
    return (this.page + 1) / this.pages
  }

  /**
   * 当前页左上角那个字的位置。
   *
   * 用 `caretRangeFromPoint` 而不是数元素：分栏之后一个元素可能被拆到两页，
   * 只有「屏幕左上角是什么字」才是与页面对应的真实锚点。
   */
  currentCfi(): string {
    const range = this.pageStartRange()
    return pointCfi(this.doc, range.startContainer, range.startOffset, this.spineIndex)
  }

  /** 一个 Range 的起点写成 CFI。朗读记「正在读的那一句」用它 */
  cfiAt(range: Range): string {
    return pointCfi(this.doc, range.startContainer, range.startOffset, this.spineIndex)
  }

  /**
   * 页首那一小段原文：书签列表的辨识文字，也是书签回跳的兜底锚点。
   *
   * 在页首折叠 Range 上往右扩到 40 字，跨文本节点继续往后续收。摘录只影响
   * 可读性与兜底定位，取不到就返回空串 —— 不能让它挡住「加书签」这件事本身。
   */
  pageStartExcerpt(max = EXCERPT_CHARS): string {
    const range = this.pageStartRange()
    const start = range.startContainer
    let raw: string
    // 跨 realm：只能看 nodeType，不能用 instanceof
    if (start.nodeType === 3) {
      const text = start as Text
      const head = text.data.slice(range.startOffset, range.startOffset + max)
      raw = head.length < max ? head + collectAfter(this.doc, text, max - head.length) : head
    } else {
      // 页首落到元素上（起头是图片或空白）：从该元素内部往后收
      raw = collectAfter(this.doc, start, max)
    }
    // 段落之间的换行在列表里只会变成一块黑，压成单空格再掐两头
    return raw.replace(/\s+/gu, ' ').trim()
  }

  /** 当前页左上角折叠后的 Range。朗读用它判断「从哪一句开始读」 */
  pageStartRange(): Range {
    const hit = this.doc.caretRangeFromPoint(PROBE_X, PROBE_Y)
    if (hit) return hit
    const fallback = this.doc.createRange()
    const body = this.doc.body
    if (body) fallback.selectNodeContents(body)
    fallback.collapse(true)
    return fallback
  }

  /** 把 rect 从「视口坐标」换算成「内容坐标」 */
  private contentLeftOf(rect: DOMRect): number {
    return rect.left + this.offset
  }

  private settleAt(contentX: number): void {
    this.settle(Math.floor(contentX / this.step) * this.step)
  }

  /**
   * 定位点所在的矩形，用来算它落在第几栏。
   *
   * 折叠 Range 正好压在分栏边界上时，Chromium 把它报在「两栏之间」：量到的 left 比本栏
   * 左沿还小一个栏间距，按它算页码就会倒退一页 —— 这正是「读到第 2 页、重开却回到第 1 页」
   * 的根因。把 Range 往右扩一个字再量，量到的才是这个字真正画在哪一栏；取两者较大的
   * left，保证只会算到后一栏，不会反过来往回错。
   */
  private anchorRect(range: Range): DOMRect {
    const collapsed = range.getBoundingClientRect()
    const node = range.startContainer
    // 跨 realm：iframe 里的节点不能用 instanceof 判，只能看 nodeType
    if (node.nodeType !== 3) return collapsed
    const text = node as Text
    // 已经到文本末尾，右边没有字可扩，只能认折叠 Range 的结果
    if (range.startOffset >= text.data.length) return collapsed
    const widened = range.cloneRange()
    widened.setEnd(text, range.startOffset + 1)
    const box = widened.getBoundingClientRect()
    return box.left > collapsed.left ? box : collapsed
  }

  /** 把定位点移到 CFI 所在页；CFI 坏掉或找不到节点时返回 false，由调用方兜底 */
  goToCfi(cfi: string): boolean {
    const parts = localParts(cfi)
    if (!parts) return false
    let range: Range
    try {
      range = toRange(this.doc, parts)
    } catch {
      return false
    }
    this.settleAt(this.contentLeftOf(this.anchorRect(range)))
    return true
  }

  /**
   * 目标 CFI 在本章的第几页（0 起），**不移动当前页**。
   *
   * 跳转前要判断「离当前位置是否超过两页」，不能先跳过去再算 ——
   * 那会在用户还没确认时就把视线拽走。
   */
  pageOfCfi(cfi: string): number | null {
    const parts = localParts(cfi)
    if (!parts) return null
    let range: Range
    try {
      range = toRange(this.doc, parts)
    } catch {
      return null
    }
    return this.pageOfRect(range)
  }

  /** 目标原文在本章的第几页（0 起），不移动当前页；找不到返回 null */
  pageOfExcerpt(excerpt: string): number | null {
    const range = rangeFromExcerpt(this.doc, excerpt)
    if (!range) return null
    return this.pageOfRect(range)
  }

  private pageOfRect(range: Range): number {
    const offset = this.contentLeftOf(this.anchorRect(range))
    return Math.min(this.pages - 1, Math.max(0, Math.floor(offset / this.step)))
  }

  /** 跳到某个元素（书内锚点链接用）；找不到返回 false */
  goToElement(id: string): boolean {
    const element = this.doc.getElementById(id)
    if (!element) return false
    const range = this.doc.createRange()
    range.selectNode(element)
    this.settleAt(this.contentLeftOf(range.getBoundingClientRect()))
    return true
  }

  /**
   * 按一段原文定位，并把那段原文闪一下。
   *
   * 找不到返回 false，由调用方决定怎么告知用户 —— 这里不抛错、也不退化成章首：
   * 「以为定位成功了」比「知道没定位到」糟得多。
   */
  goToExcerpt(excerpt: string): boolean {
    const range = rangeFromExcerpt(this.doc, excerpt)
    if (!range) return false
    const win = this.doc.defaultView
    if (!win) return false

    this.settleAt(this.contentLeftOf(range.getBoundingClientRect()))
    this.cancelFlash?.()
    this.cancelFlash = flashRange(win, range)
    return true
  }

  /**
   * 把包含这个范围的页翻出来。朗读跟读用：每要读一句之前先确保它在屏幕上。
   *
   * 用范围起点的折叠位置算页码（与 `currentCfi` 同一套锚点），
   * 一句跨页时按起始页算 —— 读到哪里，翻到哪一页。
   */
  revealRange(range: Range): void {
    const start = range.cloneRange()
    start.collapse(true)
    this.settleAt(this.contentLeftOf(this.anchorRect(start)))
  }

  /**
   * 重排：字号、行距、每行字数、窗口大小变了都走这里。
   *
   * 顺序不能反 —— 调用方必须先把 iframe 尺寸与文档内样式改好，再调它，
   * 否则量到的是旧版式的坐标。
   */
  relayout(pagination: ReaderLayout): void {
    const anchor = this.currentCfi()
    const carried = this.offset * (this.step > 0 ? pagination.step / this.step : 1)
    this.pagination = pagination
    // 锚点定位失败时退化成按比例换算的位置，绝不无声地回到第一页
    if (!this.goToCfi(anchor)) this.settle(carried)
  }
}
