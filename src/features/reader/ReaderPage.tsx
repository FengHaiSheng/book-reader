import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { DEFAULT_HIGHLIGHT_COLOR, MAX_HIGHLIGHT_CHARS, type HighlightColor } from '@shared/highlights'
import { DEFAULT_PREFS } from '@shared/types'
import type {
  Bookmark,
  Citation,
  Highlight,
  ReadingAnchor,
  ReadingPrefs,
  ReaderBook,
  ReadingTarget,
  SearchHit
} from '@shared/types'
import { chapterBlobUrl, prepareChapter } from './document'
import {
  aiPanelRange,
  computeAiPanelWidth,
  computeLayout,
  PAGE_PAD_Y,
  type ReaderLayout
} from './layout'
import { ChapterPaginator } from './paginator'
import { buildReaderCss } from './theme'
import { classifyLink } from './links'
import { anchorOf, rangeFromPointCfi, rangeFromSpan, spanFromSelection } from './cfi'
import {
  clearHighlights,
  clearHoverSentence,
  clearLastRead,
  flashRange,
  highlightAt,
  paintHighlights,
  paintHoverSentence,
  paintLastRead,
  supportsHighlights
} from './highlights'
import { HighlightPopover, POPOVER_MAX_HEIGHT } from './HighlightPopover'
import { SelectionToolbar, type SelectionState } from './SelectionToolbar'
import { FindBar } from './FindBar'
import { isSearchableQuery } from './search'
import { bookPercent } from './progress'
import { IDLE_MS, creditMs, planTouchDue } from '../reading/tracker'
import { setUnrecordedMs } from '../reading/failures'
import { TypographyPanel } from './TypographyPanel'
import { FocusSetup } from './FocusSetup'
import { SpeechPanel } from './SpeechPanel'
import { useReadAloud } from './useReadAloud'
import { loadSpeechResume, saveSpeechResume } from './speech-resume'
import { sentenceAtPoint, speechSegments } from './speech'
import { ComicReader } from './ComicReader'
import { PlanStrip } from './PlanStrip'
import { readerBarPadLeft } from './chrome'
import { AiPanel, type AiSeed } from '../ai/AiPanel'
import type { ReadingChromeValue } from '../../shell/ReadingChromeContext'
import { Modal } from '../../shell/Modal'
import { isFarJump } from './jump'

/** 引用回跳失败时的口径：说清「没定位到」，不假装成功 */
const CITATION_MISS = '没能在这章正文里定位到这段原文（正文与检索用的文本对不上）。'

/** 引用指向的章节没了。书被重新导入过就会这样 */
const CITATION_NO_CHAPTER = '这条引用对应的章节现在不在书里了，书可能被重新导入过。'

/** 查找结果定位失败与引用回跳同口径：说清「没定位到」，不假装成功 */
const FIND_MISS = '没能在这章正文里定位到这条结果（检索用的文本与正文对不上）。'
const FIND_NO_CHAPTER = '这条结果对应的章节不在书里了，书可能被重新导入过。'

/** 边打边找：等手停下来再发 IPC，免得每敲一个字都查一遍 */
const FIND_DEBOUNCE_MS = 250
/** 一次最多回多少条。再多也翻不完，反而把左栏堆成一堵墙 */
const FIND_LIMIT = 30

/** 书签跳回失败的三种口径。都是「说清发生了什么」，不假装成功 */
const BOOKMARK_MISS = '这条书签的位置没能在正文里定位到（正文与生成书签时对不上）。'
const BOOKMARK_NO_CHAPTER = '这条书签对应的章节现在不在书里了，书可能被重新导入过。'
/** 同一页只有一条书签（主进程有唯一键挡着），第二次点必须说清而不是静默 */
const BOOKMARK_DUPLICATE = '这一页已经有书签了。'
const BOOKMARK_ADDED = '已加书签。'
const BOOKMARK_REMOVED = '已取消这条书签。'

/** 计时心跳：5 秒累一次，纯内存，不发 IPC */
const TICK_MS = 5000
/** 上报间隔：每分钟把攒下的整秒数写一次库 */
const REPORT_MS = 60_000

/**
 * 朗读停下的那一句。
 *
 * 只活在当前这次阅读会话里：`chapterId` + `cfi` 用来跨章回去，`page` 用来在顶栏
 * 说明「上次读到第几页」，`excerpt` 只是悬停时给人看的原文。
 */
type LastRead = {
  chapterId: number
  chapterIndex: number
  cfi: string
  page: number
  excerpt: string
}

/**
 * 章节文档的 base：`epub://<bookId>/<本章所在目录>/`。
 *
 * 这里不复用主进程的 `dirOf`：那一个处理的是 zip entry 名（可能含 `..`），
 * 这一个处理的是 URL，交给标准 URL API 处理 `../` 与编码更可靠。
 */
function chapterBaseHref(bookId: string, entry: string): string {
  const url = new URL(`epub://${bookId}/${entry}`)
  return url.href.slice(0, url.href.lastIndexOf('/') + 1)
}

