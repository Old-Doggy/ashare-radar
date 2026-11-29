/**
 * `frontend/src/lib/ranges.ts` 自然日窗口的纯函数单测（UI优化方案 §3.1）。
 * 运行：cd frontend && node --experimental-strip-types --test tests/ranges.test.mjs
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  REGIME_WINDOWS,
  RANK_WINDOWS,
  windowLabel,
  naturalCutoff,
  filterNaturalDays,
} from '../src/lib/ranges.ts';

/* ---------------------------------------------------------------- 窗口常量 */

test('REGIME_WINDOWS：5 项自然日窗口 30/90/180/365/730', () => {
  assert.deepEqual(REGIME_WINDOWS.map((w) => w.value), ['1M', '3M', '6M', '1Y', '2Y']);
  assert.deepEqual(REGIME_WINDOWS.map((w) => w.days), [30, 90, 180, 365, 730]);
  assert.deepEqual(REGIME_WINDOWS.map((w) => w.zh), ['1个月', '3个月', '6个月', '1年', '2年']);
  assert.deepEqual(REGIME_WINDOWS.map((w) => w.en), ['1M', '3M', '6M', '1Y', '2Y']);
});

test('RANK_WINDOWS：7 项自然日窗口 7/14/21/30/60/90/180', () => {
  assert.deepEqual(RANK_WINDOWS.map((w) => w.value), ['1W', '2W', '3W', '1M', '2M', '3M', '6M']);
  assert.deepEqual(RANK_WINDOWS.map((w) => w.days), [7, 14, 21, 30, 60, 90, 180]);
  assert.deepEqual(RANK_WINDOWS.map((w) => w.zh), ['1周', '2周', '3周', '1个月', '2个月', '3个月', '半年']);
  assert.deepEqual(RANK_WINDOWS.map((w) => w.en), ['1W', '2W', '3W', '1M', '2M', '3M', '6M']);
});

/* ------------------------------------------------------------------ 标签 */

test('windowLabel：英文用 en，其余语言回退中文', () => {
  const y1 = REGIME_WINDOWS.find((w) => w.value === '1Y');
  assert.equal(windowLabel(y1, 'en'), '1Y');
  assert.equal(windowLabel(y1, 'zh'), '1年');
  assert.equal(windowLabel(y1, 'fr'), '1年');
  assert.equal(windowLabel(y1, ''), '1年');
  const m6 = RANK_WINDOWS.find((w) => w.value === '6M');
  assert.equal(windowLabel(m6, 'en'), '6M');
  assert.equal(windowLabel(m6, 'zh'), '半年');
});

/* ------------------------------------------------------------ 自然日 cutoff */

test('naturalCutoff：恰好 N 天、0 天、跨月', () => {
  assert.equal(naturalCutoff('2026-11-27', 0), '2026-11-27');
  assert.equal(naturalCutoff('2026-11-27', 7), '2026-11-20');
  assert.equal(naturalCutoff('2026-11-27', 30), '2026-10-28'); // 跨月
  assert.equal(naturalCutoff('2026-11-27', 90), '2026-08-29');
  assert.equal(naturalCutoff('2026-11-27', 365), '2025-11-27');
  assert.equal(naturalCutoff('2026-11-27', 730), '2024-11-27');
});

test('naturalCutoff：跨年（last=2026-01-05，30 天 → 2025-12-06）', () => {
  assert.equal(naturalCutoff('2026-01-05', 30), '2025-12-06');
  assert.equal(naturalCutoff('2026-01-01', 1), '2025-12-31');
});

test('naturalCutoff：闰日边界（2028 闰年 / 2027 非闰年）', () => {
  // 闰日当天减 1 天落在 2/28，不是 3/1
  assert.equal(naturalCutoff('2028-02-29', 1), '2028-02-28');
  assert.equal(naturalCutoff('2028-02-29', 30), '2028-01-30');
  // 跨闰日：365 天前是 2027-03-01（2027 无 2/29）
  assert.equal(naturalCutoff('2028-02-29', 365), '2027-03-01');
  // 闰日参与减去 1 天：2028-03-01 → 2028-02-29
  assert.equal(naturalCutoff('2028-03-01', 1), '2028-02-29');
  // 非闰年 365 天前：2027-03-01 → 2026-03-01
  assert.equal(naturalCutoff('2027-03-01', 365), '2026-03-01');
  assert.equal(naturalCutoff('2027-03-01', 1), '2027-02-28');
});

