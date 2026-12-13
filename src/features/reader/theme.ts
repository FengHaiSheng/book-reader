import type { ReadingPrefs } from '@shared/types'
import {
  CITATION_FLASH_NAME,
  HIGHLIGHT_COLORS,
  HOVER_SENTENCE_NAME,
  LAST_READ_NAME,
  READ_ALOUD_NAME,
  highlightRegistryName
} from '@shared/highlights'
import { COLUMN_GAP, type ReaderLayout } from './layout'

/** 与 tokens.css 保持一致的两套字体栈。iframe 里拿不到父文档的 CSS 变量，所以这里写死字面量 */
const SERIF = "'Source Han Serif SC', 'Noto Serif SC', 'Songti SC', SimSun, serif"
const SANS = "'PingFang SC', 'Microsoft YaHei', system-ui, -apple-system, 'Segoe UI', sans-serif"

/** 明暗两套纸面配色，与 tokens.css 的 --paper / --ink 对应 */
const PAPER = {
  light: { bg: '#fcfaf6', ink: '#2b2723' },
  dark: { bg: '#211e1b', ink: '#e6e0d8' }
} as const

/**
 * 高亮底色。与 .uicraft.md 的 `--hl-*` 取同一组值，但必须是字面量：
 * 这段 CSS 注入的是章节文档，那里的 `:root` 上没有我们的 Design Tokens。
 */
const HIGHLIGHT_BG: Record<ReadingPrefs['theme'], Record<string, string>> = {
  light: { yellow: '#f2e3a8', green: '#c9dfc4', blue: '#c6d6e8', pink: '#edcfd4' },
  dark: { yellow: '#4a4023', green: '#2f3e2c', blue: '#2a3644', pink: '#452f33' }
}

/** `::highlight()` 是按注册名上色的，所以四种颜色必须是四条规则 */
function highlightRules(theme: ReadingPrefs['theme']): string {
  const palette = HIGHLIGHT_BG[theme]
  return HIGHLIGHT_COLORS.map(
    (color) => `::highlight(${highlightRegistryName(color)}) {
  background-color: ${palette[color]};
  color: inherit;
}`
  ).join('\n')
}

/**
 * 引用回跳的闪烁底色。与 `--accent` 同色系，但注入的章节文档里没有 Design Tokens，
 * 只能写字面量。
 */
const CITATION_FLASH_BG: Record<ReadingPrefs['theme'], string> = {
  light: '#e8c979',
  dark: '#6a5527'
}

/** 闪烁只有一种底色，与四色标注分开写，免得有人以为它也在 `HIGHLIGHT_COLORS` 里 */
function citationFlashRule(theme: ReadingPrefs['theme']): string {
  return `::highlight(${CITATION_FLASH_NAME}) {
  background-color: ${CITATION_FLASH_BG[theme]};
  color: inherit;
}`
}

/**
 * 正在朗读的那一句。底色比四色标注更中性，再加下划线，
 * 一眼能看出「这里是语音读到的位置」，又不会和用户自己的高亮混淆。
 */
const READ_ALOUD_BG: Record<ReadingPrefs['theme'], string> = {
  light: '#e7dcc7',
  dark: '#3d372d'
}

function readAloudRule(theme: ReadingPrefs['theme']): string {
  return `::highlight(${READ_ALOUD_NAME}) {
  background-color: ${READ_ALOUD_BG[theme]};
  color: inherit;
  text-decoration: underline;
}`
}

/**
 * 朗读停下后留下的「上次读到」。
 *
 * 比正在读的句子再淡一档，用点线代替实线：它不是正在发生的事，
 * 只是一个可以回去的坐标，不该比正文更抢眼。
 */
const LAST_READ_BG: Record<ReadingPrefs['theme'], string> = {
  light: '#efe7d8',
  dark: '#34302a'
}

function lastReadRule(theme: ReadingPrefs['theme']): string {
  return `::highlight(${LAST_READ_NAME}) {
  background-color: ${LAST_READ_BG[theme]};
  color: inherit;
  text-decoration: underline dotted;
}`
}

/**
 * 悬停提示。用主题强调色的低透明度，既像纸张上的一层薄晕，又明显区别于四色标注；
 * 不下划线，避免与「上次读到」的点线混在一起。
 */
const HOVER_SENTENCE_TINT: Record<ReadingPrefs['theme'], string> = {
  light: 'color-mix(in srgb, #b4462f 10%, transparent)',
  dark: 'color-mix(in srgb, #d9836a 16%, transparent)'
}

function hoverSentenceRule(theme: ReadingPrefs['theme']): string {
  return `::highlight(${HOVER_SENTENCE_NAME}) {
  background-color: ${HOVER_SENTENCE_TINT[theme]};
  color: inherit;
}`
}

export function readerFontStack(font: ReadingPrefs['font']): string {
  return font === 'serif' ? SERIF : SANS
}

/**
 * 注入章节文档的样式。
 *
 * 覆盖「阅读相关」：字号、行距、颜色、字体、分栏。
 * 书的排版（段落缩进、居中、标题层级、图片尺寸）尽量不动。
 * 字号必须 !important：真实 epub 常在 body / p / .calibre 上写死 px/pt，
 * 不压住的话拖滑块只改得到我们的声明，肉眼字号不变。
 */
export function buildReaderCss(layout: ReaderLayout, prefs: ReadingPrefs): string {
  const { bg, ink } = PAPER[prefs.theme]
  return `html {
  /* 见 body 里的说明：书的样式表常给 html / body 垫外边距，必须压住 */
  margin: 0 !important;
  padding: 0 !important;
  height: ${layout.pageHeight}px;
  /* 翻页靠 body 的 translateX 驱动，滚动条本身不该出现 */
  overflow: hidden;
  background: ${bg};
  color: ${ink};
  /* rem 根：书里用 rem 的字号也会跟着用户设定走 */
  font-size: ${layout.fontSize}px !important;
}
body {
  /* 分栏容器的宽度必须正好是版心宽。书自带的样式（calibre 生成的 .calibreN 就是
     类选择器）会把 body 左右各垫 5pt，容器就被挤窄，浏览器按更小的栏距排列，
     而翻页步长仍按版心宽算 —— 每翻一页多走一个外边距，页码越大正文左边切得越多，
     到第 3 页就切掉整个字。这里必须用 !important 压过书里的样式。 */
  margin: 0 !important;
  padding: 0 !important;
  height: ${layout.pageHeight}px;
  box-sizing: border-box;
  column-width: ${layout.columnWidth}px;
  column-gap: ${COLUMN_GAP}px;
  /* auto 而不是默认的 balance：按页高往下排，排满自动开下一栏 */
  column-fill: auto;
  font-family: ${readerFontStack(prefs.font)} !important;
  font-size: ${layout.fontSize}px !important;
  line-height: ${prefs.lineHeight} !important;
  color: ${ink};
  background: ${bg};
  text-align: justify;
  overflow-wrap: break-word;
}
/* 正文节点继承 body 字号。不碰 h1–h6，保留书的标题层级比例 */
p, li, blockquote, dd, dt, td, th, pre, code, div, span, a, em, i, b, strong {
  font-size: inherit !important;
  line-height: inherit !important;
}
img, svg, video {
  max-width: 100%;
  height: auto;
}
a {
  color: inherit;
  text-decoration: underline;
}
::selection {
  background: color-mix(in srgb, ${ink} 18%, transparent);
}
${highlightRules(prefs.theme)}
${citationFlashRule(prefs.theme)}
${readAloudRule(prefs.theme)}
${lastReadRule(prefs.theme)}
${hoverSentenceRule(prefs.theme)}`
}
