/**
 * 远端跳转判定。
 *
 * 口径是「离当前位置超过 2 页」：跨章一定算远（一章通常远不止两页），
 * 同章则比较目标页与当前页。目标页算不出来时按「不远」处理 ——
 * 拿不准就少打扰，不能因为定位失败把每次搜索都变成确认框。
 */
export const JUMP_PAGE_THRESHOLD = 2

export type JumpDistanceInput = {
  fromChapterIndex: number
  toChapterIndex: number
  /** 目标页（0 起）；跨章或算不出来时为 null */
  fromPage: number | null
  toPage: number | null
}

export function isFarJump(input: JumpDistanceInput): boolean {
  if (input.fromChapterIndex !== input.toChapterIndex) return true
  if (input.fromPage === null || input.toPage === null) return false
  return Math.abs(input.toPage - input.fromPage) > JUMP_PAGE_THRESHOLD
}
