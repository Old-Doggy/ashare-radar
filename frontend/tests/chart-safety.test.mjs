import test from "node:test";
import assert from "node:assert/strict";
import ts from "typescript";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import * as echarts from "echarts";

const temporary = mkdtempSync(join(tmpdir(), "ashare-radar-chart-test-"));
process.on("exit", () => rmSync(temporary, { recursive: true, force: true }));
globalThis.window = { location: { search: "" } };
globalThis.localStorage = { getItem: () => null };
const output = join(temporary, "index.mjs");
const frontend = dirname(dirname(fileURLToPath(import.meta.url)));
// charts6 必须显式加进来：这个测试硬编码模块清单，不加的话新模块根本不会被检查。
const entries = ["charts", "charts2", "charts3", "charts4", "charts6", "regime", "theme"];
for (const name of [...entries, "format", "html"]) {
  const source = readFileSync(join(frontend, "src", "lib", `${name}.ts`), "utf8");
  const result = ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } }).outputText;
  writeFileSync(join(temporary, `${name}.mjs`), result.replace(/(from\s+["'])(\.\/[^"']+)(["'])/g, "$1$2.mjs$3"));
}
writeFileSync(output, entries.map((name) => `export * from './${name}.mjs';`).join("\n"));
const charts = await import(pathToFileURL(output));
const p = charts.paletteFor("dark", false);
const row = { trade_date: "2026-11-11", ew_ret: 0.01, breadth: 0.5, amount: 1e8, csd: 0.02,
  top10_share: 0.55, gain_share_top5pct: 0.3, hhi: 50, hs300_ret: null, cw_ret: null };

test("zero-based distribution bins retain their positions and total", () => {
  const option = charts.distributionChart(p, [{ b: 0, n: 2 }, { b: 1, n: 3 }, { b: 43, n: 5 }], { med: 0, n: 12 }, "en");
  assert.equal(option.series[0].data[0].value[1], 2);
  assert.equal(option.series[0].data[1].value[1], 3);
  assert.equal(option.series[0].data[43].value[1], 5);
  assert.match(option.graphic[0].style.text, /2/);
});

test("sector quadrants match return on x and breadth on y", () => {
  const option = charts.sectorBubble(p, [], "en");
  assert.equal(option.graphic.find((g) => g.left && g.top).style.text, "Divergent");
  assert.equal(option.graphic.find((g) => g.right && g.bottom).style.text, "Narrow rally");
});

test("bubble labels are strictly adjacent to their own bubble or hidden", () => {
  // 复现 2026-11-27 普涨日：31 个行业挤在绘图区上缘一条带里
  const items = Array.from({ length: 31 }, (_, i) => ({
    name: `行业${i + 1}`,
    x: 120 + (i % 16) * 26,
    y: 40 + (i % 5) * 6,
    r: 4 + (i % 3),
  }));
  const field = { left: 60, right: 840, top: 24, bottom: 268 };
  const specs = charts.placeBubbleLabels(items, field, [], { selectedName: "行业7", priority: [6] });
  assert.equal(specs.length, 31);
  const shown = specs.filter((spec) => spec.placed);
  assert.ok(shown.length >= 18, `密集场景贴身标注数（实际 ${shown.length}/31）`);
  for (const spec of shown) {
    assert.ok(spec.x >= field.left && spec.x + spec.w <= field.right, `${spec.name} 横向越出绘图区`);
    assert.ok(spec.y >= field.top - 14 && spec.y + spec.h <= field.bottom, `${spec.name} 纵向越出绘图区`);
  }
  // 显示的标签两两不重叠
  for (let i = 0; i < shown.length; i++) {
    for (let j = i + 1; j < shown.length; j++) {
      const a = shown[i];
      const b = shown[j];
      const overlap = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
      assert.equal(overlap, false, `${a.name} 与 ${b.name} 的标签重叠`);
    }
  }
  // 严格贴身：每个标签都在自己气泡的正上/正下/正左/正右（不横移、不远离）
  shown.forEach((spec) => {
    const it = items[specs.indexOf(spec)];
    const cx = spec.x + spec.w / 2;
    const cy = spec.y + spec.h / 2;
    const nearX = Math.min(Math.max(it.x, spec.x), spec.x + spec.w);
    const nearY = Math.min(Math.max(it.y, spec.y), spec.y + spec.h);
    const dist = Math.hypot(nearX - it.x, nearY - it.y);
    assert.ok(dist <= it.r + 4 + 4, `${spec.name} 未紧贴自己的气泡（距离 ${dist.toFixed(1)}px）`);
    const vertical = Math.abs(cx - it.x) <= 3;
    const horizontal = Math.abs(cy - it.y) <= 3;
    assert.ok(vertical || horizontal, `${spec.name} 不在气泡正上/正下/正左/正右`);
  });
  // 重要性优先：选中行业必须显示
  assert.equal(shown.some((spec) => spec.name === "行业7" && spec.selected), true);
  // 空数据/单点不抛异常
  assert.deepEqual(charts.placeBubbleLabels([], field, []), []);
  const single = charts.placeBubbleLabels(items.slice(0, 1), field, []);
  assert.equal(single.length, 1);
  assert.equal(single[0].placed, true);
});