test('naturalCutoff：紧凑格式 20261127 与 ISO 等价', () => {
  assert.equal(naturalCutoff('20261127', 30), '2026-10-28');
  assert.equal(naturalCutoff('20261127', 7), naturalCutoff('2026-11-27', 7));
});

test('naturalCutoff：非法 / 不可解析输入返回 "" 且不抛异常', () => {
  for (const raw of ['', 'not-a-date', '20261301', '2026-02-30', '2026113', '2026/11/27', '2026-1-5']) {
    assert.equal(naturalCutoff(raw, 30), '', `naturalCutoff(${JSON.stringify(raw)}) 应为 ""`);
  }
  assert.equal(naturalCutoff('2026-11-27', Number.NaN), '');
});

/* -------------------------------------------------------- 自然日窗口截取 */

test('filterNaturalDays：cutoff 当日包含、前一日排除，顺序不变且不 mutate 输入', () => {
  const rows = [
    { trade_date: '2026-11-19', tag: 'before' }, // cutoff 2026-11-20 之前
    { trade_date: '2026-11-20', tag: 'cutoff' }, // 当天 → 包含
    { trade_date: '2026-11-23', tag: 'after' },
  ];
  const snapshot = JSON.parse(JSON.stringify(rows));
  const out = filterNaturalDays(rows, '2026-11-27', 7);
  assert.deepEqual(out.map((r) => r.tag), ['cutoff', 'after']);
  assert.deepEqual(rows, snapshot); // 输入未被修改
  assert.notStrictEqual(out, rows); // 返回新数组
});

test('filterNaturalDays：跨月窗口（last=2026-11-27，30 天 → 2026-10-28）', () => {
  const rows = [
    { trade_date: '2026-10-27', tag: 'prev-day' }, // cutoff 前一日 → 排除
    { trade_date: '2026-10-28', tag: 'cutoff' }, // cutoff 当天 → 包含
    { trade_date: '2026-11-02', tag: 'in' },
    { trade_date: '2026-11-27', tag: 'last' },
  ];
  assert.deepEqual(
    filterNaturalDays(rows, '2026-11-27', 30).map((r) => r.tag),
    ['cutoff', 'in', 'last'],
  );
});

test('filterNaturalDays：跨年窗口（last=2026-01-05，30 天 → 2025-12-06）', () => {
  const rows = [
    { trade_date: '2025-12-05', tag: 'prev-day' }, // cutoff 前一日 → 排除
    { trade_date: '2025-12-06', tag: 'cutoff' }, // cutoff 当天 → 包含
    { trade_date: '2025-12-31', tag: 'year-end' },
    { trade_date: '2026-01-05', tag: 'last' },
  ];
  assert.deepEqual(
    filterNaturalDays(rows, '2026-01-05', 30).map((r) => r.tag),
    ['cutoff', 'year-end', 'last'],
  );
});

test('filterNaturalDays：闰日窗口（2028-02-29 当天包含，2028-02-27 排除）', () => {
  const rows = [
    { trade_date: '2028-02-27', tag: 'prev-day' },
    { trade_date: '2028-02-28', tag: 'cutoff' },
    { trade_date: '2028-02-29', tag: 'leap-day' },
  ];
  assert.deepEqual(
    filterNaturalDays(rows, '2028-02-29', 1).map((r) => r.tag),
    ['cutoff', 'leap-day'],
  );
});

test('filterNaturalDays：稀疏 / 节假日窗口内只有 2 行也返回（不回退）', () => {
  const rows = [
    { trade_date: '2026-09-30', tag: 'holiday-eve' }, // 早于 cutoff 2026-10-02
    { trade_date: '2026-10-08', tag: 'after-holiday' },
    { trade_date: '2026-10-09', tag: 'last' },
  ];
  const out = filterNaturalDays(rows, '2026-10-09', 7);
  assert.deepEqual(out.map((r) => r.tag), ['after-holiday', 'last']); // 恰好 2 行 = minPoints
  // minPoints=3 时窗口不足，回退到最后 3 行（含窗口外的 09-30）——证明"回退"确实按 minPoints 生效
  assert.deepEqual(
    filterNaturalDays(rows, '2026-10-09', 7, 3).map((r) => r.tag),
    ['holiday-eve', 'after-holiday', 'last'],
  );
});

