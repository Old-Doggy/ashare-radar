import type { EChartsOption } from "echarts";
import { axisStyle, baseChart, type Palette } from "./theme";
import { num, ratio, shortDate } from "./format";
import { escapeHtml } from "./html";
import type { MarketDay } from "./api";

export interface LimitQuality {
  trade_date: string;
  fd_ratio: number | null;
  open_share: number | null;
  avg_open_times: number | null;
  n_limit_up: number;
}

/** 封板质量：封单额 / 流通市值中位数。开板比例放 tooltip，避免第二条轴。 */
export function limitQualityChart(p: Palette, rows: LimitQuality[], lang: string): EChartsOption {
  const x = rows.map((r) => shortDate(r.trade_date));
  const fd = rows.map((r) => (r.fd_ratio == null ? null : +(r.fd_ratio * 100).toFixed(2)));
  const valid = fd.filter((v): v is number => v != null);
  const max = Math.max(...valid, 1) * 1.25;
  const ordered = [...valid].sort((a, b) => a - b);
  const median = valid.length ? (ordered[Math.floor((valid.length - 1) / 2)] + ordered[Math.floor(valid.length / 2)]) / 2 : null;

  return {
    ...baseChart(p),
    grid: { left: 8, right: 12, top: 18, bottom: 24, containLabel: true },
    tooltip: {
      ...baseChart(p).tooltip,
      trigger: "axis",
      formatter: (params: unknown) => {
        const arr = params as { dataIndex: number }[];
        const i = arr?.[0]?.dataIndex ?? 0;
        const r = rows[i];
        if (!r) return "";
        return `<div style="min-width:168px">
          <div style="font-family:monospace;font-size:12px;color:${p.muted};margin-bottom:5px">${escapeHtml(r.trade_date)}</div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${lang === "en" ? "Seal / float cap" : "封单 / 流通市值"}</span><b>${fd[i] == null ? "—" : fd[i] + "%"}</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${lang === "en" ? "Opened share" : "开板比例"}</span><b>${r.open_share == null ? "—" : (r.open_share * 100).toFixed(0) + "%"}</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${lang === "en" ? "Avg open times" : "平均开板次数"}</span><b>${r.avg_open_times?.toFixed(2) ?? "—"}</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${lang === "en" ? "Official limit-ups (excl. ST)" : "官方涨停家数（不含 ST）"}</span><b>${r.n_limit_up}</b></div>
        </div>`;
      },
    },
    xAxis: {
      type: "category",
      data: x,
      ...axisStyle(p),
      splitLine: { show: false },
      axisLabel: { ...axisStyle(p).axisLabel, interval: Math.max(0, Math.floor(x.length / 6)) },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: +max.toFixed(1),
      ...axisStyle(p),
      axisLabel: { ...axisStyle(p).axisLabel, formatter: "{value}%" },
      splitNumber: 3,
    },
    series: [
      {
        name: lang === "en" ? "Seal / float cap (median)" : "封单 / 流通市值（中位数）",
        type: "line",
        data: fd,
        showSymbol: false,
        smooth: 0.25,
        lineStyle: { color: p.accent, width: 1.5 },
        areaStyle: {
          color: {
            type: "linear", x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [{ offset: 0, color: `${p.accent}2e` }, { offset: 1, color: `${p.accent}00` }],
          },
        },
        markLine: median == null ? undefined : {
          silent: true,
          symbol: "none",
          data: [{ yAxis: +median.toFixed(2) }],
          lineStyle: { color: p.axis, type: "dashed", width: 1 },
          // 参考线语义标注（W6-16）：全窗口 fd_ratio 中位数
          label: {
            show: true,
            formatter: lang === "en" ? "median" : "中位数",
            color: p.muted,
            fontSize: 11,
            position: "end",
          },
        },
      },
    ],
  };
}

/**
 * 涨停 / 跌停柱 + 上涨占比（Sentiment 卡片 01，双 grid 上下布局）。
 *
 * 关键修复（W9-10 / 方案 §3.4）：两个 bar series 都必须设 `barGap: "-100%"`，
 * 才能把同一天的涨停（正）与跌停（负）完全重叠到同一条类目竖线上；只设一个仍会
 * 按默认 barGap 左右并排。跌停数据画成负值，使其天然分居 0 轴上下，而 tooltip
 * 与 y 轴刻度一律显示家数绝对值（不能出现「跌停 -4」或负刻度）。
 */