test("regime scatter never moves a point across the true boundaries", () => {
  const option = charts.regimeScatter(p, [{ ...row, ew_ret: 0, breadth: 0.5 }], null, "en");
  assert.deepEqual(option.series[1].data[0].value.slice(0, 2), [0, 50]);
  const near = charts.regimeScatter(p, [{ ...row, ew_ret: 0.00001, breadth: 0.50001 }], null, "en");
  assert.deepEqual(near.series[1].data[0].value.slice(0, 2), [0.001, 50.001]);
});

test("concentration axis covers valid shares above 20 percent", () => {
  const option = charts.concentrationChart(p, [row], "en");
  assert.ok(option.yAxis.max >= 55);
});

test("HTML tooltips escape upstream names and codes", () => {
  const malicious = '<img src=x onerror="alert(1)">';
  const option = charts.treemapChart(p, [], "en");
  const html = option.tooltip.formatter({ data: { name: malicious, code: malicious, ret: 0.01, value: 1 } });
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;img"));
  const sector = charts.sectorBubble(p, [], "en");
  assert.ok(!sector.tooltip.formatter({ data: { name: malicious, value: [1, 50, 1, 1, 1] } }).includes("<img"));
  const monthly = charts.monthlyPathChart(p, ["2026-01"], [], "en");
  assert.ok(!monthly.tooltip.formatter([{ dataIndex: 0, seriesName: malicious, value: 1, color: "#fff" }]).includes("<img"));
});

test("missing month does not become a flat return in cumulative paths", () => {
  const option = charts.monthlyPathChart(p, ["Jan", "Feb", "Mar"], [{ name: "x", values: [0.1, null, 0.1] }], "en");
  assert.deepEqual(option.series[0].data, [10, null, null]);
});

test("missing breadth is a gap instead of a zero-percent observation", () => {
  const option = charts.breadthArea(p, [{ ...row, breadth: null }]);
  assert.equal(option.series[0].data[0], null);
});

test("headlines do not infer missing index or unsupported causal claims", () => {
  assert.ok(!charts.headline(row, "en").includes("barely moved"));
  assert.ok(!charts.verdict({ ...row, ew_ret: -0.01, breadth: 0.7, hs300_ret: 0.02 }, "en").includes("index fell"));
  assert.ok(!charts.verdict({ ...row, breadth: 0.4 }, "en").includes("heavyweights"));
});

test("unavailable concentration stays missing rather than becoming zero", () => {
  const option = charts.concentrationChart(p, [{ ...row, top10_share: null, gain_share_top5pct: null, hhi: null }], "en");
  assert.equal(option.series[0].data[0], null);
});

