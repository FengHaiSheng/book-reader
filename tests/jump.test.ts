import { describe, expect, it } from 'vitest'
import { JUMP_PAGE_THRESHOLD, isFarJump } from '../src/features/reader/jump'

describe('isFarJump', () => {
  it('跨章一定算远，哪怕页码算不出来', () => {
    expect(
      isFarJump({
        fromChapterIndex: 2,
        toChapterIndex: 3,
        fromPage: null,
        toPage: null
      })
    ).toBe(true)
  })

  it('同章超过两页才算远', () => {
    expect(
      isFarJump({
        fromChapterIndex: 4,
        toChapterIndex: 4,
        fromPage: 10,
        toPage: 12
      })
    ).toBe(false)
    expect(
      isFarJump({
        fromChapterIndex: 4,
        toChapterIndex: 4,
        fromPage: 10,
        toPage: 13
      })
    ).toBe(true)
  })

  it('往前跳同样按距离判断', () => {
    expect(
      isFarJump({
        fromChapterIndex: 4,
        toChapterIndex: 4,
        fromPage: 10,
        toPage: 7
      })
    ).toBe(true)
  })

  it('页码算不出来时不打扰', () => {
    expect(
      isFarJump({
        fromChapterIndex: 4,
        toChapterIndex: 4,
        fromPage: 10,
        toPage: null
      })
    ).toBe(false)
  })

  it('阈值是 2 页', () => {
    expect(JUMP_PAGE_THRESHOLD).toBe(2)
  })
})
