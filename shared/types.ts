import type { AiCaps, CapabilityKey } from './ai'
import type { AppError } from './errors'
import type { HighlightColor } from './highlights'

export type ProviderId = 'deepseek' | 'qwen' | 'zhipu' | 'kimi'

export const PROVIDERS: { id: ProviderId; name: string; baseURL: string }[] = [
  { id: 'deepseek', name: 'DeepSeek', baseURL: 'https://api.deepseek.com/v1' },
  {
    id: 'qwen',
    name: '通义千问',
    baseURL: 'https://dashscope.aliyuncs.com/compatible-mode/v1'
  },
  { id: 'zhipu', name: '智谱 GLM', baseURL: 'https://open.bigmodel.cn/api/paas/v4' },
  { id: 'kimi', name: 'Kimi', baseURL: 'https://api.moonshot.cn/v1' }
]

/** 可导入的书籍格式。导入对话框、文件夹扫描与拖放筛选都按这一份判断。 */
export const BOOK_EXTENSIONS = [
  'epub',
  'pdf',
  'txt',
  'mobi',
  'azw',
  'azw3',
  'fb2',
  'htmlz',
  'cbz',
  'cbr'
] as const

/**
 * 解析后走哪条导入管线。
 * mobi / azw 是 PalmDOC 容器，azw3 是 KF8 容器，二者解析器不同；
 * cbz / cbr 是漫画压缩包，走图片阅读模式，其余按扩展名一一对应。
 */
export type BookFormat = 'epub' | 'pdf' | 'txt' | 'mobi' | 'kf8' | 'fb2' | 'htmlz' | 'cbz' | 'cbr'

const FORMAT_BY_EXTENSION: Record<string, BookFormat> = {
  epub: 'epub',
  pdf: 'pdf',
  txt: 'txt',
  mobi: 'mobi',
  azw: 'mobi',
  azw3: 'kf8',
  fb2: 'fb2',
  htmlz: 'htmlz',
  cbz: 'cbz',
  cbr: 'cbr'
}

/** 不是可导入的格式时返回 null；扩展名大小写不敏感。 */
export function bookFormatOf(filePath: string): BookFormat | null {
  const dot = filePath.lastIndexOf('.')
  if (dot < 0) return null
  return FORMAT_BY_EXTENSION[filePath.slice(dot + 1).toLowerCase()] ?? null
}

export function isBookFile(filePath: string): boolean {
  return bookFormatOf(filePath) !== null
}

/** 阅读偏好。版心吃满纸面可用宽，字号只改字体大小。 */
export type ReadingPrefs = {
  font: 'serif' | 'sans'
  fontSize: number
  lineHeight: number
  theme: 'light' | 'dark'
  /**
   * AI 面板宽度（px），即用户拖左边缘拖出来的宽度。默认给到上限：窗口够宽时面板就吃满
   * 这个宽度，窗口不够宽时由 `computeAiPanelWidth` 收窄，先保证正文列有最小宽度。
   */
  aiPanelWidth: number
  /** 系统朗读音色。存 voiceURI；空串表示自动（中文优先）。换电脑后找不到会自动回落 */
  ttsVoice: string
  /** 朗读语速，1 为正常速度 */
  ttsRate: number
  /**
   * 朗读引擎。system 走 Web Speech，http 走用户自建的 CosyVoice 服务。
   * 默认系统语音：不依赖网络，也不需要用户先跑一个服务。
   */
  ttsEngine: TtsEngineId
  /** 自建服务根地址，例如 http://127.0.0.1:8000。协议见 README */
  ttsEndpoint: string
  /** 自建服务的音色 id；空串表示交给服务端默认音色 */
  ttsServerVoice: string
  /** 自建服务的接口形态：通用 /tts，或 CosyVoice 官方 FastAPI */
  ttsApi: TtsApi
  /**
   * 官方 FastAPI 返回的是裸 PCM，没有采样率信息，必须由客户端告诉它。
   * CosyVoice2/3 是 24000，CosyVoice1 是 22050。
   */
  ttsSampleRate: number
}

export const DEFAULT_PREFS: ReadingPrefs = {
  font: 'serif',
  fontSize: 19,
  lineHeight: 1.85,
  theme: 'light',
  aiPanelWidth: 720,
  ttsVoice: '',
  ttsRate: 1,
  ttsEngine: 'system',
  ttsEndpoint: 'http://127.0.0.1:8000',
  ttsServerVoice: '',
  ttsApi: 'simple',
  ttsSampleRate: 24000
}