test("selected rank line remains selectable even with an empty rank history", () => {
  const option = charts.rankTrail(p, [], "en", "Synthetic");
  assert.equal(option.series.length, 1);
  assert.equal(option.series[0].name, "Synthetic");
});

test("rank trail window uses synchronized dataZoom animation instead of re-creating the series", () => {
  const rows = [
    { trade_date: "2026-11-10", sw_l1: "Synthetic", rank20: 3, ret20: 0.02 },
    { trade_date: "2026-11-11", sw_l1: "Synthetic", rank20: 5, ret20: -0.01 },
    { trade_date: "2026-11-10", sw_l1: "Other", rank20: 1, ret20: 0.04 },
    { trade_date: "2026-11-11", sw_l1: "Other", rank20: 2, ret20: 0.03 },
  ];
  const option = charts.rankTrail(p, rows, "en", "Synthetic", 40);
  assert.equal(option.series.length, 1);
  assert.equal(option.series[0].name, "Synthetic");
  assert.deepEqual(option.series[0].data, [3, 5]);
  // 类目用完整 ISO 日期（跨年 MM/DD 会重复：2025-11-27 / 2026-11-27），刻度文字再缩成 MM/DD
  assert.deepEqual(option.xAxis.data, ["2026-11-10", "2026-11-11"]);
  assert.equal(option.xAxis.axisLabel.formatter("2026-11-10"), "11/10");
  // 窗口切换靠 dataZoom 视窗 + 页面 rAF 补间：ECharts 动画保持开启，不是靠关动画掩盖问题
  assert.notEqual(option.animation, false);
  assert.equal(option.dataZoom.length, 1);
  assert.equal(option.dataZoom[0].start, 40);
  assert.equal(option.dataZoom[0].end, 100);
  assert.equal(option.dataZoom[0].zoomLock, true);
  assert.equal(option.yAxis.inverse, true);
  assert.equal(option.yAxis.min, 1);
  assert.equal(option.yAxis.max, 5);
  assert.ok(!option.legend || option.legend.show === false);
  // dataZoom(filterMode=filter) 后 dataIndex 只是窗口内下标，tooltip 必须按 axisValue(ISO) 回查
  const tip = option.tooltip.formatter([{ dataIndex: 0, axisValue: "2026-11-11" }]);
  assert.ok(tip.includes("2026-11-11"));
  assert.ok(tip.includes("#5"));
  assert.ok(tip.includes("-1.0%"));
});

test("zoom window start maps a natural-day cutoff to dataZoom percent", () => {
  const dates = ["2026-11-10", "2026-11-11", "2026-11-12", "2026-11-13", "2026-11-16"];
  assert.equal(charts.zoomStartPercent(dates, "2026-11-01"), 0);
  assert.equal(charts.zoomStartPercent(dates, "2026-11-13"), 75);
  // 窗口内不足 2 个交易日时回退到最后 2 个点（春节等长假不空图）
  assert.equal(charts.zoomStartPercent(dates, "2026-11-16"), 75);
  assert.equal(charts.zoomStartPercent(dates, "2026-11-20"), 75);
  assert.equal(charts.zoomStartPercent(["2026-11-10"], "2026-11-01"), 0);
  assert.equal(charts.zoomStartPercent([], "2026-11-01"), 0);
  assert.equal(charts.zoomStartPercent(dates, ""), 0);
});

test("limit-up and limit-down bars are stacked on the same category centre", () => {
  const market = { ...row, n_adv: 3, n_dec: 2, iqr: 0.01, ew_cw_gap: null };
  const option = charts.limitBarsChart(
    p,
    [
      { ...market, trade_date: "2026-11-10", limit_up_n: 10, limit_down_n: 4, breadth: 0.6 },
      { ...market, trade_date: "2026-11-11", limit_up_n: null, limit_down_n: null, breadth: null },
    ],
    "en",
    false,
  );
  assert.equal(option.series.length, 3);
  // 两个 bar 都设 barGap=-100% 才会重叠到同一类目中心；只设一个仍会错位。
  assert.equal(option.series[0].barGap, "-100%");
  assert.equal(option.series[1].barGap, "-100%");
  assert.equal(option.series[0].barWidth, "58%");
  assert.equal(option.series[1].barWidth, "58%");
  assert.equal(option.series[1].data[0], -4);
  // 缺失的涨跌停家数保持 null，不画成 0
  assert.equal(option.series[0].data[1], null);
  assert.equal(option.series[1].data[1], null);
});

