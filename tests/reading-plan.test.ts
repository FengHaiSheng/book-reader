import { describe, expect, it } from 'vitest'
import {
  crossedTodayTarget,
  dailyTargetPercent,
  daysLeftOf,
  estimateFullBookSeconds,
  estimateSeconds,
  planPace,
  planStatusOf,
  predictFinishDate,
  remainingPages,
  targetPositionOf,
  todayRemainingPercent
} from '../shared/reading-plan'
import { addDays, daysBetween } from '../shared/reading'

const TODAY = '2026-11-30'

describe('日期运算', () => {
  it('按 UTC 零点加天，跨月跨年都稳定', () => {
    expect(addDays('2026-11-30', 1)).toBe('2026-12-01')
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01')
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28')
  })

  it('两个日期串相差的天数', () => {
    expect(daysBetween('2026-11-20', '2026-11-30')).toBe(10)
    expect(daysBetween('2026-11-30', '2026-11-20')).toBe(-10)
  })
})

describe('今日目标', () => {
  it('目标就是今天时，今日目标为 100%', () => {
    expect(daysLeftOf(TODAY, TODAY)).toBe(1)
    expect(dailyTargetPercent(0.3, TODAY, TODAY)).toBe(1)
  })

  it('按剩余天数均分未读部分', () => {
    expect(daysLeftOf('2026-12-03', TODAY)).toBe(4)
    expect(dailyTargetPercent(0.5, '2026-12-03', TODAY)).toBeCloseTo(0.625, 10)
    expect(todayRemainingPercent(0.5, '2026-12-03', TODAY)).toBeCloseTo(0.125, 10)
  })

  it('目标日期已过也按「今天读完剩余」算', () => {
    expect(daysLeftOf('2026-11-29', TODAY)).toBe(1)
    expect(dailyTargetPercent(0.5, '2026-11-29', TODAY)).toBe(1)
  })

  it('已完成的书今日目标固定为 1', () => {
    expect(dailyTargetPercent(0.995, '2026-12-30', TODAY)).toBe(1)
  })

  it('目标以今天开始前的进度为基准，读了一部分也不会把目标推远', () => {
    const start = 0.2
    const target = dailyTargetPercent(start, '2026-12-03', TODAY)
    expect(target).toBeCloseTo(0.4, 10)
    // 今天已经读到 0.4，还差 0：目标不会跟着往前跑
    expect(Math.max(0, target - 0.4)).toBeCloseTo(0, 10)
    // 拿此刻进度现算的话目标会跳到 0.55，这正是要避免的
    expect(dailyTargetPercent(0.4, '2026-12-03', TODAY)).toBeCloseTo(0.55, 10)
  })
})

describe('剩余页数', () => {
  it('按进度占比向上取整，读完就是 0 页', () => {
    expect(remainingPages(0.05, 100)).toBe(5)
    expect(remainingPages(0.051, 100)).toBe(6)
    expect(remainingPages(0, 100)).toBe(0)
    expect(remainingPages(1, 100)).toBe(100)
  })

  it('总页数为 0 时按一页算，不出现分母为零', () => {
    expect(remainingPages(0.5, 0)).toBe(1)
  })
})

describe('节奏', () => {
  it('用窗口内最早快照做锚点，并折算近 7 天进度', () => {
    const result = planPace(
      [
        { day: '2026-11-20', percent: 0.1 },
        { day: '2026-11-25', percent: 0.2 }
      ],
      0.5,
      TODAY
    )
    expect(result.pacePerDay).toBeCloseTo(0.04, 10)
    expect(result.weekPercent).toBeCloseTo(0.28, 10)
  })

  it('不足两个日期时不估算', () => {
    expect(planPace([], 0.3, TODAY)).toEqual({ pacePerDay: null, weekPercent: null })
  })

  it('进度没有增长时不拿 0 冒充节奏', () => {
    expect(planPace([{ day: '2026-11-20', percent: 0.5 }], 0.5, TODAY).pacePerDay).toBeNull()
  })

  it('没有一周以前的快照时，本周进度为 null', () => {
    expect(planPace([{ day: '2026-11-26', percent: 0.2 }], 0.3, TODAY).weekPercent).toBeNull()
  })
})