/** 自建服务的接口形态 */
export type TtsApi = 'simple' | 'cosyvoice'

/** 朗读引擎。system = Web Speech；http = 自建 CosyVoice 服务 */
export type TtsEngineId = 'system' | 'http'

/** 统一后的音色视图。系统语音的 id 是 voiceURI，自建服务的是服务端音色 id */
export type TtsVoice = {
  id: string
  name: string
  lang: string
}

/** 自建服务 /health 的归一化结果。失败也走这个结构，界面不需要分辨异常类型 */
export type TtsHealth = {
  ok: boolean
  voices: TtsVoice[]
  error: string | null
}

export type TtsSynthesizeRequest = {
  endpoint: string
  /** simple = 约定的 /tts；cosyvoice = 官方 /inference_sft */
  api: TtsApi
  /** 官方 FastAPI 返回裸 PCM，用它来补 WAV 头；simple 模式忽略 */
  sampleRate: number
  text: string
  voice: string
  rate: number
}

/**
 * 主进程合成一句的结果。音频以 WAV 字节回传，缓存命中时 cached 为 true。
 * 失败用 error 而不是抛异常：IPC 抛出的错误会被包成 "Error invoking remote method"，
 * 用户看到的应该是「连不上朗读服务」这种话。
 */
export type TtsSynthesizeResult =
  | { ok: true; audio: Uint8Array; cached: boolean }
  | { ok: false; error: string }

export type BookStatus = 'unread' | 'reading' | 'finished'

/**
 * 阅读模式。text 走分栏排版，comic 走图片翻页。
 * 导入时按格式写死，阅读端据此选整条链路，不在运行时猜。
 */
export type BookKind = 'text' | 'comic'

export type BookSummary = {
  id: string
  title: string
  author: string | null
  coverPath: string | null
  status: BookStatus
  chapterCount: number
  totalChars: number
  /** 阅读进度，0–1；没有进度时为 0 */
  percent: number
  /** 原始书籍文件字节数 */
  fileSize: number
  addedAt: number
  lastOpenedAt: number | null
  /** 置顶时刻；null 表示未置顶。书架按它排在前面，最多允许 LIBRARY_PIN_LIMIT 本 */
  pinnedAt: number | null
  /** 按标签名排序；没打标签就是空数组，不是 undefined */
  tags: BookTag[]
}

/** 书架最多能置顶几本。渲染层提示与主进程落库校验共用这一份。 */
export const LIBRARY_PIN_LIMIT = 2

/** 书架的排序口径。recent 用「上次阅读，没有就加入时间」 */
export type LibrarySort = 'recent' | 'title' | 'added' | 'progress'

/** 侧栏「本地书库」的汇总。bytes 是全部原文件大小之和 */
export type LibraryStats = {
  total: number
  unread: number
  reading: number
  finished: number
  bytes: number
}

export type ChapterRowView = {
  id: number
  parentId: number | null
  orderIndex: number | null
  title: string
  href: string
  depth: number
  charStart: number | null
  charEnd: number | null
}

export type ImportOutcome =
  | { status: 'imported'; bookId: string; title: string }
  | { status: 'duplicate'; bookId: string; title: string }

export type ImportProgress = {
  phase: 'hash' | 'extract' | 'store'
  done: number
  total: number
}

export type SearchHit = {
  chunkId: number
  chapterId: number | null
  headingPath: string
  text: string
  score: number
}

/**
 * 跨书搜索的命中：在单书命中上加书名与书籍 id。
 * 主进程回的是扁平数组，数组顺序就是 bm25 名次，渲染层分组时不能重排。
 */
export type SearchHitWithBook = SearchHit & {
  bookId: string
  bookTitle: string
}

/**
 * IPC 结果信封。用于需要展示可读中文错误的调用：主进程直接 throw 会被 Electron
 * 套上 "Error invoking remote method '...'" 英文前缀，这里改成回传结果，由 preload
 * 还原成干净的 Error 再抛给渲染进程。
 */
export type IpcResult<T> = { ok: true; value: T } | { ok: false; error: AppError }

/**
 * 用户可调项的边界。UI 的滑块范围与主进程的落库校验共用这一份，
 * 避免出现「界面能拖到 60、存进去被截成上限」这种两边不一致。
 */