export function limitBarsChart(p: Palette, rows: MarketDay[], lang: string, zh: boolean): EChartsOption {
  const x = rows.map((r) => shortDate(r.trade_date));
  const labelInterval = Math.max(0, Math.floor(x.length / 6));
  /* lang 与 zh 语义等价，保留 lang 入参以匹配 charts 系列约定（供后续本地化扩展）。 */
  void lang;

  return {
    ...baseChart(p),
    grid: [
      { left: 8, right: 10, top: 26, height: "46%", containLabel: true },
      { left: 8, right: 10, top: "76%", bottom: 18, containLabel: true },
    ],
    // 上下两个 grid 共用同一条 x 轴指示线（悬停时联动）。
    axisPointer: { link: [{ xAxisIndex: [0, 1] }] },
    graphic: [
      { type: "text", left: 8, top: 2, style: { text: zh ? "涨停 / 跌停（家数）" : "Limit-ups / downs (count)", fill: p.muted, fontSize: 11, fontFamily: "JetBrains Mono Variable, monospace" } },
      { type: "text", left: 8, top: "64%", style: { text: zh ? "上涨占比" : "Breadth", fill: p.muted, fontSize: 11, fontFamily: "JetBrains Mono Variable, monospace" } },
      { type: "line", left: 8, right: 10, top: "62%", style: { stroke: p.border, lineWidth: 1 } },
    ],
    tooltip: {
      ...baseChart(p).tooltip,
      trigger: "axis",
      // W9-10：跌停系列画成负值（便于上下分列），但 tooltip 必须显示绝对值，不能出现「跌停 -4」。
      formatter: (params: unknown) => {
        const first = (params as { dataIndex: number }[])?.[0];
        const r = first ? rows[first.dataIndex] : undefined;
        if (!r) return "";
        const row = (label: string, value: string) =>
          `<div style="display:flex;justify-content:space-between;gap:18px"><span>${label}</span><b>${value}</b></div>`;
        return `<div style="font-family:monospace;font-size:12px;color:${p.muted};margin-bottom:5px">${escapeHtml(r.trade_date)}</div>${
          row(zh ? "涨停" : "Limit-up", `${r.limit_up_n == null ? "—" : num(r.limit_up_n)} ${zh ? "家" : ""}`) +
          row(zh ? "跌停" : "Limit-down", `${r.limit_down_n == null ? "—" : num(Math.abs(r.limit_down_n))} ${zh ? "家" : ""}`) +
          row(zh ? "上涨占比" : "Breadth", ratio(r.breadth, 0))
        }`;
      },
    },
    xAxis: [
      { type: "category", data: x, gridIndex: 0, ...axisStyle(p), axisLabel: { ...axisStyle(p).axisLabel, interval: labelInterval, fontSize: 11 }, splitLine: { show: false } },
      { type: "category", data: x, gridIndex: 1, ...axisStyle(p), name: zh ? "交易日期" : "Date", nameLocation: "middle", nameGap: 20, nameTextStyle: { color: p.muted, fontSize: 11 }, splitLine: { show: false }, axisLabel: { ...axisStyle(p).axisLabel, interval: labelInterval, fontSize: 11 } },
    ],
    yAxis: [
      {
        type: "value",
        gridIndex: 0,
        ...axisStyle(p),
        splitNumber: 3,
        // 跌停画在负半轴，但刻度一律显示家数绝对值（上下都是「家数」）。
        axisLabel: { ...axisStyle(p).axisLabel, formatter: (v: number) => `${Math.abs(v)}` },
      },
      { type: "value", gridIndex: 1, min: 0, max: 100, ...axisStyle(p), axisLabel: { ...axisStyle(p).axisLabel, formatter: "{value}%" }, splitNumber: 1 },
    ],
    series: [
      {
        name: zh ? "涨停" : "Limit-up",
        type: "bar",
        data: rows.map((r) => r.limit_up_n),
        itemStyle: { color: p.up, opacity: 0.8, borderRadius: [2, 2, 0, 0] },
        barWidth: "58%",
        barGap: "-100%",
        barCategoryGap: "45%",
      },
      {
        name: zh ? "跌停" : "Limit-down",
        type: "bar",
        data: rows.map((r) => (r.limit_down_n == null ? null : -r.limit_down_n)),
        itemStyle: { color: p.down, opacity: 0.8, borderRadius: [0, 0, 2, 2] },
        barWidth: "58%",
        barGap: "-100%",
        barCategoryGap: "45%",
      },
      {
        name: zh ? "上涨占比" : "Breadth",
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: rows.map((r) => (r.breadth == null ? null : +(r.breadth * 100).toFixed(1))),
        showSymbol: false,
        smooth: 0.25,
        lineStyle: { color: p.accent, width: 1.4 },
        areaStyle: {
          color: {
            type: "linear", x: 0, y: 0, x2: 0, y2: 1,
            colorStops: [{ offset: 0, color: `${p.accent}30` }, { offset: 1, color: `${p.accent}00` }],
          },
        },
      },
    ],
  };
}