test('filterNaturalDays：窗口内 0 行 → 回退最后 minPoints 行', () => {
  const rows = [
    { trade_date: '2025-01-02', tag: 'a' },
    { trade_date: '2025-01-03', tag: 'b' },
    { trade_date: '2025-01-06', tag: 'c' },
  ];
  // last=2026-11-27、30 天 → cutoff 2026-10-28，全部早于 cutoff
  assert.deepEqual(
    filterNaturalDays(rows, '2026-11-27', 30).map((r) => r.tag),
    ['b', 'c'],
  );
});

test('filterNaturalDays：窗口内 1 行 → 回退最后 2 行', () => {
  const rows = [
    { trade_date: '2026-01-05', tag: 'old' },
    { trade_date: '2026-11-26', tag: 'recent' },
    { trade_date: '2026-11-27', tag: 'last' },
  ];
  // last=2026-11-27、7 天 → cutoff 2026-11-20，只有 last 在窗口内 → 回退最后 2 行
  assert.deepEqual(
    filterNaturalDays(rows, '2026-11-27', 7).map((r) => r.tag),
    ['recent', 'last'],
  );
});

test('filterNaturalDays：空数组 / 单行数组', () => {
  assert.deepEqual(filterNaturalDays([], '2026-11-27', 30), []);
  const single = [{ trade_date: '2026-01-05', tag: 'only' }];
  const out = filterNaturalDays(single, '2026-11-27', 30); // 窗口内 0 行，rows 不足 2 行 → 返回全部
  assert.deepEqual(out.map((r) => r.tag), ['only']);
  assert.notStrictEqual(out, single);
});

test('filterNaturalDays：非法 lastTradeDate 也走回退（不抛异常）', () => {
  const rows = [
    { trade_date: '2026-01-05', tag: 'old' },
    { trade_date: '2026-11-26', tag: 'recent' },
    { trade_date: '2026-11-27', tag: 'last' },
  ];
  for (const bad of ['', 'not-a-date', '20261301']) {
    assert.deepEqual(
      filterNaturalDays(rows, bad, 30).map((r) => r.tag),
      ['recent', 'last'],
      `lastTradeDate=${JSON.stringify(bad)} 应回退最后 2 行`,
    );
  }
  assert.deepEqual(filterNaturalDays([], 'not-a-date', 30), []);
});

test('filterNaturalDays：紧凑格式 20261127 与 ISO 混排', () => {
  const rows = [
    { trade_date: '20261119', id: 1 }, // cutoff 2026-11-20 之前 → 排除
    { trade_date: '2026-11-20', id: 2 }, // cutoff 当天 → 包含（ISO 行）
    { trade_date: '20261123', id: 3 },
    { trade_date: '2026-11-27', id: 4 },
  ];
  // 传入紧凑格式的最后交易日 + 混合格式的行
  assert.deepEqual(
    filterNaturalDays(rows, '20261127', 7).map((r) => r.id),
    [2, 3, 4],
  );
  // 反过来：ISO 最后交易日 + 混合格式的行，结果一致
  assert.deepEqual(
    filterNaturalDays(rows, '2026-11-27', 7).map((r) => r.id),
    [2, 3, 4],
  );
});

test('filterNaturalDays：行内非法 trade_date 不参与截取，但足够行数时不触发回退', () => {
  const rows = [
    { trade_date: '2026-11-19', id: 1 }, // cutoff 前 → 排除
    { trade_date: 'bad-date', id: 2 }, // 不可解析 → 排除
    { trade_date: '2026-11-20', id: 3 }, // cutoff 当天 → 包含
    { trade_date: '20261125', id: 4 },
    { trade_date: '2026-11-27', id: 5 },
  ];
  assert.deepEqual(
    filterNaturalDays(rows, '2026-11-27', 7).map((r) => r.id),
    [3, 4, 5],
  );
});