export const PREFS_LIMITS = {
  fontSize: [15, 32],
  lineHeight: [1.5, 2.2],
  aiPanelWidth: [320, 720],
  ttsRate: [0.5, 2],
  ttsSampleRate: [16000, 48000]
} as const

/** 把任意输入夹进合法范围；类型不对或不是有限数就回落默认值。渲染进程与主进程都调它。 */
export function clampPrefs(input: Partial<ReadingPrefs>): ReadingPrefs {
  return {
    font: input.font === 'sans' ? 'sans' : DEFAULT_PREFS.font,
    fontSize: clampNumber(input.fontSize, PREFS_LIMITS.fontSize, DEFAULT_PREFS.fontSize),
    lineHeight: clampNumber(input.lineHeight, PREFS_LIMITS.lineHeight, DEFAULT_PREFS.lineHeight),
    theme: input.theme === 'dark' ? 'dark' : DEFAULT_PREFS.theme,
    aiPanelWidth: clampNumber(
      input.aiPanelWidth,
      PREFS_LIMITS.aiPanelWidth,
      DEFAULT_PREFS.aiPanelWidth
    ),
    ttsVoice: clampVoice(input.ttsVoice),
    ttsRate: clampNumber(input.ttsRate, PREFS_LIMITS.ttsRate, DEFAULT_PREFS.ttsRate),
    ttsEngine: input.ttsEngine === 'http' ? 'http' : 'system',
    ttsEndpoint: clampEndpoint(input.ttsEndpoint),
    ttsServerVoice: clampVoice(input.ttsServerVoice),
    ttsApi: input.ttsApi === 'cosyvoice' ? 'cosyvoice' : 'simple',
    ttsSampleRate: clampNumber(
      input.ttsSampleRate,
      PREFS_LIMITS.ttsSampleRate,
      DEFAULT_PREFS.ttsSampleRate
    )
  }
}

/** 音色标识只用于和系统语音列表比对，限一下长度避免脏数据无限长 */
function clampVoice(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_PREFS.ttsVoice
  return value.trim().slice(0, 200)
}

/** 服务地址只接受 http(s)，去掉尾部斜杠，免得拼出 //tts */
function clampEndpoint(value: unknown): string {
  if (typeof value !== 'string') return DEFAULT_PREFS.ttsEndpoint
  const trimmed = value.trim().slice(0, 300)
  if (trimmed === '') return DEFAULT_PREFS.ttsEndpoint
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return DEFAULT_PREFS.ttsEndpoint
    return trimmed.replace(/\/+$/, '')
  } catch {
    return DEFAULT_PREFS.ttsEndpoint
  }
}

/**
 * 把增量补丁叠到现有偏好上再夹取。
 * Aa 面板每次只传改动的字段；若直接 clampPrefs(patch)，缺字段会回落默认，其它滑块被拽回去。
 */
export function applyPrefsPatch(
  current: ReadingPrefs,
  patch: Partial<ReadingPrefs>
): ReadingPrefs {
  return clampPrefs({ ...current, ...patch })
}