test("seal quality reference median averages two middle observations", () => {
  const option = charts.limitQualityChart(p, [0.01, 0.03].map((fd_ratio) => ({ trade_date: "2026-11-11", fd_ratio })), "en");
  assert.equal(option.series[0].markLine.data[0].yAxis, 2);
});

test("undefined dispersion and EW-CW gap never render as observed zero", () => {
  const option = charts.dispersionChart(p, [{ ...row, csd: null, iqr: null, ew_cw_gap: null }], "en");
  assert.equal(option.series[0].data[0], null);
  assert.equal(option.series[1].data[0], null);
  assert.ok(option.tooltip.formatter([{ dataIndex: 0 }]).includes("—"));
});

test("rotation frame renders empty and all-null data through ECharts without NaN", () => {
  const band = { x0: -1, x1: 1, y0: 0, y1: 100 };
  const base = charts.rotationBase(p, band, 10, "en");
  const empty = charts.rotationFrame(p, {
    bubbles: [],
    focus: -1,
    hover: -1,
    labelIdx: new Set(),
    trail: { dots: [], line: [] },
    ghost: null,
    current: null,
    focusName: "",
  });
  const holes = charts.rotationFrame(p, {
    bubbles: [{ name: "Synthetic", coord: null, ret: null, breadth: null, rank: null, weight: 0 }],
    focus: 0,
    hover: -1,
    labelIdx: new Set([0]),
    trail: { dots: [], line: [] },
    ghost: null,
    current: null,
    focusName: "Synthetic",
  });
  for (const frame of [empty, holes]) {
    const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 800, height: 400 });
    try {
      chart.setOption(base);
      chart.setOption({ series: frame });
      const svg = chart.renderToSVGString();
      assert.ok(svg.startsWith("<svg"));
      assert.ok(!svg.includes("NaN"));
    } finally {
      chart.dispose();
    }
  }
});

test("rotation tooltip escapes upstream sector names", () => {
  const malicious = '<img src=x onerror="alert(1)">';
  const base = charts.rotationBase(p, { x0: -1, x1: 1, y0: 0, y1: 100 }, 10, "en");
  const html = base.tooltip.formatter({ data: { name: malicious, idx: 0, ret: 0.01, breadth: 0.5, rank: 3 } });
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;img"));
  const dim = base.tooltip.formatter({ data: { name: malicious, dim: true } });
  assert.ok(!dim.includes("<img"));
});

test("zoom time axis keeps tooltip date and value together after dataZoom filtering", () => {
  const market = { ...row, n_adv: 3, n_dec: 2, iqr: 0.01, ew_cw_gap: null };
  const rows = [
    { ...market, trade_date: "2026-11-10", ew_ret: 0.01, breadth: 0.5, hs300_ret: 0.02, cw_ret: 0.015, top10_share: 0.4 },
    { ...market, trade_date: "2026-11-11", ew_ret: -0.02, breadth: 0.4, hs300_ret: null, cw_ret: null, top10_share: null },
  ];
  const option = charts.returnBreadth(p, rows, "en", { pan: true });
  // 缩放模式 x 轴存完整交易日（axisValue 才能唯一回查），刻度文字由 formatter 缩成 MM/DD
  assert.deepEqual(option.xAxis[1].data, ["2026-11-10", "2026-11-11"]);
  // filterMode:"filter" 之后 dataIndex 只是窗口内下标；formatter 必须按 axisValue 取值
  const filtered = option.tooltip.formatter([{ dataIndex: 0, axisValue: "2026-11-11" }]);
  assert.ok(filtered.includes("2026-11-11"));
  assert.ok(filtered.includes("-2.00%"));
  assert.ok(filtered.includes("40.0%"));
  // 非缩放模式仍走 dataIndex，视觉与原来一致（MM/DD 刻度）
  const plain = charts.returnBreadth(p, rows, "en");
  assert.deepEqual(plain.xAxis[1].data, ["11/10", "11/11"]);
  const plainHtml = plain.tooltip.formatter([{ dataIndex: 1, axisValue: "11/11" }]);
  assert.ok(plainHtml.includes("2026-11-11"));
  assert.ok(plainHtml.includes("-2.00%"));
});

