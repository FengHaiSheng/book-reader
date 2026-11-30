import { describe, expect, it } from 'vitest'
import {
  bestReadingDay,
  dailyAverageSeconds,
  readingStreak,
  weekDelta
} from '../shared/reading'
import {
  formatDuration,
  heatmapCells,
  monthMarkers,
  percentText,
  planStatusText,
  positionText,
  topBooks,
  warmLevel
} from '../src/features/reading/stats'

describe('formatDuration', () => {
  it('不到一分钟写秒', () => {
    expect(formatDuration(0)).toBe('0 秒')
    expect(formatDuration(59)).toBe('59 秒')
  })

  it('不到一小时写分钟', () => {
    expect(formatDuration(60)).toBe('1 分钟')
    expect(formatDuration(59 * 60 + 59)).toBe('59 分钟')
  })

  it('整小时不拖一个 0 分', () => {
    expect(formatDuration(3600)).toBe('1 小时')
    expect(formatDuration(3600 + 23 * 60)).toBe('1 小时 23 分')
  })

  it('负数当作 0', () => {
    expect(formatDuration(-5)).toBe('0 秒')
  })
})

describe('warmLevel', () => {
  it('五档的边界', () => {
    expect(warmLevel(0)).toBe(0)
    expect(warmLevel(-1)).toBe(0)
    expect(warmLevel(1)).toBe(1)
    expect(warmLevel(600 - 1)).toBe(1)
    expect(warmLevel(600)).toBe(2)
    expect(warmLevel(1800)).toBe(3)
    expect(warmLevel(3600)).toBe(4)
    expect(warmLevel(3600 * 9)).toBe(4)
  })
})

describe('heatmapCells', () => {
  it('平年 365 个实格，补白后是整周', () => {
    const cells = heatmapCells(2026, [], '2026-03-15')
    expect(cells.length % 7).toBe(0)
    expect(cells.filter((cell) => cell.day !== null)).toHaveLength(365)
  })

  it('闰年 366 天', () => {
    const cells = heatmapCells(2024, [], '2024-02-29')
    expect(cells.filter((cell) => cell.day !== null)).toHaveLength(366)
    expect(cells.some((cell) => cell.day === '2024-02-29')).toBe(true)
  })

  it('1 月 1 日落在「周一起头」的正确行上', () => {
    // 2026-01-01 是周四，前面要补 3 个空位（周一 / 周二 / 周三）
    const cells = heatmapCells(2026, [], '2026-01-01')
    expect(cells.slice(0, 3).every((cell) => cell.day === null)).toBe(true)
    expect(cells[3]?.day).toBe('2026-01-01')
  })

  it('只有今天那格带 today 标记', () => {
    const cells = heatmapCells(2026, [], '2026-03-15')
    const flagged = cells.filter((cell) => cell.isToday)
    expect(flagged).toHaveLength(1)
    expect(flagged[0]?.day).toBe('2026-03-15')
  })

  it('按天数上色，没记录的日子是 0 档', () => {
    const cells = heatmapCells(
      2026,
      [
        { day: '2026-01-02', seconds: 120 },
        { day: '2026-01-03', seconds: 3600 }
      ],
      '2026-01-02'
    )
    const byDay = new Map(cells.map((cell) => [cell.day, cell.level]))
    expect(byDay.get('2026-01-01')).toBe(0)
    expect(byDay.get('2026-01-02')).toBe(1)
    expect(byDay.get('2026-01-03')).toBe(4)
  })
})

describe('monthMarkers', () => {
  it('每个月的 1 日落在正确的列上，并一直跨到下个月', () => {
    const markers = monthMarkers(2026)
    expect(markers).toHaveLength(12)
    // 2026-01-01 是周四，前面补 3 格，所以 1 月从第 0 列开始
    expect(markers[0]).toMatchObject({ month: 1, column: 0 })
    // 12 月 1 日是当年第 335 天，(3 + 334) / 7 = 48 列
    expect(markers[11]).toMatchObject({ month: 12, column: 48, span: 5 })
    for (const marker of markers) expect(marker.span).toBeGreaterThan(0)
  })
})