describe('预计完成日', () => {
  it('按当前节奏外推', () => {
    expect(predictFinishDate(TODAY, 0.5, 0.01)).toBe('2027-01-19')
  })

  it('没有节奏或节奏为零时为 null', () => {
    expect(predictFinishDate(TODAY, 0.5, null)).toBeNull()
    expect(predictFinishDate(TODAY, 0.5, 0)).toBeNull()
  })

  it('按当前速度超过五年也记为 null', () => {
    expect(predictFinishDate(TODAY, 0.5, 0.000001)).toBeNull()
  })
})

describe('planStatusOf', () => {
  it('优先级：已完成 > 已超期 > 无法估算 > 落后 / 超前 / 按计划', () => {
    expect(
      planStatusOf({ current: 0.995, targetDate: '2026-11-01', today: TODAY, predictedDate: null })
    ).toEqual({ status: 'done', dayDelta: 0 })
    expect(
      planStatusOf({
        current: 0.5,
        targetDate: '2026-11-29',
        today: TODAY,
        predictedDate: '2026-12-10'
      })
    ).toEqual({ status: 'overdue', dayDelta: 1 })
    expect(
      planStatusOf({ current: 0.5, targetDate: '2026-12-31', today: TODAY, predictedDate: null })
    ).toEqual({ status: 'unknown', dayDelta: 0 })
  })

  it('落后与超前按天数给出差值', () => {
    expect(
      planStatusOf({
        current: 0.5,
        targetDate: '2026-12-10',
        today: TODAY,
        predictedDate: '2026-12-12'
      })
    ).toEqual({ status: 'behind', dayDelta: 2 })
    expect(
      planStatusOf({
        current: 0.5,
        targetDate: '2026-12-10',
        today: TODAY,
        predictedDate: '2026-12-08'
      })
    ).toEqual({ status: 'ahead', dayDelta: 2 })
    expect(
      planStatusOf({
        current: 0.5,
        targetDate: '2026-12-10',
        today: TODAY,
        predictedDate: '2026-12-10'
      })
    ).toEqual({ status: 'on-track', dayDelta: 0 })
  })
})

describe('目标位置', () => {
  it('文本书按可读章节折算，完成时落在最后一章末', () => {
    expect(targetPositionOf(0.5, 'text', 10, 0)).toEqual({
      kind: 'chapter',
      chapterIndex: 5,
      chapterFraction: 0
    })
    expect(targetPositionOf(1, 'text', 10, 0)).toEqual({
      kind: 'chapter',
      chapterIndex: 9,
      chapterFraction: 1
    })
  })

  it('漫画 / PDF 按页换算，至少第 1 页', () => {
    expect(targetPositionOf(0.5, 'comic', 0, 100)).toEqual({
      kind: 'page',
      page: 50,
      total: 100
    })
    expect(targetPositionOf(0, 'comic', 0, 100)).toEqual({
      kind: 'page',
      page: 1,
      total: 100
    })
  })
})

describe('达成提示与时间估算', () => {
  it('只在第一次跨过目标时返回 true', () => {
    expect(crossedTodayTarget(0.4, 0.5, 0.5)).toBe(true)
    expect(crossedTodayTarget(0.5, 0.6, 0.5)).toBe(false)
    expect(crossedTodayTarget(0.4, 0.49, 0.5)).toBe(false)
  })

  it('进度太小或时长太少时不外推整本时长', () => {
    expect(estimateFullBookSeconds(600, 0.1)).toBe(6000)
    expect(estimateFullBookSeconds(600, 0.005)).toBeNull()
    expect(estimateFullBookSeconds(30, 0.5)).toBeNull()
  })

  it('没有整本速度时剩余时间也是 null', () => {
    expect(estimateSeconds(6000, 0.1)).toBe(600)
    expect(estimateSeconds(null, 0.1)).toBeNull()
  })
})