test("zoom option wires two linked dataZooms and keeps pan opt-out", () => {
  const market = { ...row, n_adv: 3, n_dec: 2, iqr: 0.01, ew_cw_gap: null };
  const option = charts.returnBreadth(p, [market], "en", { pan: false });
  assert.equal(option.dataZoom.length, 2);
  assert.deepEqual(option.dataZoom[0].xAxisIndex, [0, 1]);
  assert.deepEqual(option.dataZoom[1].xAxisIndex, [0, 1]);
  for (const dz of option.dataZoom) {
    assert.equal(dz.filterMode, "filter");
    assert.ok(!Number.isNaN(dz.minSpan));
  }
  // 触屏（粗指针）上关掉单指平移，页面纵向滚动才不被劫持
  assert.equal(option.dataZoom[0].moveOnMouseMove, false);
  assert.equal(charts.returnBreadth(p, [market], "en", { pan: true }).dataZoom[0].moveOnMouseMove, true);
});

test("zoom option renders through ECharts without NaN", () => {
  const market = { ...row, n_adv: 3, n_dec: 2, iqr: 0.01, ew_cw_gap: null };
  const rows = [market, { ...market, trade_date: "2026-11-12", breadth: null }];
  const options = [
    charts.returnBreadth(p, rows, "en", { pan: true }),
    charts.concentrationChart(p, rows, "en", { pan: true }),
    charts.dispersionChart(p, rows, "en", { pan: true }),
  ];
  for (const option of options) {
    const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 900, height: 420 });
    try {
      chart.setOption({ ...option, animation: false });
      const svg = chart.renderToSVGString();
      assert.ok(svg.startsWith("<svg"));
      assert.ok(!svg.includes("NaN"));
    } finally {
      chart.dispose();
    }
  }
});

test("corrected chart options render through ECharts without errors", () => {
  const market = { ...row, n_adv: 3, n_dec: 2, iqr: 0.01, ew_cw_gap: null };
  const sector = { sw_l1: "Synthetic", ew_ret: -0.01, breadth: 0.7, amount: 1e8, n: 6, iqr: 0.02 };
  const options = [
    charts.breadthArea(p, [market, { ...market, breadth: null }]),
    charts.returnBreadth(p, [market], "en"),
    charts.sectorBubble(p, [sector], "en"),
    charts.distributionChart(p, [{ b: 0, n: 2 }, { b: 43, n: 2 }], { med: null, n: 6 }, "en"),
    charts.concentrationChart(p, [market, { ...market, top10_share: null }], "en"),
    charts.regimeScatter(p, [market], null, "en"),
    charts.rankTrail(p, [], "en", "Synthetic"),
    charts.monthlyPathChart(p, ["Jan", "Feb"], [{ name: "Synthetic", values: [0.1, null] }], "en"),
    charts.limitQualityChart(p, [{ trade_date: market.trade_date, fd_ratio: null }], "en"),
  ];
  for (const option of options) {
    const chart = echarts.init(null, null, { renderer: "svg", ssr: true, width: 800, height: 400 });
    try {
      chart.setOption({ ...option, animation: false });
      const svg = chart.renderToSVGString();
      assert.ok(svg.startsWith("<svg"));
      assert.ok(!svg.includes("NaN"));
    } finally {
      chart.dispose();
    }
  }
});
