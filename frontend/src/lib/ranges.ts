/**
 * 窗口选择器统一「自然日」语义（UI优化方案 §3.1，单一事实来源）。
 *
 * 窗口定义 = 自然天数 N；截取规则 = `trade_date >= 最后一个交易日 - N 个自然日`。
 * 这样「1 个月」对用户就是日历月，而不是 20/22 个交易日。
 * 指标内部（MA20、rank20、30 个交易日轨迹等）仍按交易日定义，只在文案上写明。
 *
 * 所有日期运算都走 Date.UTC 的整数天算术，避免本地时区 / DST 把边界差一天；
 * trade_date 兼容两种格式：ISO `2026-11-27` 与紧凑 `20261127`。
 */

export interface WindowOption {
  value: string;
  zh: string;
  en: string;
  days: number;
}

/** 图2（行业排名迁移）窗口：后端 sector_ranks 只给最近 1 年，选项最多到「半年」最安全。 */
export const RANK_WINDOWS: WindowOption[] = [
  { value: "1W", zh: "1周", en: "1W", days: 7 },
  { value: "2W", zh: "2周", en: "2W", days: 14 },
  { value: "3W", zh: "3周", en: "3W", days: 21 },
  { value: "1M", zh: "1个月", en: "1M", days: 30 },
  { value: "2M", zh: "2个月", en: "2M", days: 60 },
  { value: "3M", zh: "3个月", en: "3M", days: 90 },
  { value: "6M", zh: "半年", en: "6M", days: 180 },
];

/** 图1（市场状态）窗口：market 全历史 2,426 个交易日，2 年窗口足够。 */
export const REGIME_WINDOWS: WindowOption[] = [
  { value: "1M", zh: "1个月", en: "1M", days: 30 },
  { value: "3M", zh: "3个月", en: "3M", days: 90 },
  { value: "6M", zh: "6个月", en: "6M", days: 180 },
  { value: "1Y", zh: "1年", en: "1Y", days: 365 },
  { value: "2Y", zh: "2年", en: "2Y", days: 730 },
];

const DAY_MS = 86_400_000;

/** 窗口标签：英文用 en，其余语言回退中文。 */
export function windowLabel(opt: WindowOption, lang: string): string {
  return lang === "en" ? opt.en : opt.zh;
}

/**
 * 归一化 trade_date 为 ISO `yyyy-mm-dd`；非法 / 不可解析返回 ""（不抛异常）。
 * 兼容 `2026-11-27` 与 `20261127`；同时校验是真实存在的日历日（20261301、2026-02-30 视为非法）。
 */
function normalizeTradeDate(raw: string): string {
  if (typeof raw !== "string") return "";
  const trimmed = raw.trim();
  const compact = /^(\d{4})(\d{2})(\d{2})$/.exec(trimmed);
  const iso = compact ? `${compact[1]}-${compact[2]}-${compact[3]}` : trimmed;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return "";
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    return "";
  }
  return `${m[1]}-${m[2]}-${m[3]}`;
}

/**
 * 自然日窗口的起点：最后交易日往前推 `days` 个自然日（含当天）。
 * 返回 ISO `yyyy-mm-dd`；lastTradeDate 非法或 days 非有限数时返回 ""。
 */
export function naturalCutoff(lastTradeDate: string, days: number): string {
  const last = normalizeTradeDate(lastTradeDate);
  if (!last || !Number.isFinite(days)) return "";
  const [year, month, day] = last.split("-").map(Number);
  const ms = Date.UTC(year, month - 1, day) - Math.trunc(days) * DAY_MS;
  // ECMAScript 可表示日期范围检查，极端输入也不抛 RangeError。
  if (!Number.isFinite(ms) || Math.abs(ms) > 8.64e15) return "";
  return new Date(ms).toISOString().slice(0, 10);
}

/**
 * 保留「归一化后的 trade_date >= 自然日 cutoff」的行（原顺序、不 mutate 输入）。
 *
 * - cutoff 非法（lastTradeDate 不可解析）时走回退；
 * - 窗口内行数不足 `minPoints`（春节等长假 1 周窗口可能只有 1-2 个交易日）时回退为
 *   最后 `minPoints` 行：rows 为空返回 []，rows 不足 minPoints 时返回全部。
 */
export function filterNaturalDays<T extends { trade_date: string }>(
  rows: T[],
  lastTradeDate: string,
  days: number,
  minPoints = 2,
): T[] {
  const min = Number.isFinite(minPoints) ? Math.max(0, Math.floor(minPoints)) : 0;
  const fallback = (): T[] => (min > 0 ? rows.slice(-min) : []);
  const cutoff = naturalCutoff(lastTradeDate, days);
  if (!cutoff) return fallback();
  const kept = rows.filter((row) => {
    const iso = normalizeTradeDate(row.trade_date);
    return iso !== "" && iso >= cutoff;
  });
  return kept.length >= min ? kept : fallback();
}