describe('readingStreak', () => {
  const days = (...values: string[]) => values.map((day) => ({ day, seconds: 60 }))

  it('今天读了就从今天往回数', () => {
    expect(readingStreak(days('2026-11-28', '2026-11-29', '2026-11-30'), '2026-11-30')).toEqual({
      current: 3,
      longest: 3
    })
  })

  it('今天没读时从昨天起算，不算断签', () => {
    expect(readingStreak(days('2026-11-28', '2026-11-29'), '2026-11-30').current).toBe(2)
  })

  it('今天与昨天都没读才是 0', () => {
    expect(readingStreak(days('2026-11-27'), '2026-11-30').current).toBe(0)
  })

  it('跨月与跨年都能连上，最长段单独统计', () => {
    const result = readingStreak(
      days('2025-12-30', '2025-12-31', '2026-01-01', '2026-01-05', '2026-01-06'),
      '2026-01-06'
    )
    expect(result.current).toBe(2)
    expect(result.longest).toBe(3)
  })

  it('零秒的行不算有记录', () => {
    expect(
      readingStreak(
        [
          { day: '2026-11-29', seconds: 0 },
          { day: '2026-11-30', seconds: 60 }
        ],
        '2026-11-30'
      ).current
    ).toBe(1)
  })
})

describe('dailyAverageSeconds', () => {
  it('按有记录的天数平均', () => {
    expect(dailyAverageSeconds(600, 2)).toBe(300)
  })

  it('没有有记录的日子时不除零', () => {
    expect(dailyAverageSeconds(600, 0)).toBe(0)
  })
})

describe('weekDelta', () => {
  it('上周为 0 时返回 null，不显示百分比', () => {
    expect(weekDelta(0, 120)).toBeNull()
  })

  it('正常增长与下降', () => {
    expect(weekDelta(100, 150)).toBe(0.5)
    expect(weekDelta(200, 100)).toBe(-0.5)
  })
})

describe('bestReadingDay', () => {
  it('取单日最大值，并列时取较近的一天', () => {
    expect(
      bestReadingDay([
        { day: '2026-11-01', seconds: 600 },
        { day: '2026-11-10', seconds: 600 },
        { day: '2026-11-05', seconds: 60 }
      ])
    ).toEqual({ day: '2026-11-10', seconds: 600 })
  })

  it('没有记录时为 null', () => {
    expect(bestReadingDay([])).toBeNull()
  })
})

describe('topBooks', () => {
  it('前 10 项之外合并成「其他」，占比分母含全部', () => {
    const books = Array.from({ length: 12 }, (_, index) => ({
      key: `b${index}`,
      bookId: `b${index}`,
      title: `书 ${index}`,
      seconds: 12 - index
    }))
    const result = topBooks(books)
    expect(result.rows).toHaveLength(10)
    expect(result.rest).toEqual({ count: 2, seconds: 3 })
    expect(result.totalSeconds).toBe(78)
  })

  it('不超过 10 项时没有「其他」', () => {
    expect(topBooks([{ key: 'a', bookId: 'a', title: 'A', seconds: 10 }]).rest).toBeNull()
  })
})

describe('位置与状态文案', () => {
  it('章节与页码两种口径', () => {
    expect(positionText({ kind: 'chapter', chapterIndex: 2, chapterFraction: 0.5 })).toBe(
      '第 3 章 · 章内 50%'
    )
    expect(positionText({ kind: 'page', page: 12, total: 100 })).toBe('第 12 页 / 共 100 页')
  })

  it('状态标签带天数', () => {
    expect(planStatusText('on-track', 0)).toBe('按计划')
    expect(planStatusText('behind', 2)).toBe('落后 2 天')
    expect(planStatusText('ahead', 1)).toBe('超前 1 天')
    expect(planStatusText('overdue', 3)).toBe('已超期 3 天')
    expect(planStatusText('unknown', 0)).toBe('再读几天可估算')
    expect(planStatusText('done', 0)).toBe('已完成')
  })

  it('百分比夹在 0–100 之间', () => {
    expect(percentText(0.084)).toBe('8%')
    expect(percentText(2)).toBe('100%')
  })
})
