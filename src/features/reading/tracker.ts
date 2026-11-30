/**
 * 阅读时长采集的核心计算（纯函数，可直接单测）。
 *
 * 口径（已在设置页用一句话写明，避免被当成 bug）：
 * **窗口可见 + 有焦点 + 连续 5 分钟内有操作**。人离开即停表。
 */

/** 五分钟没有任何操作就停表，之后的时间不再累加 */
export const IDLE_MS = 5 * 60 * 1000

/**
 * 在同一章 / 同一页连续读满这么久，才把当前位置记进阅读计划的每日快照。
 *
 * 目录里随便翻翻、跳到第 20 章看一眼就走，不该让计划以为已经读到 20 章；
 * 真正读上 30 秒才算是「读到了这里」。这个阈值只影响计划，不影响阅读时长统计。
 */
export const PLAN_TOUCH_MS = 30 * 1000

/** 攒够一个阈值就该上报一次计划快照。上报后清零，继续读会继续推进。 */
export function planTouchDue(accumulatedMs: number): boolean {
  return accumulatedMs >= PLAN_TOUCH_MS
}

export type TrackerCreditInput = {
  /** 现在 */
  now: number
  /** 上一次结算的时刻（上一次 tick，或最后一次 flush） */
  lastTickAt: number
  /** 最后一次用户操作的时刻（按键 / 滚轮 / 点击 / 翻页） */
  lastActivityAt: number
  /** 此刻是否「可计时」：窗口可见 + 有焦点 + 文档就位 */
  active: boolean
  /** 空闲阈值 */
  idleMs: number
}

/**
 * 算这一段该记多少毫秒。
 *
 * - 一直有操作 → 整段都算
 * - 中途超时 → 只算到「最后一次操作 + 阈值」为止，之后的时间不算
 * - 不可见 / 失焦 → 0（这一段本来就不该记）
 * - 零间隔 / 时钟回拨 → 0（绝不让负数把累计吃掉）
 */
export function creditMs({
  now,
  lastTickAt,
  lastActivityAt,
  active,
  idleMs
}: TrackerCreditInput): number {
  if (!active) return 0
  const span = now - lastTickAt
  if (span <= 0) return 0
  const idleSince = lastActivityAt + idleMs
  if (now <= idleSince) return span
  return Math.max(0, idleSince - lastTickAt)
}