export function ReaderPage({
  bookId,
  target,
  shellSidebarWidth,
  exitConfirmOpen = false,
  onRequestExit,
  registerFlushExit,
  onChromeChange,
  onFocusModeChange
}: {
  bookId: string
  /** 从笔记「回到原文」进来时指定落点；从书架进来传 null，沿用上次进度 */
  target?: ReadingTarget | null
  /** 壳层侧栏当前占用宽度，供 AI 面板算上限 */
  shellSidebarWidth: number
  /** 离开确认已打开时 Esc 只关确认，不再二次 requestExit */
  exitConfirmOpen?: boolean
  /** 请求离开阅读（由壳层弹出确认） */
  onRequestExit: () => void
  /** 确认离开前由壳层调用的 flush（偏好 / 进度 / 时长） */
  registerFlushExit: (fn: (() => void) | null) => void
  /** 把目录/书签交给壳层侧栏；卸载时清 null */
  onChromeChange: (value: ReadingChromeValue | null) => void
  /** 专注模式开关：壳层据此把侧栏一起收起来 */
  onFocusModeChange: (on: boolean) => void
}) {
  const [book, setBook] = useState<ReaderBook | null>(null)
  const [prefs, setPrefs] = useState<ReadingPrefs | null>(null)
  const [missing, setMissing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [chapterIndex, setChapterIndex] = useState(0)
  const [size, setSize] = useState({ width: 0, height: 0 })
  /** 每换一章 +1，用来触发「重排 → 定位」这条链 */
  const [docVersion, setDocVersion] = useState(0)
  const [page, setPage] = useState(1)
  const [pageCount, setPageCount] = useState(1)
  /** 当前全书进度，供阅读计划细条本地重算；不额外发 IPC */
  const [percentNow, setPercentNow] = useState(0)
  /**
   * 阅读锚点：上次真正阅读的位置。
   *
   * `wander` 表示当前停在一次远端跳转过去的位置上，但进度还没跟过来 ——
   * 此时顶栏给出「回到阅读位置」，退出书也不会把跳转写进续读位置；
   * 真读满 30 秒后才弹一句「要把进度更新到这里吗」。
   */
  const [anchor, setAnchor] = useState<ReadingAnchor | null>(null)
  const anchorRef = useRef<ReadingAnchor | null>(null)
  const ignoredTodayRef = useRef(false)
  const [wander, setWander] = useState(false)
  const wanderRef = useRef(false)
  const setWanderFlag = useCallback((value: boolean): void => {
    wanderRef.current = value
    setWander(value)
  }, [])
  /**
   * 「读满 30 秒了，要把进度更新到这里吗？」
   *
   * 远端跳转本身不弹窗：先让用户看，真读满一段才问一句；
   * 问的是「进度要不要跟过来」，不是「能不能跳」。
   */
  const [settlePrompt, setSettlePrompt] = useState<{ anchorLabel: string } | null>(null)
  const settlePromptRef = useRef(false)
  const closeSettlePrompt = useCallback((): void => {
    settlePromptRef.current = false
    setSettlePrompt(null)
  }, [])
  const positionRef = useRef<{ chapterId: number | null; cfi: string; percent: number }>({
    chapterId: null,
    cfi: '',
    percent: 0
  })
  const [panelOpen, setPanelOpen] = useState(false)
  const [highlights, setHighlights] = useState<Highlight[]>([])
  const [selection, setSelection] = useState<SelectionState | null>(null)
  const [active, setActive] = useState<{ highlight: Highlight; x: number; y: number } | null>(null)
  const [annotError, setAnnotError] = useState<string | null>(null)
  /** 当前环境不支持 CSS Custom Highlight API 时，界面上要明说，而不是静静地不画 */
  const [canHighlight, setCanHighlight] = useState(true)
  const [aiOpen, setAiOpen] = useState(false)
  const [aiSeed, setAiSeed] = useState<AiSeed | null>(null)
  const [citationNote, setCitationNote] = useState<string | null>(null)
  /** 书内查找：面板是否开着，以及这一次查到的结果 */
  const [findOpen, setFindOpen] = useState(false)
  const [findQuery, setFindQuery] = useState('')
  const [findHits, setFindHits] = useState<SearchHit[]>([])
  const [findBusy, setFindBusy] = useState(false)
  /** 查找请求本身失败（IPC 出错），与「没找到结果」是两回事 */
  const [findError, setFindError] = useState<string | null>(null)
  const [findNote, setFindNote] = useState<string | null>(null)
  /** 当前停在第几条结果上，从 0 数 */
  const [findIndex, setFindIndex] = useState(0)
  /** 每次打开查找都 +1：查找条已经开着时也要把焦点还给输入框 */
  const [findFocus, setFindFocus] = useState(0)
  /** 本书的书签，顺序与主进程一致（最近加的在前） */
  const [bookmarks, setBookmarks] = useState<Bookmark[]>([])
  /** 加 / 删 / 跳书签的一行提示，与引用提示同寿命（6 秒后自己收掉） */
  const [bookmarkNote, setBookmarkNote] = useState<string | null>(null)
  /** 点句定位时复用本章断句结果：同一份文档不重复拍平整章 */
  const speechCacheRef = useRef<{ doc: Document; segments: ReturnType<typeof speechSegments> } | null>(
    null
  )
  /** 当前页页首的 CFI：用来判断「这一页是不是已经有书签」，按钮文案跟着它变 */
  const [pageCfi, setPageCfi] = useState<string | null>(null)
  /** 朗读面板是否开着。语音与语速都落在同一条 ReadingPrefs 上 */
  const [speechOpen, setSpeechOpen] = useState(false)
  /** 朗读的一句提示（例如读到了最后一章），与书签提示同寿命 */
  const [speechNote, setSpeechNote] = useState<string | null>(null)
  /** 专注时长弹窗是否开着（进入专注前的设置） */
  const [focusSetOpen, setFocusSetOpen] = useState(false)
  /** 专注进行中：只记结束时刻，剩余时间由此推算，不靠累加 */
  const [focus, setFocus] = useState<{ endsAt: number } | null>(null)
  /** 剩余毫秒，每秒刷新一次 */
  const [focusRemaining, setFocusRemaining] = useState(0)
  /** 倒计时与 Esc 提示只在刚进入或有操作时露一下，其余时间不占正文 */
  const [focusHudOn, setFocusHudOn] = useState(false)
  /** 专注结束的提示（时间到 / 无法全屏），与其他事件提示同寿命 */
  const [focusNote, setFocusNote] = useState<string | null>(null)

  const stageRef = useRef<HTMLDivElement | null>(null)
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const paginatorRef = useRef<ChapterPaginator | null>(null)
  /**
   * 新文档载入后要跳到的位置：进度用 cfi、书内锚点用 fragment、往回翻章用 edge、
   * 引用回跳 / 跨书命中用 excerpt。`miss` 是这一条定位失败时要说的话 ——
   * 引用、书内查找、跨书命中失败的口径不同，不能共用一句。
   */
  const pendingRef = useRef<{
    cfi?: string
    fragment?: string
    edge?: 'end'
    excerpt?: string
    miss?: string
  } | null>(null)

  /** 朗读自动切章时置位：chapterIndex 的变化不是用户操作，不该停朗读 */
  const autoChapterRef = useRef(false)
  /** 自动切章后，等新文档载入再接着读 */
  const resumeReadRef = useRef(false)
  /** 上一次看到的章号：用来区分「用户换章」与「朗读自动换章」 */
  const speechChapterRef = useRef(chapterIndex)
  /** 朗读最近读到的那一句：章节 + 句首 CFI，离开后据此续读 */
  const lastSentenceRef = useRef<{ chapterId: number; cfi: string } | null>(null)
  /**
   * 最近一次朗读停下的那一句。与 `lastSentenceRef` 记的是同一处，
   * 但带上页码与原文，供顶栏「上次读到」与纸上的留痕使用。
   */
  const [lastRead, setLastRead] = useState<LastRead | null>(null)
  const lastReadRef = useRef<LastRead | null>(null)
  /** 回位后的闪烁计时器：换章或再次回位时先取消上一次 */
  const flashCancelRef = useRef<(() => void) | null>(null)
  /** 续读每次进阅读器只试一次，不能每换一章都重新开一次朗读 */
  const resumeTriedRef = useRef(false)
  /** 续读的章节与打开时的章节不一致：先切章，等新文档载入再从这里开始读 */
  const autoResumeCfiRef = useRef<string | null>(null)
  // 换书：续读位置与「正在读的句子」都是某本书的状态，不能带到下一本
  useEffect(() => {
    resumeTriedRef.current = false
    autoResumeCfiRef.current = null
    lastSentenceRef.current = null
    lastReadRef.current = null
    setLastRead(null)
  }, [bookId])

  /**
   * 阅读时长的三个时间戳。
   *
   * `activity` 每次按键 / 滚轮 / 点击 / 翻页都刷新；超过 5 分钟没动就停表。
   * 可见性与焦点分开记：窗口在后台时即使还有焦点也不该计时。
   */
  const activityRef = useRef(Date.now())
  const visibleRef = useRef(!document.hidden)
  const focusedRef = useRef(document.hasFocus())
  const markActivity = useCallback((): void => {
    activityRef.current = Date.now()
  }, [])

  /**
   * 版式只在这里算。`windowWidth` 与 `size` 分开传：断点说的是窗口宽度，
   * 而正文区因为壳层侧栏被占掉，比窗口窄。
   */
  const layoutRef = useRef<ReaderLayout | null>(null)
  const prefsRef = useRef<ReadingPrefs | null>(null)
  const windowWidth = useWindowWidth()

  /**
   * AI 面板宽度。偏好里存的是「用户想要多宽」，实际宽度还要看窗口当下给不给得起：
   * 够宽就给到他想要的最大值（上限 720），不够宽就先把面板收窄，正文保住最小宽后吃满剩余。
   * 拖动面板时同样只能在这个区间里拖。
   */
  const aiRange = useMemo(
    () =>
      aiPanelRange({
        windowWidth,
        shellSidebarWidth
      }),
    [windowWidth, shellSidebarWidth]
  )
  const aiWidth = useMemo(
    () =>
      computeAiPanelWidth({
        windowWidth,
        preferred: prefs?.aiPanelWidth ?? DEFAULT_PREFS.aiPanelWidth,
        shellSidebarWidth
      }),
    [prefs, windowWidth, shellSidebarWidth]
  )

  /** 只有带正文的节点才进阅读流：目录里的分组节点 href 是空串 */
  const readable = useMemo(() => book?.chapters.filter((item) => item.href !== '') ?? [], [book])

  const layout = useMemo(() => {
    if (!prefs || size.width <= 0 || size.height <= 0) return null
    return computeLayout({
      windowWidth,
      containerWidth: size.width,
      containerHeight: size.height,
      prefs
    })
  }, [prefs, size, windowWidth])

  /** 漫画走独立的图片阅读器；文字格式继续用分栏分页这条链路 */
  const isComic = book?.kind === 'comic'
  const comicModeRef = useRef(false)
  useEffect(() => {
    comicModeRef.current = isComic
  }, [isComic])

  const canLoad = book !== null && prefs !== null && (isComic || layout !== null)

  // 必须排在载入章节的 effect 之前：同一个 commit 里 ref 先写、再被读到
  useEffect(() => {
    layoutRef.current = layout
    prefsRef.current = prefs
  }, [layout, prefs])

  const chapter = readable[chapterIndex] ?? null

  /**
   * 系统朗读。一句一句读整章：当前页第一句开始，读到页底自动翻页，
   * 本章读完再问一次有没有下一章。用户手动翻页 / 换章时由下面几个入口停掉。
   */
  const readAloud = useReadAloud({
    docVersion,
    iframeRef,
    paginatorRef,
    engine: prefs?.ttsEngine ?? DEFAULT_PREFS.ttsEngine,
    endpoint: prefs?.ttsEndpoint ?? DEFAULT_PREFS.ttsEndpoint,
    api: prefs?.ttsApi ?? DEFAULT_PREFS.ttsApi,
    sampleRate: prefs?.ttsSampleRate ?? DEFAULT_PREFS.ttsSampleRate,
    voice:
      (prefs?.ttsEngine ?? DEFAULT_PREFS.ttsEngine) === 'http'
        ? (prefs?.ttsServerVoice ?? DEFAULT_PREFS.ttsServerVoice)
        : (prefs?.ttsVoice ?? DEFAULT_PREFS.ttsVoice),
    rate: prefs?.ttsRate ?? DEFAULT_PREFS.ttsRate,
    onPage: (pageNo, pages) => {
      setPage(pageNo)
      setPageCount(pages)
      // 听着书也是在读：刷新活动时间，否则连续听十分钟会被计时器判成离开
      markActivity()
    },
    onSentence: (range) => {
      const paginator = paginatorRef.current
      const cfi = paginator?.cfiAt(range)
      if (!book || !chapter || !cfi || !paginator) return
      lastSentenceRef.current = { chapterId: chapter.id, cfi }
      // 记下页码与原文：朗读停下后顶栏可以说明「上次读到第几页」，也能一键回去
      const next: LastRead = {
        chapterId: chapter.id,
        chapterIndex,
        cfi,
        page: paginator.page + 1,
        excerpt: range.toString().replace(/\s+/gu, ' ').trim().slice(0, 32)
      }
      lastReadRef.current = next
      setLastRead(next)
      saveSpeechResume(book.id, { chapterId: chapter.id, cfi, active: true })
    },
    onChapterEnd: () => {
      if (chapterIndex + 1 >= readable.length) {
        setSpeechNote('已经读到最后一章。')
        return false
      }
      autoChapterRef.current = true
      pendingRef.current = null
      setChapterIndex(chapterIndex + 1)
      return true
    }
  })
  const { status: speechStatus, stop: stopSpeech } = readAloud

  // 章号变了：若不是朗读自己切的章，立刻收声，免得下一句把页面又拽回去
  useEffect(() => {
    if (speechChapterRef.current === chapterIndex) return
    speechChapterRef.current = chapterIndex
    if (autoChapterRef.current) {
      autoChapterRef.current = false
      resumeReadRef.current = true
      return
    }
    stopSpeech()
  }, [chapterIndex, stopSpeech])

  // 自动切章后，等新文档载入（docVersion 变）再接着读
  useEffect(() => {
    if (!resumeReadRef.current) return
    resumeReadRef.current = false
    readAloud.start()
  }, [docVersion, readAloud.start])

  // 换书 / 卸载：系统语音不能留在后台继续念
  useEffect(() => () => stopSpeech(), [bookId, stopSpeech])

  useEffect(() => {
    if (!speechNote) return
    const timer = window.setTimeout(() => setSpeechNote(null), 6000)
    return () => window.clearTimeout(timer)
  }, [speechNote])

  /**
   * 顶栏的朗读开关。
   *
   * 正停在「上次读到」那一页时，从那一句接着读，而不是把整页从页首重念一遍；
   * 其余页面仍按页首开始，与原来的行为一致。
   */
  const toggleSpeech = (): void => {
    if (speechStatus !== 'idle') {
      readAloud.toggle()
      return
    }
    const last = lastReadRef.current
    const paginator = paginatorRef.current
    if (last && paginator && chapter && last.chapterId === chapter.id) {
      if (paginator.pageOfCfi(last.cfi) === paginator.page) {
        readAloud.start(last.cfi)
        return
      }
    }
    readAloud.toggle()
  }

  // ⑥ 取本章标注。换章、换书都要重取，翻页不用——标注是章级的
  useEffect(() => {
    if (!book || !chapter || isComic) {
      setHighlights([])
      return
    }
    let alive = true
    void window.api.notes
      .listChapter(book.id, chapter.id)
      .then((list) => {
        if (alive) setHighlights(list)
      })
      .catch((e: unknown) => {
        if (alive) setAnnotError(e instanceof Error ? e.message : '本章的标注没读出来')
      })
    return () => {
      alive = false
    }
  }, [book, chapter, isComic])

  // ⑦ 画高亮。文档换了、本章标注变了都要重画；翻页不用，Range 跟着 DOM 走，与 translateX 无关
  useEffect(() => {
    const win = iframeRef.current?.contentWindow
    const doc = iframeRef.current?.contentDocument
    if (!win || !doc) return
    if (!supportsHighlights(win)) {
      setCanHighlight(false)
      return
    }
    setCanHighlight(true)
    paintHighlights(win, doc, highlights)
    return () => clearHighlights(win)
  }, [highlights, docVersion])

  /**
   * ⑦.5 朗读停下后，把最后一句留在纸上。
   *
   * 停止 / 手动翻页 / 跳章都会清掉「正在读」的高亮，如果连痕迹一起清，
   * 用户就再也看不出刚才停在哪。这里换成更淡的一层；正在读或暂停时不画，
   * 因为当前句自己就有高亮，两层叠在一起只会糊成一片。
   */
  useEffect(() => {
    const win = iframeRef.current?.contentWindow
    const doc = iframeRef.current?.contentDocument
    if (!win || !doc) return
    const last = lastReadRef.current
    if (speechStatus !== 'idle' || !last || !chapter || last.chapterId !== chapter.id) {
      clearLastRead(win)
      return
    }
    const range = rangeFromPointCfi(doc, last.cfi)
    if (range) paintLastRead(win, range)
    else clearLastRead(win)
    return () => {
      clearLastRead(win)
      flashCancelRef.current?.()
      flashCancelRef.current = null
    }
  }, [speechStatus, docVersion, chapter])

  // ① 开书：书名、目录、上次读到哪里，一次拿齐
  useEffect(() => {
    let alive = true
    void (async () => {
      try {
        const [opened, saved] = await Promise.all([
          window.api.reader.open(bookId),
          window.api.settings.getPrefs()
        ])
        if (!alive) return
        if (!opened) {
          setMissing(true)
          return
        }
        setPrefs(saved)
        setBook(opened)
        const list = opened.chapters.filter((item) => item.href !== '')
        // 指定了章节就用它，否则回到上次读到的位置
        const wanted = target?.chapterId ?? opened.progress?.chapterId ?? null
        const found = list.findIndex((item) => item.id === wanted)
        setChapterIndex(found >= 0 ? found : 0)
        if (target?.excerpt) {
          // 跨书搜索的命中只有摘录、没有 CFI：等新文档就位后按摘录匹配（第 ⑤ 步）
          pendingRef.current = { excerpt: target.excerpt, miss: FIND_MISS }
        } else {
          // cfi 只在「确实要落在指定章节」时才跟着 target 走，
          // 否则会拿 A 章的 cfi 去定位 B 章，必然失败并退化成章首
          const cfi = target?.chapterId != null ? target.cfi : (opened.progress?.cfi ?? null)
          pendingRef.current = cfi ? { cfi } : null
        }
        // 书签读失败不该连带开不了书：单独拉，失败时在提示条上明说
        void window.api.bookmarks
          .list(bookId)
          .then((marks) => {
            if (alive) setBookmarks(marks)
          })
          .catch((e: unknown) => {
            if (alive) setBookmarkNote(e instanceof Error ? e.message : '书签没读出来')
          })
      } catch (e) {
        if (alive) setError(e instanceof Error ? e.message : '打开失败')
      }
    })()
    return () => {
      alive = false
    }
  }, [bookId, target])

  // ② 量正文区。首次同步量一次，之后交给 ResizeObserver
  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !book) return
    const measure = (): void => {
      const rect = stage.getBoundingClientRect()
      setSize({ width: rect.width, height: rect.height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(stage)
    return () => observer.disconnect()
  }, [book])

  // ③ 取回本章 XHTML、加工成无脚本同源文档、装进 iframe、建分页器
  useEffect(() => {
    const pagination = layoutRef.current
    const readingPrefs = prefsRef.current
    const iframe = iframeRef.current
    const chapter = book ? readable[chapterIndex] : undefined
    if (!canLoad || !book || !pagination || !readingPrefs || !iframe || !chapter || isComic) return

    let cancelled = false
    let blobUrl: string | null = null
    paginatorRef.current = null

    void (async () => {
      try {
        const response = await fetch(`epub://${book.id}/${chapter.href}`)
        if (!response.ok) throw new Error(`取不到章节内容（HTTP ${response.status}）`)
        const prepared = prepareChapter({
          html: await response.text(),
          baseHref: chapterBaseHref(book.id, chapter.href),
          themeCss: buildReaderCss(pagination, readingPrefs)
        })
        if (cancelled) return

        blobUrl = chapterBlobUrl(prepared)
        const loaded = new Promise<void>((resolve, reject) => {
          iframe.addEventListener('load', () => resolve(), { once: true })
          iframe.addEventListener('error', () => reject(new Error('章节文档没有加载成功')), {
            once: true
          })
        })
        // 尺寸必须在文档载入前定好，否则分页器量到的是错的版式
        iframe.style.width = `${pagination.frameWidth}px`
        iframe.style.height = `${pagination.pageHeight}px`
        iframe.src = blobUrl
        await loaded
        if (cancelled) return

        const doc = iframe.contentDocument
        if (!doc || !doc.body) throw new Error('本章没有正文')

        // 等字体就位再分页：字体晚到会让行高变化，页数就白算了
        await doc.fonts.ready
        if (cancelled) return

        paginatorRef.current = new ChapterPaginator(
          doc,
          pagination,
          chapter.spineIndex ?? chapterIndex
        )
        setError(null)
        setDocVersion((value) => value + 1)
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : '章节打开失败')
      }
    })()

    return () => {
      cancelled = true
      paginatorRef.current = null
      // Blob URL 不撤销就是内存泄漏，一章一个
      if (blobUrl) URL.revokeObjectURL(blobUrl)
    }
  }, [canLoad, book, readable, chapterIndex, isComic])

  // ④ 版式变化：先尺寸 → 再文档内样式 → 再重排 → 最后上报页数。这个顺序是硬约束
  useEffect(() => {
    const iframe = iframeRef.current
    const paginator = paginatorRef.current
    if (!iframe || !paginator || !layout || !prefs) return

    iframe.style.width = `${layout.frameWidth}px`
    iframe.style.height = `${layout.pageHeight}px`
    const style = iframe.contentDocument?.getElementById('reader-theme')
    if (style) style.textContent = buildReaderCss(layout, prefs)
    paginator.relayout(layout)

    setPage(paginator.page + 1)
    setPageCount(paginator.pages)
  }, [layout, prefs, docVersion])

  // ⑤ 新文档就位后再跳位置。必须排在 ④ 之后，否则会用旧版式的页码
  useEffect(() => {
    const paginator = paginatorRef.current
    const pending = pendingRef.current
    if (!paginator || !pending) return
    pendingRef.current = null
    if (pending.cfi) {
      // CFI 失效（正文与生成它时对不上）时，有摘录就按摘录兜底；都不成就明说
      if (!paginator.goToCfi(pending.cfi)) {
        const fallback = pending.excerpt ? paginator.goToExcerpt(pending.excerpt) : false
        if (!fallback && pending.miss) setCitationNote(pending.miss)
      }
    } else if (pending.edge === 'end') {
      paginator.goToPage(paginator.pages - 1)
    } else if (pending.fragment) {
      // 锚点找不到就停在章首：链接至少把用户带到了对的那一章
      paginator.goToElement(pending.fragment)
    } else if (pending.excerpt) {
      // 引用回跳 / 跨书命中：摘录要等新文档就位才能匹配，失败也必须明说
      setCitationNote(
        paginator.goToExcerpt(pending.excerpt) ? null : (pending.miss ?? CITATION_MISS)
      )
    }
    setPage(paginator.page + 1)
    setPageCount(paginator.pages)
  }, [docVersion])

  /**
   * 续读：上次离开时朗读还开着，就从停下的那一句接着读。
   *
   * 只认「继续阅读」这种不带落点进来的开书；从笔记、检索带着位置进来的不自动出声。
   * docVersion 为 0 时正文还没就位，等第一次载入完成再判断。
   */
  useEffect(() => {
    if (docVersion === 0 || !book || !chapter) return
    if (target?.chapterId != null || target?.excerpt) return
    if (resumeTriedRef.current) return
    const resume = loadSpeechResume(book.id)
    if (!resume?.active) {
      resumeTriedRef.current = true
      return
    }
    resumeTriedRef.current = true
    if (resume.chapterId === chapter.id) {
      readAloud.start(resume.cfi)
      return
    }
    // 进度与续读章节对不上（例如朗读自动翻章时进度写库慢了半拍）：以朗读位置为准
    const index = readable.findIndex((item) => item.id === resume.chapterId)
    if (index < 0) return
    pendingRef.current = { cfi: resume.cfi }
    autoResumeCfiRef.current = resume.cfi
    setChapterIndex(index)
  }, [docVersion, book, chapter, target, readable, readAloud.start])

  // 续读切了章：等新文档就位再开始读
  useEffect(() => {
    if (docVersion === 0) return
    const cfi = autoResumeCfiRef.current
    if (!cfi) return
    autoResumeCfiRef.current = null
    readAloud.start(cfi)
  }, [docVersion, readAloud.start])

  // 朗读开关状态落盘：只有「还开着」才自动续读；显式停止、手动翻页都不续
  useEffect(() => {
    const last = lastSentenceRef.current
    if (!book || !last) return
    saveSpeechResume(book.id, { ...last, active: speechStatus !== 'idle' })
  }, [speechStatus, book])

  // 阅读器自带主题：跟着偏好切，不污染一级页面的主题
  useEffect(() => {
    if (prefs) document.documentElement.dataset.theme = prefs.theme
  }, [prefs])

  const turn = useCallback(
    (direction: 1 | -1) => {
      markActivity()
      // 手动翻页就把朗读停下来：下一句的「自动翻页」会把页面又拽回正在读的位置
      stopSpeech()
      // 翻页时收掉浮条与浮层：它们的坐标锚在上一页的正文上，留着就是错位
      setActive(null)
      setSelection(null)
      const paginator = paginatorRef.current
      if (!paginator) return
      if (direction === 1 ? paginator.next() : paginator.prev()) {
        setPage(paginator.page + 1)
        setPageCount(paginator.pages)
        return
      }
      const target = chapterIndex + direction
      if (target < 0 || target >= readable.length) return
      // 往前翻章落到章首（新分页器本来就在章首），往回翻章要落到章尾
      pendingRef.current = direction === -1 ? { edge: 'end' } : null
      setChapterIndex(target)
    },
    [chapterIndex, readable.length, markActivity, stopSpeech]
  )

  /** 锚点所在章节下标；找不到（书被重新导入）返回 -1，此时不弹提示 */
  const anchorIndex = useCallback((): number => {
    const target = anchorRef.current
    if (!target || target.chapterId === null) return -1
    return readable.findIndex((item) => item.id === target.chapterId)
  }, [readable])

  const anchorText = useCallback((): string => {
    const target = anchorRef.current
    if (!target) return ''
    const index = anchorIndex()
    const where = index >= 0 ? `第 ${index + 1} 章` : '上次阅读位置'
    return `${where} · 全书 ${Math.round(target.percent * 100)}%`
  }, [anchorIndex])

  /**
   * 跳转的距离闸门。
   *
   * 只在显式跳转（目录、书签、搜索、引用）时调用；正常翻页不经过这里。
   * 判为远跳时**不弹窗**：先让用户跳过去看，读满 30 秒再由结算前的提示询问
   * 「要不要把进度更新到这里」——进章节的当下就问，等于拦住了一次正常浏览。
   */
  const guardedJump = useCallback(
    (input: { targetIndex: number; targetPage: number | null; run: () => void }): void => {
      // 还没有锚点（第一次打开、也没有历史进度）时不进入「随便看看」
      if (!anchorRef.current) {
        input.run()
        return
      }
      const paginator = paginatorRef.current
      const far = isFarJump({
        fromChapterIndex: chapterIndex,
        toChapterIndex: input.targetIndex,
        fromPage: chapterIndex === input.targetIndex ? (paginator?.page ?? null) : null,
        toPage: input.targetPage
      })
      if (!far) {
        input.run()
        return
      }
      // 位置先过去，但进度不跟：退出书仍回锚点，顶栏给出「回到阅读位置」
      setWanderFlag(true)
      input.run()
    },
    [chapterIndex, setWanderFlag]
  )

  /** 翻页后同步页码状态，让位置 effect 重新结算 */
  const syncPageFromPaginator = useCallback((): void => {
    const paginator = paginatorRef.current
    if (!paginator) return
    setPage(paginator.page + 1)
    setPageCount(paginator.pages)
    setPageCfi(paginator.currentCfi())
  }, [])

  /** 回到锚点：跨章走 pending，同章直接 goToCfi */
  const returnToAnchor = useCallback((): void => {
    const target = anchorRef.current
    if (!target) return
    const index =
      target.chapterId === null ? -1 : readable.findIndex((item) => item.id === target.chapterId)
    if (index < 0) return
    setWanderFlag(false)
    if (index !== chapterIndex) {
      pendingRef.current = { cfi: target.cfi }
      setChapterIndex(index)
      return
    }
    const paginator = paginatorRef.current
    if (!paginator || !paginator.goToCfi(target.cfi)) return
    syncPageFromPaginator()
  }, [chapterIndex, readable, setWanderFlag, syncPageFromPaginator])

  /** 回位后把那一句闪一下：目标可能停在一页中间，只翻页还不够醒目 */
  const flashLastRead = useCallback((): void => {
    const last = lastReadRef.current
    const win = iframeRef.current?.contentWindow
    const doc = iframeRef.current?.contentDocument
    if (!last || !win || !doc) return
    const range = rangeFromPointCfi(doc, last.cfi)
    if (!range) return
    flashCancelRef.current?.()
    flashCancelRef.current = flashRange(win, range, 2400)
  }, [])

  /**
   * 回到上次朗读停下的那一句。
   *
   * 与目录 / 书签这类显式跳转同一套闸门：同章近处直接翻页；远处或跨章先跳过去、
   * 进度不跟（顶栏仍可「回到阅读位置」）。章节找不到时如实说，不静默失败。
   */
  const returnToLastRead = useCallback((): void => {
    const last = lastReadRef.current
    if (!last) return
    const index = readable.findIndex((item) => item.id === last.chapterId)
    if (index < 0) {
      setSpeechNote('上次朗读的那一章已经不在书里了。')
      return
    }
    const paginator = paginatorRef.current
    guardedJump({
      targetIndex: index,
      targetPage: index === chapterIndex && paginator ? paginator.pageOfCfi(last.cfi) : null,
      run: () => {
        markActivity()
        stopSpeech()
        setActive(null)
        setSelection(null)
        if (index !== chapterIndex) {
          pendingRef.current = { cfi: last.cfi }
          setChapterIndex(index)
          return
        }
        if (!paginatorRef.current?.goToCfi(last.cfi)) {
          setSpeechNote('没能在这章正文里定位到上次读到的位置。')
          return
        }
        syncPageFromPaginator()
        flashLastRead()
      }
    })
  }, [
    readable,
    chapterIndex,
    guardedJump,
    markActivity,
    stopSpeech,
    syncPageFromPaginator,
    flashLastRead
  ])

  /**
   * 当前位置是否仍远离锚点。
   *
   * 读满 30 秒时用它决定要不要问一句：用户已经自己翻回锚点附近的话，
   * 直接按普通阅读结算，不再打扰。
   */
  const farFromAnchor = useCallback((): boolean => {
    const target = anchorRef.current
    const paginator = paginatorRef.current
    if (!target || !paginator) return false
    const anchorIdx =
      target.chapterId === null ? -1 : readable.findIndex((item) => item.id === target.chapterId)
    if (anchorIdx < 0) return false
    return isFarJump({
      fromChapterIndex: anchorIdx,
      toChapterIndex: chapterIndex,
      fromPage: anchorIdx === chapterIndex ? paginator.pageOfCfi(target.cfi) : null,
      toPage: anchorIdx === chapterIndex ? paginator.page : null
    })
  }, [readable, chapterIndex])

  /** 更新进度：结算会把锚点一起前移，并退出「随便看看」 */
  const confirmSettle = useCallback((): void => {
    closeSettlePrompt()
    void settleRef.current(positionRef.current)
  }, [closeSettlePrompt])

  /** 当天忽略：保持原进度，今天不再追问；顶栏保留回到锚点的入口 */
  const ignoreSettle = useCallback((): void => {
    if (book) void window.api.reading.jumpIgnore(book.id).catch(() => {})
    ignoredTodayRef.current = true
    closeSettlePrompt()
    setWanderFlag(true)
  }, [book, closeSettlePrompt, setWanderFlag])

  /** 回到锚点：关掉提示并带用户回去，进度不变 */
  const returnFromPrompt = useCallback((): void => {
    closeSettlePrompt()
    returnToAnchor()
  }, [closeSettlePrompt, returnToAnchor])

  const goToChapterById = useCallback(
    (chapterId: number) => {
      const index = readable.findIndex((item) => item.id === chapterId)
      if (index < 0 || index === chapterIndex) return
      guardedJump({
        targetIndex: index,
        targetPage: null,
        run: () => {
          markActivity()
          stopSpeech()
          pendingRef.current = null
          setChapterIndex(index)
        }
      })
    },
    [readable, chapterIndex, markActivity, stopSpeech, guardedJump]
  )

  /**
   * 点引用上标：跳到那一章的原文处，并把那段原文闪一下。
   *
   * 三种结果都要如实呈现：定位成功（闪烁）、跳到章了但没匹配上（提示条）、
   * 章节都不在了（提示条）。没有第四种「什么都不发生」。
   */
  const goToCitation = useCallback(
    (citation: Citation) => {
      const index =
        citation.chapterId === null
          ? -1
          : readable.findIndex((item) => item.id === citation.chapterId)

      if (index >= 0 && index !== chapterIndex) {
        // 跨章：摘录挂上，等新文档就位后由 ⑤ 号 effect 去定位
        guardedJump({
          targetIndex: index,
          targetPage: null,
          run: () => {
            stopSpeech()
            setCitationNote(null)
            pendingRef.current = { excerpt: citation.excerpt }
            setChapterIndex(index)
          }
        })
        return
      }
      if (index < 0 && citation.chapterId !== null) {
        setCitationNote(CITATION_NO_CHAPTER)
        return
      }
      // 就在本章，或引用没带章节号：只在本章里找，不动文档
      const targetPage = paginatorRef.current?.pageOfExcerpt(citation.excerpt) ?? null
      guardedJump({
        targetIndex: chapterIndex,
        targetPage,
        run: () => {
          stopSpeech()
          setCitationNote(null)
          const found = paginatorRef.current?.goToExcerpt(citation.excerpt) ?? false
          if (!found) {
            setCitationNote(CITATION_MISS)
            return
          }
          syncPageFromPaginator()
        }
      })
    },
    [readable, chapterIndex, stopSpeech, guardedJump, syncPageFromPaginator]
  )

  useEffect(() => {
    if (!citationNote) return
    const timer = window.setTimeout(() => setCitationNote(null), 6000)
    return () => window.clearTimeout(timer)
  }, [citationNote])

  const openFind = useCallback(() => {
    setFindOpen(true)
    setFindFocus((token) => token + 1)
  }, [])

  /** 收起面板但保留关键词：再按 ⌘F 时还看得见上一次查的是什么 */
  const closeFind = useCallback(() => {
    setFindOpen(false)
    setFindBusy(false)
  }, [])

  // 换书时把查找连同关键词一起清掉：上一本的查询与结果留着只会误导
  useEffect(() => {
    closeFind()
    setFindQuery('')
    setFindHits([])
    setFindError(null)
    setFindNote(null)
  }, [bookId, closeFind])

  /**
   * 查找取数：防抖后问主进程。
   *
   * 关键词里只有标点时不必发请求 —— 入库侧按 bigram 切不出任何 token，查了必然是空，
   * 那种「查了但没结果」会让人误以为书里根本没有。
   */
  useEffect(() => {
    if (!findOpen) return
    const keyword = findQuery.trim()
    if (keyword === '' || !isSearchableQuery(keyword)) {
      setFindHits([])
      setFindIndex(0)
      setFindBusy(false)
      setFindError(null)
      return
    }

    let alive = true
    setFindBusy(true)
    setFindError(null)
    const timer = window.setTimeout(() => {
      void window.api.library
        .search(bookId, keyword, FIND_LIMIT)
        .then((hits) => {
          if (!alive) return
          setFindHits(hits)
          setFindIndex(0)
          setFindBusy(false)
        })
        .catch((e: unknown) => {
          if (!alive) return
          setFindError(e instanceof Error ? e.message : '查找没成功')
          setFindBusy(false)
        })
    }, FIND_DEBOUNCE_MS)

    return () => {
      alive = false
      window.clearTimeout(timer)
    }
  }, [findOpen, findQuery, bookId])

  // 查找提示与引用提示一样是「事件不是状态」，过一会儿收掉
  useEffect(() => {
    if (!findNote) return
    const timer = window.setTimeout(() => setFindNote(null), 6000)
    return () => window.clearTimeout(timer)
  }, [findNote])

  const chapterTitleOf = useCallback(
    (chapterId: number | null): string => {
      if (chapterId === null) return '未标注章节'
      return book?.chapters.find((item) => item.id === chapterId)?.title ?? '章节已不在书里'
    },
    [book]
  )

  /**
   * 点一条查找结果：跳到那一章，并把命中的那段闪一下。
   *
   * 与引用回跳共用同一套定位路径（`goToExcerpt`）：跨章时把摘录挂到 pendingRef 上，
   * 等新文档就位后由 ⑤ 号 effect 去定位。定位失败要明说，不假装成功。
   */
  const goToHit = useCallback(
    (hit: SearchHit) => {
      const index =
        hit.chapterId === null ? -1 : readable.findIndex((item) => item.id === hit.chapterId)
      if (index < 0) {
        setFindNote(FIND_NO_CHAPTER)
        return
      }
      const targetPage =
        index === chapterIndex ? (paginatorRef.current?.pageOfExcerpt(hit.text) ?? null) : null

      guardedJump({
        targetIndex: index,
        targetPage,
        run: () => {
          stopSpeech()
          setFindNote(null)
          if (index !== chapterIndex) {
            pendingRef.current = { excerpt: hit.text, miss: FIND_MISS }
            setChapterIndex(index)
            return
          }
          if (!paginatorRef.current?.goToExcerpt(hit.text)) {
            setFindNote(FIND_MISS)
            return
          }
          syncPageFromPaginator()
        }
      })
    },
    [readable, chapterIndex, stopSpeech, guardedJump, syncPageFromPaginator]
  )

  /** 点某一条结果：先记住是第几条（查找条要显示「第 N / M 条」），再跳过去 */
  const pickHit = useCallback(
    (index: number) => {
      const hit = findHits[index]
      if (!hit) return
      setFindIndex(index)
      goToHit(hit)
    },
    [findHits, goToHit]
  )

  /** 上一条 / 下一条：到头绕回来，一直按总能转一圈 */
  const stepHit = useCallback(
    (delta: 1 | -1) => {
      if (findHits.length === 0) return
      pickHit((findIndex + delta + findHits.length) % findHits.length)
    },
    [findHits.length, findIndex, pickHit]
  )

  /** 处理书内的一次链接点击：内链自己跳，外链交系统，其余忽略 */
  const openLink = useCallback(
    (href: string, currentEntry: string) => {
      if (!book) return
      stopSpeech()
      const target = classifyLink(href, chapterBaseHref(book.id, currentEntry), book.id)

      if (target.kind === 'anchor') {
        paginatorRef.current?.goToElement(target.fragment)
        return
      }
      if (target.kind === 'external') {
        void window.api.shell.openExternal(target.url)
        return
      }
      if (target.kind === 'ignore') return

      const index = readable.findIndex((item) => item.href === target.entry)
      if (index < 0) return
      if (index === chapterIndex) {
        // 同一章里跳锚点：不值得重新载一遍文档
        if (target.fragment) paginatorRef.current?.goToElement(target.fragment)
        return
      }
      pendingRef.current = target.fragment ? { fragment: target.fragment } : null
      setChapterIndex(index)
    },
    [book, readable, chapterIndex, stopSpeech]
  )

  /**
   * 落库当前位置。
   *
   * 全书进度按「可读章节数」折算，不按字数 —— 正文没有全量分页统计，
   * 拿字数当分母只会造出一个看着精确、实际是猜的百分比。
   */
  const saveNow = useCallback(() => {
    // 停在远跳过去、还没确认更新进度的位置上时不落库：退出后重新打开应回到锚点
    if (wanderRef.current) return
    const paginator = paginatorRef.current
    if (!book || !paginator || !chapter) return
    void window.api.reader.saveProgress({
      bookId: book.id,
      cfi: paginator.currentCfi(),
      chapterId: chapter.id,
      // 与「加书签」共用同一个公式，两处不会各自演化出两个百分比
      percent: bookPercent(chapterIndex, paginator.chapterFraction(), readable.length)
    })
  }, [book, readable, chapter, chapterIndex])

  const saveNowRef = useRef(saveNow)
  useEffect(() => {
    saveNowRef.current = saveNow
  }, [saveNow])

  // ── 书签 ─────────────────────────────────────────────────────────────

  /** 当前这一页已有的书签；按钮文案与列表高亮都跟着它变 */
  const currentBookmark = useMemo(
    () => (pageCfi === null ? null : (bookmarks.find((item) => item.cfi === pageCfi) ?? null)),
    [bookmarks, pageCfi]
  )

  // 每翻一页 / 换一章 / 重排后重算页首 CFI。挂在 page 上而不是直接读 ref，
  // 是为了读到的分页器与刚刚渲染出来的那一页是同一个状态
  useEffect(() => {
    setPageCfi(paginatorRef.current?.currentCfi() ?? null)
  }, [page, pageCount, chapterIndex, docVersion])

  // 计划细条用的当前进度：与 saveProgress、书签共用同一个公式
  useEffect(() => {
    const paginator = paginatorRef.current
    if (!book || !paginator || !chapter) return
    // 换章瞬间 ref 里可能还是上一章的分页器；spine 对不上就等新文档就位
    if (paginator.spine !== (chapter.spineIndex ?? chapterIndex)) return
    const value = bookPercent(chapterIndex, paginator.chapterFraction(), readable.length)
    const cfi = paginator.currentCfi()
    positionRef.current = { chapterId: chapter.id, cfi, percent: value }
    setPercentNow(value)
  }, [book, chapter, page, pageCount, chapterIndex, docVersion, readable.length])

  // 计划里的「今日还需读 N 页」按排版折算：把每章页数记下来，报告页也能算。
  // 拖窗口会连续重排，等排版稳定一下再写，避免一次拖动打出一串写入。
  const savedPagesRef = useRef<string | null>(null)
  useEffect(() => {
    if (!book || isComic || pageCount < 1) return
    const mark = `${book.id}:${pageCount}`
    if (savedPagesRef.current === mark) return
    const timer = window.setTimeout(() => {
      savedPagesRef.current = mark
      void window.api.settings.set(`reader.pages.${book.id}`, String(pageCount))
    }, 600)
    return () => window.clearTimeout(timer)
  }, [book, isComic, pageCount])

  /** 漫画翻页：更新位置并重置「读满」计时，停在某页读够时间才算推进 */
  const comicPositionChange = useCallback(
    (position: { chapterId: number; cfi: string; percent: number }): void => {
      positionRef.current = position
      planDwellRef.current = 0
    },
    []
  )

  const addBookmark = useCallback(async () => {
    const paginator = paginatorRef.current
    if (!book || !paginator || !chapter) return
    try {
      // 现场取 CFI 与摘录：不吃 600 毫秒防抖后的旧 state，否则记下的是上一页
      const result = await window.api.bookmarks.add({
        bookId: book.id,
        chapterId: chapter.id,
        cfi: paginator.currentCfi(),
        excerpt: paginator.pageStartExcerpt(),
        label: null,
        percent: bookPercent(chapterIndex, paginator.chapterFraction(), readable.length)
      })
      setBookmarks((list) =>
        list.some((item) => item.id === result.bookmark.id) ? list : [result.bookmark, ...list]
      )
      // 同一页再点一次会被主进程的唯一键挡住：必须说清，不能让人以为点了没反应
      setBookmarkNote(result.created ? BOOKMARK_ADDED : BOOKMARK_DUPLICATE)
      setPageCfi(result.bookmark.cfi)
    } catch (e) {
      setBookmarkNote(e instanceof Error ? e.message : '书签没有保存成功')
    }
  }, [book, chapter, chapterIndex, readable.length])

  const removeBookmark = useCallback(async (id: number) => {
    try {
      await window.api.bookmarks.remove(id)
      setBookmarks((list) => list.filter((item) => item.id !== id))
      setBookmarkNote(BOOKMARK_REMOVED)
    } catch (e) {
      setBookmarkNote(e instanceof Error ? e.message : '书签没有删掉')
    }
  }, [])

  /**
   * 跳回一条书签。CFI 是唯一精确手段，同章内定位不到就退一步按摘录匹配；
   * 章节没了（书被重导入）直接说清，不把人丢在章首装作成功了。
   */
  const goToBookmark = useCallback(
    (mark: Bookmark) => {
      const index =
        mark.chapterId === null ? -1 : readable.findIndex((item) => item.id === mark.chapterId)
      if (index < 0) {
        setCitationNote(BOOKMARK_NO_CHAPTER)
        return
      }
      const paginator = index === chapterIndex ? paginatorRef.current : null
      const targetPage = paginator
        ? (paginator.pageOfCfi(mark.cfi) ??
          (mark.excerpt !== '' ? paginator.pageOfExcerpt(mark.excerpt) : null))
        : null

      guardedJump({
        targetIndex: index,
        targetPage,
        run: () => {
          stopSpeech()
          setBookmarkNote(null)
          if (index !== chapterIndex) {
            // 跨章：把 CFI 与摘录一起挂上，新文档就位后由第 ⑤ 步去定位
            pendingRef.current = { cfi: mark.cfi, excerpt: mark.excerpt, miss: BOOKMARK_MISS }
            setChapterIndex(index)
            return
          }
          const current = paginatorRef.current
          if (!current) return
          if (current.goToCfi(mark.cfi)) {
            syncPageFromPaginator()
            return
          }
          if (mark.excerpt !== '' && current.goToExcerpt(mark.excerpt)) {
            syncPageFromPaginator()
            return
          }
          setCitationNote(BOOKMARK_MISS)
        }
      })
    },
    [readable, chapterIndex, stopSpeech, guardedJump, syncPageFromPaginator]
  )

  // 书签提示与引用提示一样是「事件不是状态」，过一会儿收掉
  useEffect(() => {
    if (!bookmarkNote) return
    const timer = window.setTimeout(() => setBookmarkNote(null), 6000)
    return () => window.clearTimeout(timer)
  }, [bookmarkNote])

  // ── 阅读时长 ─────────────────────────────────────────────────────────

  /**
   * 时长采集。口径（设置页有一句话写明，避免被当成 bug）：
   * **窗口可见 + 有焦点 + 连续 5 分钟内有操作**，人离开即停表。
   *
   * 心跳 5 秒一次、纯内存累加，零 IPC；每 60 秒把攒下的整秒数写一次库。
   * **只有 await 成功才把本地增量清零** —— 累加写的重复投递是这条通道独有的坑，
   * 宁可少记不可多记；失败时残差留在本地、下一次连同它一起重投，长期不漂移。
   */
  const creditRef = useRef(0)
  const lastTickRef = useRef(0)
  const readingFailRef = useRef(0)
  /**
   * 结算的两个输入：当前进度与「本章 / 本页已经连续读了多久」。
   *
   * 只有读满一段才结算，目录跳章、随便翻页不会动锚点与计划快照。
   * 用 ref 是因为计时心跳是稳定回调，不能每章重建一次 interval。
   */
  const bookIdRef = useRef('')
  const planDwellRef = useRef(0)

  useEffect(() => {
    bookIdRef.current = book?.id ?? ''
  }, [book])

  // 锚点与「今天已忽略」只在进书时取一次；之后的推进由结算自己维护
  useEffect(() => {
    if (!book) return
    let alive = true
    void window.api.reading.anchorGet(book.id).then(
      (state) => {
        if (!alive) return
        anchorRef.current = state.anchor
        setAnchor(state.anchor)
        ignoredTodayRef.current = state.ignoredToday
      },
      () => {
        // 读不到锚点只是少了「回到阅读位置」，不该挡住阅读
      }
    )
    return () => {
      alive = false
    }
  }, [book])

  /** 读满一段后结算：更新位置、锚点与计划快照（主进程按有没有计划决定快照） */
  const settlePosition = useCallback(
    async (position: { chapterId: number | null; cfi: string; percent: number }): Promise<void> => {
      if (!book || position.chapterId === null || position.cfi === '') return
      try {
        await window.api.reading.settle(
          book.id,
          position.chapterId,
          position.cfi,
          position.percent
        )
        const next: ReadingAnchor = {
          chapterId: position.chapterId,
          cfi: position.cfi,
          percent: position.percent
        }
        anchorRef.current = next
        setAnchor(next)
        setWanderFlag(false)
      } catch {
        // 结算失败不打断阅读；下一次读满会再试
      }
    },
    [book, setWanderFlag]
  )

  const settleRef = useRef(settlePosition)
  useEffect(() => {
    settleRef.current = settlePosition
  }, [settlePosition])

  // 心跳是稳定回调，不能每章重建；把「离锚点多远」「锚点怎么说」放进 ref 里读最新值
  const farFromAnchorRef = useRef(farFromAnchor)
  useEffect(() => {
    farFromAnchorRef.current = farFromAnchor
  }, [farFromAnchor])
  const anchorTextRef = useRef(anchorText)
  useEffect(() => {
    anchorTextRef.current = anchorText
  }, [anchorText])

  // 换章重新计时：上一章读的时间不能算成这一章的「读满」
  useEffect(() => {
    planDwellRef.current = 0
  }, [book?.id, chapterIndex])

  const pump = useCallback((now: number): void => {
    const credited = creditMs({
      now,
      lastTickAt: lastTickRef.current,
      lastActivityAt: activityRef.current,
      // 分页器不在位（换章载入中）时不算：那一段屏幕上根本没有正文；
      // 漫画没有分页器，只要书开着，翻页与阅读同样在计时。
      // 弹着「要不要更新进度」时也停表：这一段是在做选择，不是在读书
      active:
        visibleRef.current &&
        focusedRef.current &&
        !settlePromptRef.current &&
        (paginatorRef.current !== null || comicModeRef.current),
      idleMs: IDLE_MS
    })
    creditRef.current += credited
    if (credited > 0) {
      planDwellRef.current += credited
      // 读满一个窗口才结算：正常翻页、滚动不经过任何提示
      if (planTouchDue(planDwellRef.current)) {
        planDwellRef.current = 0
        const position = positionRef.current
        if (bookIdRef.current === '' || position.chapterId === null || position.cfi === '') {
          // 位置还没就位：这一轮不结算，下一轮再说
        } else if (settlePromptRef.current) {
          // 提示还开着，不叠第二个
        } else if (wanderRef.current && farFromAnchorRef.current()) {
          // 远跳之后真读满了一段：这时才问「进度要不要跟过来」
          if (!ignoredTodayRef.current) {
            settlePromptRef.current = true
            setSettlePrompt({ anchorLabel: anchorTextRef.current() })
          }
        } else {
          void settleRef.current(position)
        }
      }
    }
    lastTickRef.current = now
  }, [])

  const flushReading = useCallback(async (): Promise<void> => {
    pump(Date.now())
    const seconds = Math.floor(creditRef.current / 1000)
    if (seconds <= 0) return
    try {
      // bookId 一起上报：统计要能回答「时间花在哪本书上」，空串进早期记录桶
      await window.api.reading.addSeconds(book?.id ?? '', seconds)
      // 清零放在成功分支的第一句：没确认写进去就清零等于把这段时长弄丢了
      creditRef.current -= seconds * 1000
      readingFailRef.current = 0
      setUnrecordedMs(0)
    } catch {
      readingFailRef.current += 1
      // 一次失败多半是瞬时抖动，连着两次才在设置页明说「有多少没能记入」
      if (readingFailRef.current >= 2) setUnrecordedMs(creditRef.current)
    }
  }, [pump, book])

  const flushReadingRef = useRef(flushReading)
  useEffect(() => {
    flushReadingRef.current = flushReading
  }, [flushReading])

  useEffect(() => {
    if (!canLoad) return
    lastTickRef.current = Date.now()
    activityRef.current = Date.now()
    const tick = window.setInterval(() => pump(Date.now()), TICK_MS)
    const report = window.setInterval(() => void flushReadingRef.current(), REPORT_MS)
    return () => {
      window.clearInterval(tick)
      window.clearInterval(report)
    }
  }, [canLoad, pump])

  // 可见性 / 焦点一变就立刻结算：切后台之后那一段本来就不该记
  useEffect(() => {
    const onVisibility = (): void => {
      visibleRef.current = !document.hidden
      if (document.hidden) void flushReadingRef.current()
    }
    const onFocus = (): void => {
      focusedRef.current = true
      markActivity()
    }
    const onBlur = (): void => {
      focusedRef.current = false
      void flushReadingRef.current()
    }
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [markActivity])

  // 操作信号：父文档与正文 iframe 都要听（焦点在正文里时父文档收不到事件）
  useEffect(() => {
    const docs = [document, iframeRef.current?.contentDocument].filter(
      (doc): doc is Document => Boolean(doc)
    )
    const bump = (): void => markActivity()
    const events = ['keydown', 'wheel', 'pointerdown'] as const
    for (const doc of docs) {
      for (const name of events) doc.addEventListener(name, bump, { passive: true })
    }
    return () => {
      for (const doc of docs) {
        for (const name of events) doc.removeEventListener(name, bump)
      }
    }
  }, [docVersion, markActivity])

  // 翻页/换章后延迟落库：每翻一页写一次 IPC 没有意义
  useEffect(() => {
    if (!book) return
    const timer = window.setTimeout(() => saveNowRef.current(), 600)
    return () => window.clearTimeout(timer)
  }, [book, page, chapterIndex, docVersion])

  // 防抖窗口内直接退出（关窗、Cmd+Q）会丢掉最后一次翻页，所以失焦时补一次
  useEffect(() => {
    const flush = (): void => saveNowRef.current()
    window.addEventListener('blur', flush)
    return () => window.removeEventListener('blur', flush)
  }, [])

  // ⑧ 划词：文档里任何一次选区变化都先落到 state，坐标换算到 .reader__stage 上
  useEffect(() => {
    const doc = iframeRef.current?.contentDocument
    const iframe = iframeRef.current
    const stage = stageRef.current
    if (!doc || !iframe || !stage || !chapter) return

    setSelection(null)

    const onSelectionChange = (): void => {
      const current = doc.getSelection()
      if (!current || current.rangeCount === 0 || current.isCollapsed) {
        setSelection(null)
        return
      }
      const range = current.getRangeAt(0)
      const anchor = anchorOf(range)
      if (!anchor) {
        setSelection(null)
        return
      }
      const span = spanFromSelection(doc, range, chapter.spineIndex ?? chapterIndex)
      if (!span) {
        setSelection(null)
        return
      }
      const iframeRect = iframe.getBoundingClientRect()
      const stageRect = stage.getBoundingClientRect()
      setSelection({
        ...span,
        tooLong: span.text.length > MAX_HIGHLIGHT_CHARS,
        x: iframeRect.left - stageRect.left + anchor.x,
        y: iframeRect.top - stageRect.top + anchor.y
      })
      setActive(null)
    }

    doc.addEventListener('selectionchange', onSelectionChange)
    return () => doc.removeEventListener('selectionchange', onSelectionChange)
  }, [docVersion, chapter, chapterIndex])

  /**
   * 把点击到的那句话设为当前进度。
   *
   * 这是用户显式的「我读到这里了」，与读满 30 秒的自动结算不同：立刻写进度与锚点、
   * 退出「随便看看」，并把这句话留成「上次读到」的痕迹。进度仍按页折算，
   * 与翻页、书签、阅读计划共用同一个公式，不另造一套百分比。
   */
  const setPositionAt = useCallback(
    (range: Range): void => {
      const paginator = paginatorRef.current
      if (!book || !chapter || !paginator) return
      const win = range.startContainer.ownerDocument?.defaultView
      const cfi = paginator.cfiAt(range)
      const page = paginator.page + 1
      const excerpt = range.toString().replace(/\s+/gu, ' ').trim().slice(0, 32)
      const percent = bookPercent(chapterIndex, paginator.chapterFraction(), readable.length)

      const next: LastRead = { chapterId: chapter.id, chapterIndex, cfi, page, excerpt }
      lastReadRef.current = next
      lastSentenceRef.current = { chapterId: chapter.id, cfi }
      positionRef.current = { chapterId: chapter.id, cfi, percent }
      setLastRead(next)

      // 立刻画痕迹并闪一下：不必等换章或停止朗读时再由 effect 补画
      if (win) {
        paintLastRead(win, range)
        flashCancelRef.current?.()
        flashCancelRef.current = flashRange(win, range, 1600)
      }

      // 续读位置跟着走：下次「继续阅读」或点朗读时从这里开始，保留原有的是否自动续读
      const resume = loadSpeechResume(book.id)
      saveSpeechResume(book.id, {
        chapterId: chapter.id,
        cfi,
        active: resume?.active === true
      })

      void settleRef.current({ chapterId: chapter.id, cfi, percent })
    },
    [book, chapter, chapterIndex, readable.length]
  )

  // ⑨ 点正文：命中已有高亮就开浮层，否则把点到的那一句设为当前进度。
  // 链接优先于两者：点链接是导航，不该被批注浮层或定位抢走
  useEffect(() => {
    const doc = iframeRef.current?.contentDocument
    const iframe = iframeRef.current
    const stage = stageRef.current
    if (!doc || !iframe || !stage) return
    const win = iframe.contentWindow
    if (!win) return

    /** 按下鼠标时是否已经有选区：拖选、双击选词结束也会冒出 click，不能拿来设位置 */
    let selecting = false
    const onMouseDown = (): void => {
      selecting = doc.getSelection()?.isCollapsed === false
    }

    /** 本章断句结果按文档缓存：悬停与点击都复用，不每动一下鼠标就拍平整章 */
    const segmentsOf = (): ReturnType<typeof speechSegments> => {
      const cached = speechCacheRef.current
      if (cached?.doc === doc) return cached.segments
      const segments = speechSegments(doc)
      speechCacheRef.current = { doc, segments }
      return segments
    }

    const onClick = (event: MouseEvent): void => {
      const node = event.target as { closest?: (selector: string) => Element | null } | null
      if (node?.closest?.('a[href]')) return
      // 正在选字：这一下是划词，不是定位
      if (selecting || doc.getSelection()?.isCollapsed === false) return

      const caret = doc.caretRangeFromPoint(event.clientX, event.clientY)
      if (!caret) {
        setActive(null)
        return
      }
      const hit = highlightAt(doc, highlights, caret.startContainer, caret.startOffset)
      if (!hit) {
        setActive(null)
        // 点正文空白（body / html 本身）不是一句话，不拿它改进度
        const blank = event.target === doc.body || event.target === doc.documentElement
        if (blank || speechStatus !== 'idle') return
        const segment = sentenceAtPoint(segmentsOf(), caret)
        if (segment) setPositionAt(segment.range)
        return
      }

      const range = rangeFromSpan(doc, hit.startCfi, hit.endCfi)
      const anchor = range ? anchorOf(range) : null
      const iframeRect = iframe.getBoundingClientRect()
      const stageRect = stage.getBoundingClientRect()
      const rawTop = iframeRect.top - stageRect.top + (anchor ? anchor.y : event.clientY)
      const left = iframeRect.left - stageRect.left + (anchor ? anchor.x : event.clientX)
      setSelection(null)
      setActive({
        highlight: hit,
        // 夹在正文区里：贴底时往上收，贴顶时往下放，避免被 .reader__stage 的 overflow 裁掉
        x: Math.min(Math.max(8, left), Math.max(8, stageRect.width - 8)),
        y: Math.min(Math.max(8, rawTop + 8), Math.max(8, stageRect.height - POPOVER_MAX_HEIGHT - 8))
      })
    }

    /** 指针停在那一句上：只有句号变化时才重画注册表，不跟着每次 mousemove 抖 */
    let hoverIndex = -1
    let hoverFrame = 0
    let hoverPoint: { x: number; y: number } | null = null

    /** 能点时给 pointer，离开就恢复书自己的光标 */
    const setPointer = (on: boolean): void => {
      if (on) doc.documentElement.style.cursor = 'pointer'
      else if (doc.documentElement.style.cursor === 'pointer') {
        doc.documentElement.style.removeProperty('cursor')
      }
    }

    const clearHover = (): void => {
      if (hoverIndex === -1) return
      hoverIndex = -1
      clearHoverSentence(win)
      setPointer(false)
    }

    /**
     * 悬停到某一句上时铺一层浅色，告诉用户「点这一句就能把进度设到这里」。
     *
     * 选字、朗读进行时不给提示：这两种状态下点击本来就不改位置，画出来反而是骗人。
     */
    const paintHover = (): void => {
      hoverFrame = 0
      if (hoverPoint === null) return
      if (selecting || speechStatus !== 'idle' || doc.getSelection()?.isCollapsed === false) {
        clearHover()
        return
      }
      const caret = doc.caretRangeFromPoint(hoverPoint.x, hoverPoint.y)
      if (!caret || highlightAt(doc, highlights, caret.startContainer, caret.startOffset)) {
        clearHover()
        return
      }
      const segments = segmentsOf()
      const segment = sentenceAtPoint(segments, caret)
      const index = segment ? segments.indexOf(segment) : -1
      if (!segment || index === hoverIndex) return
      hoverIndex = index
      paintHoverSentence(win, segment.range)
      setPointer(true)
    }

    const onMouseMove = (event: MouseEvent): void => {
      const node = event.target as { closest?: (selector: string) => Element | null } | null
      const link = node?.closest?.('a[href]')
      // 链接是导航，点了不会改位置；页边空白也不是句子
      if (link || event.target === doc.body || event.target === doc.documentElement) {
        hoverPoint = null
        clearHover()
        return
      }
      hoverPoint = { x: event.clientX, y: event.clientY }
      if (hoverFrame === 0) hoverFrame = win.requestAnimationFrame(paintHover)
    }

    const onMouseLeave = (): void => {
      hoverPoint = null
      if (hoverFrame !== 0) {
        win.cancelAnimationFrame(hoverFrame)
        hoverFrame = 0
      }
      clearHover()
    }

    /** 指针离开 iframe 时 relatedTarget 为 null：两种离开路径都要收掉提示 */
    const onMouseOut = (event: MouseEvent): void => {
      if (event.relatedTarget === null) onMouseLeave()
    }

    doc.addEventListener('mousedown', onMouseDown)
    doc.addEventListener('click', onClick)
    doc.addEventListener('mousemove', onMouseMove)
    doc.addEventListener('mouseout', onMouseOut)
    iframe.addEventListener('mouseleave', onMouseLeave)
    return () => {
      doc.removeEventListener('mousedown', onMouseDown)
      doc.removeEventListener('click', onClick)
      doc.removeEventListener('mousemove', onMouseMove)
      doc.removeEventListener('mouseout', onMouseOut)
      iframe.removeEventListener('mouseleave', onMouseLeave)
      if (hoverFrame !== 0) win.cancelAnimationFrame(hoverFrame)
      clearHover()
      setPointer(false)
    }
  }, [docVersion, highlights, speechStatus, setPositionAt])

  /** 待落库的偏好改动：拖滑块期间累积，防抖 300ms 后一次写回，不每动一下就发一次 IPC */
  const pendingPrefsRef = useRef<Partial<ReadingPrefs>>({})
  const prefsTimerRef = useRef<number | null>(null)

  const flushPrefs = useCallback((): void => {
    if (prefsTimerRef.current !== null) {
      window.clearTimeout(prefsTimerRef.current)
      prefsTimerRef.current = null
    }
    const patch = pendingPrefsRef.current
    pendingPrefsRef.current = {}
    if (Object.keys(patch).length === 0) return
    // 主进程会夹取区间，它回传的才是权威值（滑块的 min/max 只是 UI 约束，不是保证）
    void window.api.settings.setPrefs(patch).then((saved) => {
      // 落库期间用户又动了滑块：以他的新值为准，别把滑块拽回去
      if (Object.keys(pendingPrefsRef.current).length === 0) setPrefs(saved)
    })
  }, [])

  const applyPrefs = useCallback(
    (patch: Partial<ReadingPrefs>): void => {
      // 乐观更新：拖滑块必须跟手，等 IPC 回来再改会顿
      setPrefs((current) => (current ? { ...current, ...patch } : current))
      pendingPrefsRef.current = { ...pendingPrefsRef.current, ...patch }
      if (prefsTimerRef.current !== null) window.clearTimeout(prefsTimerRef.current)
      prefsTimerRef.current = window.setTimeout(flushPrefs, 300)
    },
    [flushPrefs]
  )

  const markSelection = useCallback(
    async (color: HighlightColor, withNote: boolean) => {
      if (!book || !chapter || !selection || selection.tooLong) return
      const anchor = { x: selection.x, y: selection.y }
      try {
        const created = await window.api.notes.create({
          bookId: book.id,
          chapterId: chapter.id,
          startCfi: selection.startCfi,
          endCfi: selection.endCfi,
          text: selection.text,
          note: null,
          color
        })
        setHighlights((list) => [...list, created])
        setAnnotError(null)
        setSelection(null)
        // 选区不清掉，下一次 selectionchange 会把浮条又唤醒
        iframeRef.current?.contentWindow?.getSelection()?.removeAllRanges()
        if (withNote) {
          setActive({
            highlight: created,
            x: Math.min(Math.max(8, anchor.x), 400),
            y: Math.min(Math.max(8, anchor.y + 8), Math.max(8, 400))
          })
        }
      } catch (e) {
        setAnnotError(e instanceof Error ? e.message : '标注没有保存成功')
      }
    },
    [book, chapter, selection]
  )

  const copySelection = useCallback(() => {
    if (!selection) return
    void navigator.clipboard.writeText(selection.text)
    setSelection(null)
    iframeRef.current?.contentWindow?.getSelection()?.removeAllRanges()
  }, [selection])

  /**
   * 浮条上的三个 AI 动作。
   *
   * 「问 AI」只把原文放进引用槽、把焦点给输入框，**不发请求**——点击它的时候
   * 用户还没说想问什么，替他猜一个问题就是在花他的钱（硬规则 1）。
   * 「解释」「翻译」按一下就发：那一下本身就是完整的显式指令。
   */
  const askFromSelection = useCallback(
    (task: 'ask' | 'explain' | 'translate') => {
      if (!selection) return
      setAiSeed(
        task === 'ask'
          ? {
              kind: 'prefill',
              task: 'ask',
              text: selection.text,
              startCfi: selection.startCfi,
              endCfi: selection.endCfi
            }
          : {
              kind: 'send',
              task,
              text: selection.text,
              startCfi: selection.startCfi,
              endCfi: selection.endCfi
            }
      )
      setAiOpen(true)
      setSelection(null)
      // 选区不清掉，下一次 selectionchange 会把浮条又唤醒
      iframeRef.current?.contentWindow?.getSelection()?.removeAllRanges()
    },
    [selection]
  )

  const onPinned = useCallback((highlight: Highlight) => {
    setHighlights((list) =>
      list.some((item) => item.id === highlight.id)
        ? list.map((item) => (item.id === highlight.id ? highlight : item))
        : [...list, highlight]
    )
  }, [])

  const changeActiveColor = useCallback(
    async (color: HighlightColor) => {
      if (!active) return
      const updated = await window.api.notes.update(active.highlight.id, { color })
      if (!updated) return
      setHighlights((list) => list.map((item) => (item.id === updated.id ? updated : item)))
      setActive({ ...active, highlight: updated })
    },
    [active]
  )

  const saveActiveNote = useCallback(
    async (note: string | null) => {
      if (!active) return
      try {
        const updated = await window.api.notes.update(active.highlight.id, { note })
        if (!updated) return
        setHighlights((list) => list.map((item) => (item.id === updated.id ? updated : item)))
        setActive({ ...active, highlight: updated })
        setAnnotError(null)
      } catch (e) {
        setAnnotError(e instanceof Error ? e.message : '批注没有保存成功')
      }
    },
    [active]
  )

  const removeActive = useCallback(async () => {
    if (!active) return
    const id = active.highlight.id
    await window.api.notes.remove(id)
    setHighlights((list) => list.filter((item) => item.id !== id))
    setActive(null)
  }, [active])

  const removeAiNote = useCallback(async (aiNoteId: number) => {
    await window.api.notes.removeAiNote(aiNoteId)
    const strip = (h: Highlight): Highlight => ({
      ...h,
      aiNotes: h.aiNotes.filter((n) => n.id !== aiNoteId)
    })
    setHighlights((list) => list.map(strip))
    setActive((current) =>
      current ? { ...current, highlight: strip(current.highlight) } : current
    )
  }, [])

  /**
   * 离开前把偏好与阅读位置都补一次。
   *
   * 两者都是防抖写库，用户改完字号立刻离开（或直接关窗）会落在防抖窗口里，
   * 不补这一次就白改了。确认对话框点「离开」时由壳层调用；卸载时再兜一次。
   */
  const flushExit = useCallback(() => {
    flushPrefs()
    saveNow()
    // 攒着的那一段时长也要结掉：退出后没有计时器再替它上报了
    void flushReadingRef.current()
  }, [flushPrefs, saveNow])

  useEffect(() => {
    registerFlushExit(flushExit)
    return () => registerFlushExit(null)
  }, [registerFlushExit, flushExit])

  // 卸载时补一次：防抖窗口内直接关窗，偏好改动与没上报的时长都不能丢
  useEffect(
    () => () => {
      flushPrefs()
      void flushReadingRef.current()
    },
    [flushPrefs]
  )

  // 把目录/书签交给壳层侧栏（兄弟节点，不能靠 React 树向上冒泡）
  useEffect(() => {
    if (missing || !book) {
      onChromeChange(null)
      return () => onChromeChange(null)
    }
    // 漫画没有目录：报 showToc: false 而不是 null，壳层才知道「书已打开、可以收回侧栏了」
    if (book.kind === 'comic') {
      onChromeChange({ showToc: false })
      return () => onChromeChange(null)
    }
    onChromeChange({
      chapters: book.chapters,
      currentChapterId: readable[chapterIndex]?.id ?? null,
      onSelectChapter: goToChapterById,
      marks: bookmarks,
      currentMark: currentBookmark,
      onAddMark: () => void addBookmark(),
      onRemoveMark: (id) => void removeBookmark(id),
      onSelectMark: goToBookmark,
      showToc: true
    })
    return () => onChromeChange(null)
  }, [
    missing,
    book,
    readable,
    chapterIndex,
    bookmarks,
    currentBookmark,
    goToChapterById,
    addBookmark,
    removeBookmark,
    goToBookmark,
    onChromeChange
  ])

  /**
   * 拦下正文里的每一次链接点击。
   *
   * 放行就等于让 iframe 自己导航走 —— 正文当场丢失，而且会把远程页面装进我们的窗口。
   * 注意这里不能用 `instanceof Element`：事件对象来自 iframe 的 realm，
   * 跨 realm 的 instanceof 恒为 false，只能按方法是否存在来判。
   */
  useEffect(() => {
    const doc = iframeRef.current?.contentDocument
    const currentEntry = readable[chapterIndex]?.href
    if (!doc || !currentEntry) return

    const handler = (event: Event): void => {
      const node = event.target as { closest?: (selector: string) => Element | null } | null
      const href = node?.closest?.('a[href]')?.getAttribute('href')
      if (!href) return
      event.preventDefault()
      openLink(href, currentEntry)
    }

    doc.addEventListener('click', handler)
    return () => doc.removeEventListener('click', handler)
  }, [docVersion, readable, chapterIndex, openLink])

  /** 键盘要在两个文档上都听：焦点在 iframe 里时父文档收不到 keydown */
  const onKeyRef = useRef<(event: KeyboardEvent) => void>(() => {})
  useEffect(() => {
    onKeyRef.current = (event) => {
      // 漫画阅读器有自己的键盘处理（翻页、Esc 退出），这里整条让开，避免双重响应
      if (comicModeRef.current) return
      // 专注时长弹窗开着时，Esc 只关弹窗，不触发「离开阅读」的确认
      if (event.key === 'Escape' && focusSetOpen) {
        event.preventDefault()
        setFocusSetOpen(false)
        return
      }
      // 专注模式：Esc 只退出专注；查找 / 加书签这类入口在专注里不打开
      if (focusRef.current) {
        if (event.key === 'Escape') {
          event.preventDefault()
          exitFocus()
          return
        }
        if ((event.metaKey || event.ctrlKey) && ['f', 'd'].includes(event.key.toLowerCase())) {
          event.preventDefault()
          return
        }
      }
      // ⌘F / Ctrl+F 打开查找。必须排在修饰键总闸之前，否则会被下一句直接吞掉
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        openFind()
        return
      }
      // ⌘D / Ctrl+D 加书签。同样排在总闸之前；查找优先于它（⌘F 在前）
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'd') {
        event.preventDefault()
        void addBookmark()
        return
      }
      if (event.metaKey || event.ctrlKey || event.altKey) return
      // 查找开着时 Esc 先收面板，再按一次才退出阅读
      if (event.key === 'Escape' && findOpen) {
        event.preventDefault()
        closeFind()
        return
      }
      // 焦点在表单控件上时，方向键是控件自己的操作（Aa 面板的滑块就靠它改字号），
      // 不能被翻页抢走；这里不用 instanceof，跨 realm 的事件对象 instanceof 恒为 false
      const target = event.target as { closest?: (selector: string) => Element | null } | null
      if (target?.closest?.('input, textarea, select')) return
      // Shift+B 回到上次朗读停下的那一句；专注模式下顶栏收起了，这是唯一的回位入口
      if (event.key === 'B' && event.shiftKey) {
        event.preventDefault()
        returnToLastRead()
        return
      }
      if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault()
        turn(1)
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault()
        turn(-1)
      } else if (event.key === 'Escape') {
        if (exitConfirmOpen) return
        event.preventDefault()
        onRequestExit()
      }
    }
  })

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => onKeyRef.current(event)
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [])

  useEffect(() => {
    const doc = iframeRef.current?.contentDocument
    if (!doc) return
    const handler = (event: KeyboardEvent): void => onKeyRef.current(event)
    doc.addEventListener('keydown', handler)
    return () => doc.removeEventListener('keydown', handler)
  }, [docVersion])

  const barPad = readerBarPadLeft(shellSidebarWidth)

  /** 当前是否正停在「上次读到」那一页：在那一页时，纸上的痕迹本身就够用了 */
  const atLastRead =
    lastRead !== null &&
    chapter !== null &&
    lastRead.chapterId === chapter.id &&
    lastRead.page === page

  /** 顶栏上的位置说明；跨章时带章号，免得把「第 3 页」读成当前章的第 3 页 */
  const lastReadWhere =
    lastRead === null
      ? ''
      : chapter !== null && lastRead.chapterId === chapter.id
        ? `第 ${lastRead.page} 页`
        : `第 ${lastRead.chapterIndex + 1} 章 · 第 ${lastRead.page} 页`

  // ── 专注模式 ─────────────────────────────────────────────────────────

  /** 专注中标记。键盘与全屏事件都从 ref 读，避免闭包拿到上一轮的 state */
  const focusRef = useRef(false)
  const hudTimerRef = useRef<number | null>(null)

  /** 倒计时与 Esc 提示不是常驻：露 3 秒后自己收掉，正文区始终干净 */
  const revealFocusHud = useCallback(() => {
    setFocusHudOn(true)
    if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current)
    hudTimerRef.current = window.setTimeout(() => {
      hudTimerRef.current = null
      setFocusHudOn(false)
    }, 3200)
  }, [])

  const exitFocus = useCallback(
    (note: string | null = null) => {
      focusRef.current = false
      setFocus(null)
      setFocusHudOn(false)
      if (hudTimerRef.current !== null) {
        window.clearTimeout(hudTimerRef.current)
        hudTimerRef.current = null
      }
      onFocusModeChange(false)
      // 按 Esc 退出全屏时浏览器已经自己退了，这里只在还全屏时补一次
      if (document.fullscreenElement) {
        void document.exitFullscreen().catch(() => {
          // 退全屏失败不拦着界面恢复：专注已经结束，正文随时可以继续读
        })
      }
      if (note) setFocusNote(note)
    },
    [onFocusModeChange]
  )

  const startFocus = useCallback(
    (minutes: number) => {
      setFocusSetOpen(false)
      // 专注里没有入口能再打开这些浮层，进入时统一收掉
      setPanelOpen(false)
      setSpeechOpen(false)
      setAiOpen(false)
      closeFind()
      setActive(null)
      setSelection(null)
      setFocusNote(null)
      focusRef.current = true
      const totalMs = minutes * 60_000
      setFocus({ endsAt: Date.now() + totalMs })
      setFocusRemaining(totalMs)
      onFocusModeChange(true)
      revealFocusHud()
      // 必须留在按钮点击的同一个调用栈里：全屏请求要被认作一次用户操作
      if (typeof document.documentElement.requestFullscreen === 'function') {
        void document.documentElement.requestFullscreen().catch(() => {
          setFocusNote('当前环境不允许自动全屏，已隐藏界面进入专注；按 Esc 退出。')
        })
      } else {
        setFocusNote('当前环境不支持全屏，已隐藏界面进入专注；按 Esc 退出。')
      }
    },
    [closeFind, onFocusModeChange, revealFocusHud]
  )

  // 倒计时：按结束时刻算剩余，不累加，休眠回来也不会漂
  useEffect(() => {
    if (!focus) return
    const tick = (): void => {
      const left = Math.max(0, focus.endsAt - Date.now())
      setFocusRemaining(left)
      if (left <= 0) exitFocus('专注时间到了。')
    }
    tick()
    const timer = window.setInterval(tick, 1000)
    return () => window.clearInterval(timer)
  }, [focus, exitFocus])

  // 浏览器（含 Electron）按 Esc 会自己退出全屏，且不一定把按键送到页面：
  // 以「已经不在全屏」为准同步退出专注，界面不会卡在只剩正文的状态
  useEffect(() => {
    const onChange = (): void => {
      if (!document.fullscreenElement && focusRef.current) exitFocus()
    }
    document.addEventListener('fullscreenchange', onChange)
    return () => document.removeEventListener('fullscreenchange', onChange)
  }, [exitFocus])

  // 卸载（离开阅读器）时千万不能把窗口留在全屏
  useEffect(
    () => () => {
      if (hudTimerRef.current !== null) window.clearTimeout(hudTimerRef.current)
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {})
      onFocusModeChange(false)
    },
    [onFocusModeChange]
  )

  // 专注里碰一下鼠标 / 敲一下键就把倒计时露出来，随后自己淡出
  useEffect(() => {
    if (!focus) return
    const docs = [document, iframeRef.current?.contentDocument].filter(
      (doc): doc is Document => Boolean(doc)
    )
    const show = (): void => revealFocusHud()
    for (const doc of docs) {
      doc.addEventListener('mousemove', show, { passive: true })
      doc.addEventListener('keydown', show)
    }
    return () => {
      for (const doc of docs) {
        doc.removeEventListener('mousemove', show)
        doc.removeEventListener('keydown', show)
      }
    }
  }, [focus, docVersion, revealFocusHud])

  useEffect(() => {
    if (!focusNote) return
    const timer = window.setTimeout(() => setFocusNote(null), 6000)
    return () => window.clearTimeout(timer)
  }, [focusNote])

  if (missing) {
    return (
      <div className="reader">
        <div className="reader__bar" style={{ paddingLeft: barPad }}>
          <span className="reader__spacer" />
        </div>
        <p className="reader__status">这本书不在书库里，可能已经被删除了。</p>
      </div>
    )
  }

  // 漫画走整页图片阅读。进度、主题、时长已经由上面这套开书流程准备好，
  // 差别只在于“正文”从分栏变成了一张一张的图片
  if (book?.kind === 'comic') {
    return (
      <ComicReader
        book={book}
        startChapterId={readable[chapterIndex]?.id ?? null}
        shellSidebarWidth={shellSidebarWidth}
        exitConfirmOpen={exitConfirmOpen}
        onRequestExit={onRequestExit}
        onPositionChange={comicPositionChange}
      />
    )
  }

  return (
    <div className={`reader${focus ? ' reader--focus' : ''}`}>
      {/* 专注时整条顶栏由 .reader--focus 隐去：屏幕上只留正文 */}
      <div className="reader__bar" style={{ paddingLeft: barPad }}>
        {/* 章名仅供读屏与 e2e；顶栏左/中故意留空，避免与侧栏/红绿灯抢位 */}
        <span className="reader__chapter reader__chapter--sr">
          {readable[chapterIndex]?.title ?? ''}
        </span>
        {lastRead && speechStatus === 'idle' && !atLastRead && (
          <button
            type="button"
            className="btn reader__last"
            title={`上次读到 · ${lastReadWhere}「${lastRead.excerpt}」（Shift+B 可随时回来）`}
            onClick={returnToLastRead}
          >
            上次读到 · {lastReadWhere}
          </button>
        )}
        <span className="reader__spacer" />
        {wander && (
          <button
            type="button"
            className="btn btn--on"
            title={anchor === null ? undefined : `上次读到${anchorText()}`}
            onClick={returnToAnchor}
          >
            回到阅读位置
          </button>
        )}
        <button type="button" className="btn" onClick={() => turn(-1)}>
          上一页
        </button>
        <span className="reader__page">
          {page} / {pageCount}
        </span>
        <button type="button" className="btn" onClick={() => turn(1)}>
          下一页
        </button>
        {readAloud.supported && (
          <>
            <button
              type="button"
              className={`btn${speechStatus !== 'idle' ? ' btn--on' : ''}`}
              aria-pressed={speechStatus !== 'idle'}
              onClick={() => {
                setSpeechNote(null)
                toggleSpeech()
              }}
            >
              {speechStatus === 'speaking'
                ? '暂停'
                : speechStatus === 'paused'
                  ? '继续'
                  : '朗读'}
            </button>
            {speechStatus !== 'idle' && (
              <button type="button" className="btn" onClick={stopSpeech}>
                停止
              </button>
            )}
            <button
              type="button"
              className={`btn${speechOpen ? ' btn--on' : ''}`}
              aria-pressed={speechOpen}
              onClick={() => {
                const next = !speechOpen
                setSpeechOpen(next)
                // 两个设置面板同宽，同时打开会把正文挤得太窄
                if (next) setPanelOpen(false)
              }}
            >
              声音
            </button>
          </>
        )}
        <button
          type="button"
          className={`btn${findOpen ? ' btn--on' : ''}`}
          aria-pressed={findOpen}
          onClick={() => (findOpen ? closeFind() : openFind())}
        >
          查找
        </button>
        <button
          type="button"
          className={`btn${aiOpen ? ' btn--on' : ''}`}
          aria-pressed={aiOpen}
          onClick={() => setAiOpen((open) => !open)}
        >
          AI
        </button>
        <button
          type="button"
          className="btn"
          onClick={() => {
            const next = !panelOpen
            setPanelOpen(next)
            // 与「声音」面板互斥，避免正文被两个 248px 的设置栏夹住
            if (next) setSpeechOpen(false)
          }}
        >
          排版
        </button>
        <button type="button" className="btn" onClick={() => setFocusSetOpen(true)}>
          专注
        </button>
      </div>
      {!focus && book && (
        <PlanStrip
          bookId={book.id}
          title={book.title}
          percent={percentNow}
          chapterCount={Math.max(1, readable.length)}
          chapterPages={Math.max(1, pageCount)}
        />
      )}
      {settlePrompt && (
        <Modal title="把阅读进度更新到这里？" onClose={closeSettlePrompt}>
          <p className="jump-modal__text">
            你已经在这一章读了 30 秒。上次读到{settlePrompt.anchorLabel}
            ，要把阅读进度更新到当前位置吗？
          </p>
          <p className="jump-modal__hint">
            「当天忽略」会保持原进度、今天不再提示，也能接着往下看；之后可以随时点顶栏的「回到阅读位置」回去。
          </p>
          <div className="jump-modal__acts">
            <button type="button" className="btn" onClick={ignoreSettle}>
              当天忽略
            </button>
            <button type="button" className="btn" onClick={returnFromPrompt}>
              回到阅读位置
            </button>
            <span className="jump-modal__spacer" />
            <button type="button" className="btn btn--primary" onClick={confirmSettle}>
              更新进度
            </button>
          </div>
        </Modal>
      )}
      {findOpen && (
        <FindBar
          query={findQuery}
          onQuery={setFindQuery}
          hits={findHits}
          busy={findBusy}
          error={findError}
          note={findNote}
          activeIndex={findIndex}
          focusToken={findFocus}
          chapterTitleOf={chapterTitleOf}
          onPick={pickHit}
          onStep={stepHit}
          onClose={closeFind}
        />
      )}
      {layout?.fontSizeClamped && (
        <p className="reader__degrade" role="status">
          字号已从 {prefs?.fontSize} 降到 {layout.fontSize} 显示
        </p>
      )}
      {citationNote && (
        <p className="reader__degrade" role="status">
          {citationNote}
        </p>
      )}
      {bookmarkNote && (
        <p className="reader__degrade" role="status">
          {bookmarkNote}
        </p>
      )}
      {speechNote && (
        <p className="reader__degrade" role="status">
          {speechNote}
        </p>
      )}
      {readAloud.error && (
        <p className="reader__degrade reader__degrade--error" role="status">
          {readAloud.error}
        </p>
      )}
      {!canHighlight && docVersion > 0 && (
        <p className="reader__degrade" role="status">
          当前环境不支持无侵入高亮，书内标注只保存不显示；笔记页仍能看到全部内容。
        </p>
      )}
      {annotError && (
        <p className="reader__degrade reader__degrade--error" role="status">
          {annotError}
        </p>
      )}
      {focusNote && (
        <p className="reader__degrade" role="status">
          {focusNote}
        </p>
      )}
      <div className="reader__body">
        {/* 阅读区整块是纸，上留白由舞台给，正文块在纸面上上下居中 */}
        <div className="reader__stage" ref={stageRef} style={{ paddingTop: PAGE_PAD_Y }}>
          {error && <p className="reader__status">{error}</p>}
          <div className="reader__frame">
            <iframe
              ref={iframeRef}
              className="reader__view"
              title={book?.title ?? '正文'}
              // 第四道锁：即便 CSP 与摘脚本都失效，沙箱也不给脚本执行的机会。
              // allow-same-origin 是功能前提（父文档要读它的 DOM），且不再放开其他任何一项
              sandbox="allow-same-origin"
            />
          </div>
          {selection && (
            <SelectionToolbar
              selection={selection}
              onMark={(color) => void markSelection(color, false)}
              onNote={() => void markSelection(DEFAULT_HIGHLIGHT_COLOR, true)}
              onCopy={copySelection}
              onExplain={() => askFromSelection('explain')}
              onTranslate={() => askFromSelection('translate')}
              onAsk={() => askFromSelection('ask')}
            />
          )}
          {active && (
            <HighlightPopover
              highlight={active.highlight}
              x={active.x}
              y={active.y}
              onColor={(color) => void changeActiveColor(color)}
              onSaveNote={(note) => void saveActiveNote(note)}
              onRemoveAiNote={(id) => void removeAiNote(id)}
              onRemove={() => void removeActive()}
              onClose={() => setActive(null)}
            />
          )}
        </div>
        {aiOpen && (
          <AiPanel
            bookId={bookId}
            chapterId={chapter?.id ?? null}
            seed={aiSeed}
            panelWidth={aiWidth}
            minWidth={aiRange.min}
            maxWidth={aiRange.max}
            onPanelWidth={(width) => applyPrefs({ aiPanelWidth: width })}
            onSeedConsumed={() => setAiSeed(null)}
            onCitation={goToCitation}
            onPinned={onPinned}
            onClose={() => setAiOpen(false)}
          />
        )}
        {panelOpen && prefs && layout && (
          <TypographyPanel
            prefs={prefs}
            layout={layout}
            onChange={applyPrefs}
            onClose={() => setPanelOpen(false)}
          />
        )}
        {speechOpen && prefs && readAloud.supported && (
          <SpeechPanel
            engine={prefs.ttsEngine}
            endpoint={prefs.ttsEndpoint}
            api={prefs.ttsApi}
            sampleRate={prefs.ttsSampleRate}
            systemVoice={prefs.ttsVoice}
            serverVoice={prefs.ttsServerVoice}
            voices={readAloud.voices}
            rate={prefs.ttsRate}
            onEngine={(ttsEngine) => applyPrefs({ ttsEngine })}
            onEndpoint={(ttsEndpoint) => applyPrefs({ ttsEndpoint })}
            onApi={(ttsApi) => applyPrefs({ ttsApi })}
            onSampleRate={(ttsSampleRate) => applyPrefs({ ttsSampleRate })}
            onSystemVoice={(ttsVoice) => applyPrefs({ ttsVoice })}
            onServerVoice={(ttsServerVoice) => applyPrefs({ ttsServerVoice })}
            onRate={(ttsRate) => applyPrefs({ ttsRate })}
            onCheck={readAloud.check}
            onClose={() => setSpeechOpen(false)}
          />
        )}
      </div>
      {focus !== null && (
        <div className={`focus-hud${focusHudOn ? ' is-on' : ''}`}>
          <span className="focus-hud__time">{formatFocusRemaining(focusRemaining)}</span>
          <span className="focus-hud__hint">按 Esc 退出 · ← → 翻页</span>
        </div>
      )}
      {focusSetOpen && (
        <FocusSetup onStart={startFocus} onClose={() => setFocusSetOpen(false)} />
      )}
    </div>
  )
}

/** 专注倒计时：向上取整，免得刚进入就显示少一秒 */
function formatFocusRemaining(ms: number): string {
  const total = Math.max(0, Math.ceil(ms / 1000))
  const minutes = Math.floor(total / 60)
  const seconds = total % 60
  return `${minutes}:${String(seconds).padStart(2, '0')}`
}

/** 窗口宽度：`computeLayout` 的断点看的是窗口，不是正文区 */
function useWindowWidth(): number {
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    const onResize = (): void => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])
  return width
}