function clampNumber(value: unknown, [min, max]: readonly [number, number], fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

/** 阅读器需要的一章。只带渲染与定位要用的字段，正文不在这里 —— 正文按需从 epub:// 取。 */
export type ReaderChapter = {
  id: number
  parentId: number | null
  title: string
  /** 章节入口：epub 的 zip entry 名，或导入时生成的 `chapters/NNNNN.html`；只有分组没有正文时为空串 */
  href: string
  depth: number
  /** 在 spine 中的下标，用来拼 CFI 的第一段；没有正文时为 null */
  spineIndex: number | null
}

export type ReaderProgress = {
  cfi: string
  chapterId: number | null
  percent: number
  updatedAt: number
}

export type ReaderBook = {
  id: string
  title: string
  author: string | null
  /** text：文字分栏阅读；comic：整页图片翻页 */
  kind: BookKind
  chapters: ReaderChapter[]
  progress: ReaderProgress | null
}

export type ProgressInput = {
  bookId: string
  cfi: string
  /** 定位失败时允许为 null —— 进度仍要存，下次至少能跳回这一章开头 */
  chapterId: number | null
  percent: number
}

export type HighlightAiNoteSource = 'explain' | 'translate' | 'ask'

export type HighlightAiNote = {
  id: number
  highlightId: number
  content: string
  source: HighlightAiNoteSource
  createdAt: number
}

export type PinAiToHighlightInput = {
  bookId: string
  chapterId: number
  text: string
  content: string
  source: HighlightAiNoteSource
  /** 本章无同文划线时必填；缺则主进程拒建 */
  startCfi?: string
  endCfi?: string
  color?: HighlightColor
}

export type Highlight = {
  id: number
  bookId: string
  chapterId: number | null
  startCfi: string
  endCfi: string
  /** 标注时的选中原文 */
  text: string
  /** 批注；null 表示只划了线没写批注 */
  note: string | null
  color: HighlightColor
  createdAt: number
  updatedAt: number
  /** 挂在这条划线上的 AI 笔记；无则为 [] */
  aiNotes: HighlightAiNote[]
}

export type PinAiToHighlightResult = {
  highlight: Highlight
  aiNote: HighlightAiNote
  reusedEarliestDuplicate: boolean
}

export type HighlightInput = {
  bookId: string
  chapterId: number | null
  startCfi: string
  endCfi: string
  text: string
  note?: string | null
  color?: HighlightColor
}

/** 只允许改这两项。位置与原文是既成事实，改位置等于重新标注 */
export type HighlightPatch = {
  note?: string | null
  color?: HighlightColor
}

/** 跨书汇总用：多带书名、章节名与在全书的相对位置 */
export type HighlightWithBook = Highlight & {
  bookTitle: string
  chapterTitle: string | null
  /** 0–1，按「本章是可读章节里的第几章」折算，与阅读器的进度同一口径 */
  percent: number
}

/** 右栏的原文上下文 */
export type HighlightContext = {
  /** 是否在章节正文里重新定位到了这段文字 */
  located: boolean
  chapterTitle: string | null
  before: string
  /** 命中处的原文；located 为 false 时是库里存的那一份 */
  matched: string
  after: string
}

/** 阅读落点：从书架进来只有 bookId，从笔记「回到原文」回来带章节与位置 */
export type ReadingTarget = {
  bookId: string
  /** 指定时优先于上次进度 */
  chapterId: number | null
  /** 仅当 chapterId 不为 null 时有意义 */
  cfi: string | null
  /** 跨书搜索的命中只有摘录、没有 CFI：靠摘录在章节正文里匹配落点 */
  excerpt?: string
}

/**
 * 书签：一个「位置标记」，与高亮（标注）是两件事。
 * cfi 是文本路径，改字号后不变，所以同一页不会因为排版变化而重排。
 */
export type Bookmark = {
  id: number
  bookId: string
  chapterId: number | null
  cfi: string
  /** 加书签那一刻页首的一小段原文：列表辨识文字，也是回跳兜底 */
  excerpt: string
  label: string | null
  /** 0–1，与阅读进度同一口径，供列表显示「全书 37%」 */
  percent: number
  createdAt: number
}

export type BookmarkInput = {
  bookId: string
  chapterId: number | null
  cfi: string
  excerpt: string
  label?: string | null
  percent: number
}

export type NotesExportOptions = {
  includeNotes: boolean
  includeLocation: boolean
  includeContext: boolean
  includeAiNotes: boolean
}

export type NotesExportPreview = {
  markdown: string
  total: number
  /** 附上下文时，没能在章节正文里重新定位到的条数 —— 界面要明说 */
  unlocated: number
}

/** 导出格式。markdown 走既有通道，anki / html 走新通道 —— 但预览与落盘始终是同一份内容 */
export type NotesExportFormat = 'markdown' | 'anki' | 'html'

/**
 * 新导出通道的预览。
 *
 * `content` 与落盘的那一份完全一致（同一个 buildExport 产出），
 * 「预览即所得」这条性质在两个实现里各自演化的话，迟早会对不上。
 */
export type NotesFilePreview = {
  content: string
  fileName: string
  total: number
  unlocated: number
}

/** 导出落盘的结果。用户点了「取消」也是正常路径，所以用 saved 而不是抛错 */
export type NotesExportResult = {
  saved: boolean
  path: string | null
}

/** 某一天的阅读秒数。day 是本地日期串（YYYY-MM-DD） */
export type ReadingDay = { day: string; seconds: number }

/**
 * 按书汇总的阅读时长。
 *
 * `key` 为 'legacy'（升级前未分书）或 'removed'（书已删除）时 `bookId` 为 null，
 * 界面不可点击；其余情况 `key` 就是 bookId，可直接打开阅读器。
 */
export type ReadingBookTime = {
  key: string
  bookId: string | null
  title: string
  seconds: number
}

/**
 * 阅读统计。`days` 与 `books` 只含所选年份，年历与按书分布按它们渲染；
 * 其余指标是全时间口径，切年份不跳变。
 */
export type ReadingStats = {
  year: number
  years: number[]
  days: ReadingDay[]
  today: number
  last7: number
  /** 今天往前 7–13 天，用于周对比 */
  prev7: number
  total: number
  /** 全时间有记录（秒数 > 0）的天数 */
  activeDays: number
  /** 全时间单日最大值；并列取较近的一天 */
  bestDay: ReadingDay | null
  streak: { current: number; longest: number }
  books: ReadingBookTime[]
}

export type ReadingPlanStatus =
  | 'on-track'
  | 'ahead'
  | 'behind'
  | 'overdue'
  | 'done'
  | 'unknown'

/** 今日目标落点：文本书给章节与章内进度，漫画 / PDF 给页码 */
export type ReadingTargetPosition =
  | { kind: 'chapter'; chapterIndex: number; chapterFraction: number }
  | { kind: 'page'; page: number; total: number }

/**
 * 一本书的计划视图。所有派生指标都由当前进度、目标日期与最近快照现算，
 * 不落库，避免存下一堆会过期的数字。
 */
export type ReadingPlanView = {
  bookId: string
  title: string
  kind: BookKind
  percent: number
  targetDate: string
  /** 今天开始前的计划进度，今日目标以它为基准，读一页目标不会跟着往前跑 */
  todayStartPercent: number
  todayTargetPercent: number
  todayRemainingPercent: number
  /** 今日还需读的页数；文字书按上次排版的每章页数折算，排过版之前为 null */
  todayRemainingPages: number | null
  /** 无时长数据时为 null；按当前速度外推的整本时长 */
  secondsPerFullBook: number | null
  todayRemainingSeconds: number | null
  remainingSeconds: number | null
  /** 最近 30 天日均进度；无法估算为 null */
  pacePerDay: number | null
  /** 近 7 天进度百分比，0–1；无更早快照为 null */
  weekPercent: number | null
  /** 预计完成日；无法估算为 null */
  predictedDate: string | null
  status: ReadingPlanStatus
  /** 落后 / 超前 / 超期天数；其余状态为 0 */
  dayDelta: number
  position: ReadingTargetPosition
}

export type ReadingPlanCandidate = {
  bookId: string
  title: string
  kind: BookKind
  percent: number
}

export type ReadingPlanList = {
  plans: ReadingPlanView[]
  candidates: ReadingPlanCandidate[]
}

/** 上次真正阅读的位置。「回到阅读位置」与远端跳转提示都以它为准。 */
export type ReadingAnchor = {
  chapterId: number | null
  cfi: string
  percent: number
}

export type ReadingAnchorState = {
  anchor: ReadingAnchor | null
  /** 今天是否已选择「当天忽略」远端跳转提示 */
  ignoredToday: boolean
}

export type AiSettings = { providerId: ProviderId; model: string }

export type AiMessageRole = 'user' | 'assistant'

export type AiMessage = {
  id: number
  bookId: string
  chapterId: number | null
  scopeKey: string
  role: AiMessageRole
  content: string
  tokens: number
  /** 回答里 [n] 的落库映射。用户消息为空；旧数据显示为空数组，上标退化为普通文字 */
  citations: Citation[]
  createdAt: number
}

/** 回答里 [n] 上标指向的那一段原文 */
export type Citation = {
  index: number
  chunkId: number
  chapterId: number | null
  chapterTitle: string | null
  headingPath: string
  /** 前 30 字，用于回跳时在章节正文里匹配 */
  excerpt: string
}

/**
 * 本次回答的降级说明。
 *
 * 存在的理由就是硬规则 2：能力不足必须在 UI 上明说，不能静默降级。
 * 文案在主进程生成，界面只负责渲染成提示条——避免同一句降级说明散落在多个组件里。
 *
 * 只有划词问答这条路会用到它，三条都对应 `runChat` 里的一次真实判断。
 * 结构化任务的降级走 `AiResultView.note`：那边一次返回一份结果，
 * 再配一个 `degraded` 数组就得让界面同时读两个地方，反而容易漏。
 */
export type AiDegrade = {
  kind: 'noEmbed' | 'contextTruncated' | 'blindIndex'
  message: string
}

export type AiUsage = { inputTokens: number; outputTokens: number }

export type AiChatResult = {
  requestId: string
  content: string
  /** 服务商没返回用量时为 null，界面显示「用量未返回」，不编数字 */
  usage: AiUsage | null
  citations: Citation[]
  degraded: AiDegrade[]
}

/**
 * 花钱之前的 token 预估。
 *
 * 它是**估算不是计费值**：界面上一律写成「约」，绝不能当成真实用量。
 * `inputTokens` 只统计这次要送进模型的内容；`calls` 为 0 表示不调模型、不产生费用。
 * `note` 如实说明估不到的部分（不含向量召回、按假设估、缺前置等）——
 * 估不准就要说原因，不能编一个数字（硬规则 2）。
 */
export type AiEstimate = {
  inputTokens: number
  /** 单次请求的输出上限（max_tokens）。多步任务取单次的值，总量要乘 calls */
  maxOutputTokens: number
  /** 真实会发起的调用次数 */
  calls: number
  note: string | null
}

export type AiEstimateRequest =
  | {
      kind: 'chat'
      bookId: string
      chapterId: number | null
      task: 'ask' | 'explain' | 'translate'
      excerpt?: string
      question?: string
    }
  | {
      kind: 'task'
      bookId: string
      chapterId: number | null
      task: 'chapterSummary' | 'bookDigest' | 'terms' | 'mindmap'
    }

export type IndexState = { total: number; done: number; running: boolean }

export type AiStatus = {
  providerId: ProviderId
  model: string
  /** 是否已填 key */
  configured: boolean
  caps: AiCaps
  /** 运行中被真实调用标成不可用的能力 */
  unavailable: CapabilityKey[]
  index: IndexState
}

export type AiDegradeEvent = { requestId: string; delta: string }

export type AiProgressEvent = {
  /** 'index' 是建索引，'digest' 是全书要点逐章 map */
  kind: 'index' | 'digest'
  bookId: string
  done: number
  total: number
  label: string
  running: boolean
}

export type ChapterSummaryPayload = {
  overview: string
  keyPoints: string[]
  terms: { term: string; gloss: string }[]
}

export type BookDigestPayload = {
  threads: string[]
  arguments: string[]
  conclusion: string
}

export type TermsPayload = { terms: { term: string; gloss: string; where: string }[] }

export type MindmapNode = { label: string; children: MindmapNode[] }

/**
 * 结构化任务的结果视图。
 *
 * `payload` 为 null 表示模型没给出可用的 JSON——那时 `text` 放它的原文、`note` 说明原因，
 * 界面按纯文本展示。**不出现「什么都没有」的空结果**是硬规则 2 的底线。
 * `usage` 为 null 表示服务商没返回用量（或这次根本没调模型），界面显示「未返回」。
 * `cached` 为 true 表示命中 ai_results 唯一键，这一次没有花钱。
 */
export type AiResultView<T> = {
  payload: T | null
  text: string | null
  cached: boolean
  usage: AiUsage | null
  createdAt: number
  note: string | null
}

/**
 * 打开面板时从 ai_results 读回来的已有结果。
 *
 * 只读缓存、**不发起任何模型调用**（硬规则 1）：没有的键就是 undefined，界面据此显示「生成」。
 */
export type CachedTaskResults = {
  summary?: AiResultView<ChapterSummaryPayload>
  digest?: AiResultView<BookDigestPayload>
  terms?: AiResultView<TermsPayload>
  mindmap?: AiResultView<MindmapNode>
}

/** 书上的标签，够渲染一行 chip 用 */
export type BookTag = {
  id: number
  name: string
  color: HighlightColor
}

/** 侧栏用的标签：比 BookTag 多一个计数 */
export type Tag = BookTag & { bookCount: number }

/** 主进程推给渲染进程的导入进度：多本一起导入时要能说出「第几本」 */
export type ImportProgressEvent = ImportProgress & {
  fileIndex: number
  fileCount: number
  fileName: string
}

/** 设置页「数据」组的占用统计。字节数，界面自己格式化 */
export type DataStats = {
  userDataDir: string
  dbBytes: number
  libraryBytes: number
  backupBytes: number
  logBytes: number
  bookCount: number
}

export type BackupInfo = {
  name: string
  bytes: number
  createdAt: number
}

export type ExportResult = {
  canceled: boolean
  filePath: string | null
  entries: number
  bytes: number
}

export type ImportAllResult = {
  canceled: boolean
  bookCount: number
  entries: number
  bytes: number
}

export type CleanupResult = {
  freedBytes: number
  removedLogs: number
}
