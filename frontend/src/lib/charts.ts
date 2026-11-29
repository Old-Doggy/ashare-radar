import type { EChartsOption } from "echarts";
import type { MarketDay, SectorDay } from "./api";
import { axisStyle, baseChart, type Palette } from "./theme";
import { money, shortDate } from "./format";
import { regimeOf, regimeLabel } from "./regime";
import { escapeHtml } from "./html";

const axisDate = (rows: MarketDay[]) => rows.map((r) => shortDate(r.trade_date));
const L = (lang: string, zh: string, en: string) => (lang === "en" ? en : zh);

/* -------------------------------------------------------------------------
 * 市场结构时间轴的缩放 / 平移
 *
 * 缩放状态是**非受控**的：只活在 ECharts 实例里，不进 React state。
 * EChart.tsx 用 notMerge 整份替换 option，所以任何一次父组件重渲染
 * （主题 / 语言 / 切换范围）都会把窗口复位到全览 —— 这是预期行为。
 *
 * filterMode 用 "filter"：窗口外数据被过滤，y 轴会跟着窗口自适应，
 * 放大后能真正看到细节。代价是被过滤后 dataIndex 不再指向原始数组，
 * 所以缩放模式的 x 轴存原始交易日、tooltip 用 axisValue 回查（见 rowByDate）；
 * 轴上的显示仍由 axisLabel.formatter 缩短为 MM/DD。
 * ---------------------------------------------------------------------- */
const MONO = "JetBrains Mono Variable, JetBrains Mono, monospace";

/** 是否给时间序列打开缩放 / 平移；pan=false 用于触屏（保留双指缩放，不劫持纵向滚动）。 */
export interface TimeZoom {
  pan?: boolean;
}

/** 网格底部留给滑杆的高度。 */
export const ZOOM_BOTTOM = 34;

/** 缩放模式下 x 轴存原始交易日，这里负责缩回 MM/DD。 */
export const axisDateLabel = (value: unknown): string => shortDate(String(value ?? ""));

/** tooltip 回查：缩放模式用 axisValue（原始日期）查，普通模式退回 dataIndex。 */
export function rowByDate<T>(arr: T[], params: unknown, field: keyof T): T | undefined {
  const first = (params as { dataIndex?: number; axisValue?: string }[] | undefined)?.[0];
  if (!first) return undefined;
  if (typeof first.axisValue === "string") {
    const hit = arr.find((item) => String(item[field]) === first.axisValue);
    if (hit) return hit;
  }
  return typeof first.dataIndex === "number" ? arr[first.dataIndex] : undefined;
}

/** 缩放模式下的坐标轴指示器文字（否则会显示完整的 2016-12-01）。 */
export const pointerDateLabel = { formatter: (params: { value?: unknown }) => axisDateLabel(params?.value) };

/**
 * inside（滚轮 / 双指缩放 + 拖拽平移）+ slider（底部缩略滑杆）联动。
 * points 为该 x 轴的类目数量，用来限制最小缩放跨度：至少约 12 个交易日。
 * 下限取 0.4%，超长序列（ALL 约 2400 点）也保持 ≈12 日而不是被 0.8% 放宽到 ~19 日。
 */
export function timeZoom(
  p: Palette,
  points: number,
  xAxisIndex: number | number[],
  zoom: TimeZoom = {},
): NonNullable<EChartsOption["dataZoom"]> {
  const minSpan = Math.min(90, Math.max(0.4, (12 / Math.max(1, points)) * 100));
  const sliderStyle = {
    backgroundColor: p.panel2,
    borderColor: p.border,
    fillerColor: p.accentSoft,
    handleStyle: { color: p.accent, borderColor: p.bg, borderWidth: 1, shadowBlur: 0 },
    moveHandleStyle: { color: p.axis, opacity: 0.45 },
    moveHandleSize: 3,
    emphasis: {
      handleStyle: { color: p.accent, borderColor: p.border },
      moveHandleStyle: { color: p.accent, opacity: 0.8 },
      fillerColor: p.accentSoft,
    },
    dataBackground: {
      lineStyle: { color: p.faint, opacity: 0.5, width: 1 },
      areaStyle: { color: p.faint, opacity: 0.12 },
    },
    selectedDataBackground: {
      lineStyle: { color: p.muted, opacity: 0.55, width: 1 },
      areaStyle: { color: p.accent, opacity: 0.08 },
    },
    textStyle: { color: p.faint, fontSize: 9.5, fontFamily: MONO },
    handleLabel: { show: false },
    showDetail: false,
    brushSelect: false,
  };
  return [
    {
      type: "inside",
      xAxisIndex,
      filterMode: "filter",
      zoomOnMouseWheel: true,
      moveOnMouseMove: zoom.pan !== false,
      moveOnMouseWheel: false,
      // ECharts 只要开启了单指/鼠标拖拽就会在 touchmove 上 preventDefault（即便
      // moveOnMouseMove 为 false），触屏上会把页面纵向滚动一起吃掉。关闭平移时
      // 同步关掉 preventDefaultMouseMove，让页面能正常滚动；双指缩放仍然可用。
      preventDefaultMouseMove: zoom.pan !== false,
      throttle: 50,
      minSpan,
    },
    {
      type: "slider",
      xAxisIndex,
      filterMode: "filter",
      minSpan,
      height: 20,
      bottom: 2,
      left: 10,
      right: 12,
      showDataShadow: true,
      ...sliderStyle,
    },
  ];
}

/**
 * 参与广度：近 N 日 breadth 面积 + 背离点。
 *
 * 注意：当前没有页面消费本函数（Today/Market 用 returnBreadth 的双面板），
 * 仅被回归测试当作纯函数契约使用；保留是为了避免删除测试覆盖过的历史行为。
 */
export function breadthArea(p: Palette, rows: MarketDay[]): EChartsOption {
  const x = axisDate(rows);
  const y = rows.map((r) => r.breadth == null ? null : +(r.breadth * 100).toFixed(1));
  const diverge = rows.map((r) =>
    r.ew_ret > 0 && r.breadth != null && r.breadth < 0.5 ? [shortDate(r.trade_date), +(r.breadth * 100).toFixed(1)] : null,
  );
  return {
    ...baseChart(p),
    grid: { left: 4, right: 4, top: 10, bottom: 20, containLabel: true },
    xAxis: {
      type: "category",
      data: x,
      boundaryGap: false,
      ...axisStyle(p),
      splitLine: { show: false },
      axisLabel: { ...axisStyle(p).axisLabel, interval: Math.max(0, Math.floor(x.length / 5)), fontSize: 11 },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 100,
      ...axisStyle(p),
      axisLabel: { ...axisStyle(p).axisLabel, formatter: "{value}%", fontSize: 11 },
      splitLine: { show: false },
    },
    series: [
      {
        type: "line",
        data: y,
        showSymbol: false,
        smooth: 0.25,
        lineStyle: { width: 1.6, color: p.accent },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(217,164,65,.3)" },
              { offset: 1, color: "rgba(217,164,65,0)" },
            ],
          },
        },
        markLine: {
          silent: true,
          symbol: "none",
          data: [{ yAxis: 50 }],
          lineStyle: { color: p.axis, type: "dashed", width: 1 },
          label: { show: false },
        },
      },
      {
        type: "scatter",
        data: diverge.filter(Boolean),
        symbolSize: 5,
        itemStyle: { color: p.up, borderColor: p.panel, borderWidth: 1 },
        z: 5,
      },
    ],
  };
}

/** 主图：上收益、下广度。传 zoom 打开滚轮缩放 / 拖拽平移 / 底部滑杆。 */
export function returnBreadth(p: Palette, rows: MarketDay[], lang: string, zoom?: TimeZoom): EChartsOption {
  // 缩放模式：x 轴保存完整交易日（tooltip 用 axisValue 回查），刻度文字再缩成 MM/DD
  const x = zoom ? rows.map((r) => r.trade_date) : axisDate(rows);
  const ew = rows.map((r) => +(r.ew_ret * 100).toFixed(2));
  const hs = rows.map((r) => (r.hs300_ret == null ? null : +(r.hs300_ret * 100).toFixed(2)));
  const cw = rows.map((r) => (r.cw_ret == null ? null : +(r.cw_ret * 100).toFixed(2)));
  const br = rows.map((r) => r.breadth == null ? null : +(r.breadth * 100).toFixed(1));

  return {
    ...baseChart(p),
    // 换范围时整份 option 重建（notMerge），入场动画稍长一点与图间交叉淡入配合
    // 关掉 ECharts 自带的系列入场动画：上下两个面板的系列类型不同（柱/线/面积），
      // 入场动画节奏不一致，换范围时会「先动上面再动下面」。这里交给旧图快照淡出 +
      // 自定义的 dataZoom 镜头补间，两个面板共用同一个窗口，天然同步。
      ...(zoom ? { animation: false } : {}),
    // 缩放视图给滑杆留位置：上面板略收，下面板抬到 66% 并留出底部空间
    grid: zoom
      ? [
          { left: 6, right: 10, top: 18, height: "47%", containLabel: true },
          { left: 6, right: 10, top: "66%", bottom: ZOOM_BOTTOM, containLabel: true },
        ]
      : [
          { left: 6, right: 10, top: 18, height: "52%", containLabel: true },
          { left: 6, right: 10, top: "73%", bottom: 6, containLabel: true },
        ],
    ...(zoom ? { dataZoom: timeZoom(p, x.length, [0, 1], zoom) } : {}),
    axisPointer: zoom
      ? { link: [{ xAxisIndex: [0, 1] }], label: pointerDateLabel }
      : { link: [{ xAxisIndex: [0, 1] }] },
    tooltip: {
      ...baseChart(p).tooltip,
      trigger: "axis",
      formatter: (params: unknown) => {
        const r = rowByDate(rows, params, "trade_date");
        if (!r) return "";
        const breadth = r.breadth == null ? "—" : `${(r.breadth * 100).toFixed(1)}%`;
        return `<div style="min-width:188px">
          <div style="font-family:'JetBrains Mono Variable',monospace;font-size:12px;color:${p.muted};margin-bottom:6px">${escapeHtml(r.trade_date)} · ${regimeLabel(regimeOf(r), lang)}</div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "等权收益", "Equal-weight")}</span><b style="color:${r.ew_ret >= 0 ? p.up : p.down}">${(r.ew_ret * 100).toFixed(2)}%</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "沪深300", "CSI 300")}</span><b>${r.hs300_ret === null ? "—" : (r.hs300_ret * 100).toFixed(2) + "%"}</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "上涨占比", "Breadth")}</span><b>${breadth}</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "上涨/下跌", "Adv/Dec")}</span><b>${r.n_adv} / ${r.n_dec}</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "Top10 波动占比", "Top10 absolute-move share")}</span><b>${r.top10_share == null ? "—" : (r.top10_share * 100).toFixed(0) + "%"}</b></div>
        </div>`;
      },
    },
    xAxis: [
      {
        type: "category",
        data: x,
        gridIndex: 0,
        ...axisStyle(p),
        axisLabel: { show: false },
        splitLine: { show: false },
      },
      {
        type: "category",
        data: x,
        gridIndex: 1,
        ...axisStyle(p),
        splitLine: { show: false },
        axisLabel: {
          ...axisStyle(p).axisLabel,
          fontSize: 11,
          // 缩放后刻度由 ECharts 按可视窗口自动重算；静态 interval 在放大后会空白
          ...(zoom
            ? { interval: "auto" as const, formatter: axisDateLabel }
            : { interval: Math.max(0, Math.floor(x.length / 8)) }),
          hideOverlap: true,
        },
      },
    ],
    yAxis: [
      {
        type: "value",
        gridIndex: 0,
        ...axisStyle(p),
        axisLabel: { ...axisStyle(p).axisLabel, formatter: "{value}%", fontSize: 11 },
        splitNumber: 3,
      },
      {
        type: "value",
        gridIndex: 1,
        min: 0,
        max: 100,
        ...axisStyle(p),
        axisLabel: { ...axisStyle(p).axisLabel, formatter: "{value}%", fontSize: 11 },
        splitNumber: 2,
      },
    ],
    series: [
      {
        name: L(lang, "等权收益", "Equal-weight"),
        type: "bar",
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: ew,
        barWidth: "62%",
        itemStyle: {
          color: (params: any) => (Number(params.value) >= 0 ? p.up : p.down),
          borderRadius: 2,
          opacity: 0.85,
        },
      },
      {
        name: L(lang, "流通市值加权", "Float-cap weighted"),
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: cw,
        showSymbol: false,
        smooth: 0.2,
        // ALL（2,424 点）下折线采样能显著降低缩放重绘成本，视觉上基本无差
        ...(zoom ? { sampling: "lttb" as const } : {}),
        lineStyle: { width: 1, color: p.faint, type: "dotted" },
      },
      {
        name: L(lang, "沪深300", "CSI 300"),
        type: "line",
        xAxisIndex: 0,
        yAxisIndex: 0,
        data: hs,
        showSymbol: false,
        smooth: 0.2,
        ...(zoom ? { sampling: "lttb" as const } : {}),
        lineStyle: { width: 1.2, color: p.text2, opacity: 0.75 },
      },
      {
        name: L(lang, "上涨占比", "Breadth"),
        type: "line",
        xAxisIndex: 1,
        yAxisIndex: 1,
        data: br,
        showSymbol: false,
        smooth: 0.25,
        ...(zoom ? { sampling: "lttb" as const } : {}),
        lineStyle: { width: 1.5, color: p.accent },
        areaStyle: {
          color: {
            type: "linear",
            x: 0,
            y: 0,
            x2: 0,
            y2: 1,
            colorStops: [
              { offset: 0, color: "rgba(217,164,65,.24)" },
              { offset: 1, color: "rgba(217,164,65,0)" },
            ],
          },
        },
        markLine: {
          silent: true,
          symbol: "none",
          data: [{ yAxis: 50 }],
          lineStyle: { color: p.axis, type: "dashed", width: 1 },
          label: { show: false },
        },
      },
    ],
  };
}

/* ---------------------------------------------------------------- 气泡标签布局
 * 31 个申万一级行业常常挤在「广度 85–100%」一条窄带里：ECharts 原生 label 互相遮挡，
 * 贴近上缘的标签还会被画布裁掉；而引线式排布在密集数据下乱成一团，分不清谁是谁。
 * 这里改为「就近直标 + 重要性优先 + 智能隐藏」（ECharts 官方 labelLayout.hideOverlap 与
 * Jupyter Scatter 的 importance-based placement 同一思路）：
 * - 每个标签先贴气泡正上方，放不下再小幅横移、下方或左右侧，始终保持紧邻自己的气泡；
 * - 标签之间、标签与其它气泡、标签与四角象限文字都不重叠，且不越出画布；
 * - 按重要性顺序占位（选中行业 → 涨跌幅两端 → 成交额大 → 其余），占不到位置的隐藏，
 *   被隐藏的行业名仍可通过悬浮气泡的 tooltip 查看。
 * 纯函数、确定性、与 ECharts 解耦，单测可直接断言。 */
export interface BubbleLabelInput {
  name: string;
  /** 气泡中心像素坐标 */
  x: number;
  y: number;
  /** 气泡半径（像素） */
  r: number;
}
export interface BubbleLabelBox {
  name: string;
  /** 文本盒左上角像素坐标 */
  x: number;
  y: number;
  w: number;
  h: number;
  /** 文本锚点：left=盒左对齐（气泡在左），center=居中，right=盒右对齐（气泡在右） */
  align: "left" | "center" | "right";
  selected: boolean;
  /** false = 与其它标签/气泡冲突而隐藏（悬浮气泡仍可在 tooltip 里看到名字） */
  placed: boolean;
}
export interface BubbleLabelField {
  left: number;
  right: number;
  top: number;
  bottom: number;
}
export interface BubbleLabelObstacle {
  x: number;
  y: number;
  w: number;
  h: number;
}

const BUBBLE_LABEL_FONT = 10;
const BUBBLE_LABEL_HEIGHT = 12;
const BUBBLE_LABEL_FONT_FAMILY =
  '"Inter Variable", Inter, "Noto Sans SC", "PingFang SC", "Microsoft YaHei", sans-serif';

/** 近似文本宽度：CJK ≈ 1em，ASCII/数字 ≈ 0.56em，另加 3px 内边距。 */
function bubbleTextWidth(text: string): number {
  let width = 0;
  for (const ch of text) {
    width += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? BUBBLE_LABEL_FONT : BUBBLE_LABEL_FONT * 0.56;
  }
  return Math.ceil(width + 3);
}

const bubbleBoxesOverlap = (a: BubbleLabelObstacle, b: BubbleLabelObstacle): boolean =>
  a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** 文本盒与气泡圆是否相交（圆按方形盒做最近点距离判断）。 */
function bubbleBoxCircleOverlap(box: BubbleLabelObstacle, cx: number, cy: number, radius: number): boolean {
  const nx = Math.min(Math.max(cx, box.x), box.x + box.w);
  const ny = Math.min(Math.max(cy, box.y), box.y + box.h);
  return (nx - cx) ** 2 + (ny - cy) ** 2 < radius * radius;
}

export function placeBubbleLabels(
  items: BubbleLabelInput[],
  field: BubbleLabelField,
  obstacles: BubbleLabelObstacle[] = [],
  options: { selectedName?: string | null; priority?: number[] } = {},
): BubbleLabelBox[] {
  const selectedName = options.selectedName ?? null;
  const boxes: BubbleLabelBox[] = items.map((it) => ({
    name: it.name,
    x: field.left,
    y: field.top,
    w: bubbleTextWidth(it.name),
    h: BUBBLE_LABEL_HEIGHT,
    align: "center",
    selected: it.name === selectedName,
    placed: false,
  }));
  if (!items.length) return boxes;
  const width = field.right - field.left;
  const height = field.bottom - field.top;
  if (![width, height, field.left, field.top].every(Number.isFinite) || width < 40 || height < 30) return boxes;

  const h = BUBBLE_LABEL_HEIGHT;
  const gap = 4;
  const minX = field.left + 2;
  const maxY = Math.max(field.top + 2, field.bottom - 2 - h);
  const clampX = (x: number, w: number) => Math.min(Math.max(x, minX), Math.max(minX, field.right - 2 - w));
  const placed: BubbleLabelObstacle[] = [];
  const okay = (box: BubbleLabelObstacle, selfIndex: number): boolean => {
    if (box.x < minX - 0.5 || box.x + box.w > field.right - 2) return false;
    // 允许略微越过绘图区上缘（利用 grid 顶部留白），避免 100% 处的标签被画布裁掉。
    if (box.y < field.top - 14 || box.y > maxY) return false;
    if (obstacles.some((o) => bubbleBoxesOverlap(box, o))) return false;
    if (placed.some((p) => bubbleBoxesOverlap(box, p))) return false;
    return !items.some((other, j) => j !== selfIndex && bubbleBoxCircleOverlap(box, other.x, other.y, other.r + 1.5));
  };

  // 重要性优先：调用方给的 priority（选中/涨跌两端/大成交额），其余按 x 从左到右兜底。
  const order: number[] = [];
  const seen = new Set<number>();
  (options.priority ?? []).forEach((i) => {
    if (i >= 0 && i < items.length && !seen.has(i)) {
      seen.add(i);
      order.push(i);
    }
  });
  items
    .map((_, i) => i)
    .sort((a, b) => items[a].x - items[b].x || items[a].y - items[b].y)
    .forEach((i) => {
      if (!seen.has(i)) {
        seen.add(i);
        order.push(i);
      }
    });

  for (const idx of order) {
    const it = items[idx];
    const w = boxes[idx].w;
    const candidates: { x: number; y: number; align: BubbleLabelBox["align"] }[] = [];
    // 上方/下方：先正对气泡，再小幅横移躲开相邻气泡与标签
    for (const dx of [0, -w * 0.36, w * 0.36, -w * 0.72, w * 0.72]) {
      candidates.push({ x: clampX(it.x - w / 2 + dx, w), y: it.y - it.r - gap - h, align: "center" });
      candidates.push({ x: clampX(it.x - w / 2 + dx, w), y: it.y + it.r + gap, align: "center" });
    }
    // 左右贴身
    candidates.push({ x: clampX(it.x + it.r + gap, w), y: it.y - h / 2, align: "left" });
    candidates.push({ x: clampX(it.x - it.r - gap - w, w), y: it.y - h / 2, align: "right" });
    // 再允许上/下多让一行（仍紧邻气泡带）
    for (const dy of [h + 2, 2 * (h + 2)]) {
      candidates.push({ x: clampX(it.x - w / 2, w), y: it.y - it.r - gap - h - dy, align: "center" });
      candidates.push({ x: clampX(it.x - w / 2, w), y: it.y + it.r + gap + dy, align: "center" });
    }
    const hit = candidates.find((c) => okay({ x: c.x, y: c.y, w, h }, idx));
    if (!hit) continue; // 放不下 → 隐藏，悬浮气泡仍可从 tooltip 看到名字
    boxes[idx] = { ...boxes[idx], x: hit.x, y: hit.y, align: hit.align, placed: true };
    placed.push({ x: hit.x, y: hit.y, w, h });
  }
  return boxes;
}

/** 行业气泡：收益 × 广度 × 成交额 × 内部分化 */
export function sectorBubble(p: Palette, sectors: SectorDay[], lang: string, selected?: string | null): EChartsOption {
  const maxAmt = Math.max(...sectors.map((s) => s.amount || 0), 1);

  // 象限色与 regime.ts / metric_contracts 一致：ew_ret <= 0 归左半，
  // ew_ret == 0 且 breadth < 0.5 是"普跌"而不是"结构分化"（W6-05；与 charts6 同口径）。
  const quadColor = (s: SectorDay) => {
    if (s.ew_ret > 0) return s.breadth >= 0.5 ? p.up : p.copper;
    return s.breadth >= 0.5 ? p.muted : p.down;
  };

  const pts = sectors.filter((s) => s.breadth != null && Number.isFinite(s.breadth)).map((s) => {
    const isSel = selected === s.sw_l1;
    return {
      name: s.sw_l1,
      value: [s.ew_ret * 100, s.breadth * 100, s.amount || 0, s.n, s.iqr * 100],
      itemStyle: {
        color: quadColor(s),
        borderColor: isSel ? p.text : "transparent",
        borderWidth: isSel ? 2 : 0,
      },
    };
  });
  const xs = pts.map((p2) => p2.value[0]);
  const xmin = Math.min(...xs, -1);
  const xmax = Math.max(...xs, 1);
  const pad = (xmax - xmin) * 0.1 + 0.25;
  const x0 = +(xmin - pad).toFixed(1);
  const x1 = +(xmax + pad).toFixed(1);

  const quad = (xa: number, xb: number, ya: number, yb: number, color: string) => [
    { xAxis: xa, yAxis: ya, itemStyle: { color }, label: { show: false } },
    { xAxis: xb, yAxis: yb, itemStyle: { color } },
  ];

  // 标签优先级：选中行业 → 涨跌幅两端 → 成交额最大的几只 → 其余按 x 兜底；
  // 密集行情下只画能「就近放下」的标签，隐藏的行业名仍可从悬浮 tooltip 看到。
  const priority: number[] = [];
  const wanted: string[] = [];
  if (selected) wanted.push(selected);
  const byRet = [...pts].sort((a, b) => b.value[0] - a.value[0]);
  [byRet[0], byRet[1], byRet[2], byRet[byRet.length - 1], byRet[byRet.length - 2]].forEach((pt) => {
    if (pt?.name) wanted.push(pt.name);
  });
  [...pts]
    .sort((a, b) => (b.value[2] || 0) - (a.value[2] || 0))
    .slice(0, 6)
    .forEach((pt) => wanted.push(pt.name));
  wanted.forEach((name) => {
    const i = pts.findIndex((pt) => pt.name === name);
    if (i >= 0 && !priority.includes(i)) priority.push(i);
  });

  // 标签层：按当前画布像素尺寸惰性算一次布局（ECharts resize 后 renderItem 会用新尺寸重算）。
  let layoutCache: { key: string; boxes: BubbleLabelBox[] } | null = null;
  const labelBoxes = (api: any): BubbleLabelBox[] => {
    const width = api.getWidth();
    const height = api.getHeight();
    const key = `${Math.round(width)}x${Math.round(height)}`;
    if (layoutCache?.key === key) return layoutCache.boxes;
    let boxes: BubbleLabelBox[] = [];
    if (width >= 40 && height >= 30) {
      const c = (xy: [number, number]) => api.coord(xy) as [number, number];
      const field = {
        left: c([x0, 0])[0],
        right: c([x1, 0])[0],
        top: c([0, 100])[1],
        bottom: c([0, 0])[1],
      };
      const items = pts.map((pt) => {
        const center = api.coord([pt.value[0], pt.value[1]]) as [number, number];
        return {
          name: pt.name,
          x: center[0],
          y: center[1],
          // 与 scatter.symbolSize 同一公式：直径 = 28 × sqrt(amt / maxAmt)
          r: (28 * Math.sqrt((pt.value[2] || 0) / maxAmt)) / 2,
        };
      });
      // 四角象限文字作为障碍，标签不压住它们。
      const obstacles = [
        { x: field.left + 2, y: field.top + 2, w: 66, h: 15 },
        { x: field.right - 56, y: field.top + 2, w: 54, h: 15 },
        { x: field.left + 2, y: field.bottom - 17, w: 66, h: 15 },
        { x: field.right - 76, y: field.bottom - 17, w: 74, h: 15 },
      ];
      boxes = placeBubbleLabels(items, field, obstacles, { selectedName: selected ?? null, priority });
    }
    layoutCache = { key, boxes };
    return boxes;
  };

  return {
    ...baseChart(p),
    grid: { left: 8, right: 18, top: 20, bottom: 24, containLabel: true },
    graphic: [
      { type: "text", left: "7%", top: 26, style: { text: L(lang, "结构分化", "Divergent"), fill: p.faint, fontSize: 11, fontFamily: "JetBrains Mono Variable, monospace" } },
      { type: "text", right: "4%", top: 26, style: { text: L(lang, "普涨", "Broad rally"), fill: p.faint, fontSize: 11, fontFamily: "JetBrains Mono Variable, monospace" } },
      { type: "text", left: "7%", bottom: 44, style: { text: L(lang, "普跌", "Broad selloff"), fill: p.faint, fontSize: 11, fontFamily: "JetBrains Mono Variable, monospace" } },
      { type: "text", right: "4%", bottom: 44, style: { text: L(lang, "集中上涨", "Narrow rally"), fill: p.faint, fontSize: 11, fontFamily: "JetBrains Mono Variable, monospace" } },
    ],
    tooltip: {
      ...baseChart(p).tooltip,
      formatter: (params: unknown) => {
        const q = params as { data: { name: string; value: number[] } };
        const [ret, breadth, amt, n, iqr] = q.data.value;
        return `<div style="min-width:158px">
          <div style="font-weight:600;margin-bottom:6px">${escapeHtml(q.data.name)}</div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "行业收益", "Return")}</span><b style="color:${ret >= 0 ? p.up : p.down}">${ret.toFixed(2)}%</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "上涨占比", "Breadth")}</span><b>${breadth.toFixed(1)}%</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "内部分化", "IQR")}</span><b>${iqr.toFixed(2)}pp</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "成交额", "Turnover")}</span><b>${money(amt, lang)}</b></div>
          <div style="display:flex;justify-content:space-between;gap:14px"><span>${L(lang, "成分股", "Constituents")}</span><b>${n}</b></div>
        </div>`;
      },
    },
    xAxis: {
      type: "value",
      min: x0,
      max: x1,
      ...axisStyle(p),
      axisLabel: { ...axisStyle(p).axisLabel, formatter: "{value}%" },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 100,
      ...axisStyle(p),
      axisLabel: { ...axisStyle(p).axisLabel, formatter: "{value}%" },
    },
    series: [
      {
        type: "scatter",
        data: pts,
        cursor: "pointer",
        // 面积与成交额严格成比例：直径 = 28 × sqrt(amt / maxAmt)，不再加常数项（W6-08），
        // 极小成交额的气泡用透明度而不是加性尺寸放大。
        symbolSize: (val: number[]) => 28 * Math.sqrt((val[2] || 0) / maxAmt),
        itemStyle: { opacity: 0.82, borderColor: p.panel, borderWidth: 1 },
        emphasis: { itemStyle: { opacity: 1, borderColor: p.text, borderWidth: 1 }, scale: 1.12 },
        // 名称交给下方 custom 文字层：31 行业挤成一条带时原生 label 会互相遮挡、贴顶被裁；
        // 自定义层做「就近直标 + 冲突隐藏」，悬浮气泡仍可从 tooltip 看到被隐藏的行业名。
        label: { show: false },
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: p.axis, type: "dashed", width: 1 },
          data: [{ xAxis: 0 }, { yAxis: 50 }],
          label: { show: false },
        },
        markArea: {
          silent: true,
          data: [
            quad(0, x1, 50, 100, `${p.accent}03`),
            quad(0, x1, 0, 50, `${p.copper}03`),
            quad(x0, 0, 50, 100, `${p.muted}02`),
            quad(x0, 0, 0, 50, `${p.down}03`),
          ] as any,
        },
      },
      {
        // 行业名文字层（scatter 不方便做冲突隐藏，故用 custom 层；silent 不影响气泡点击/悬浮）。
        // 只绘制 placeBubbleLabels 判定为「能就近放下」的标签，隐藏的行业名在 tooltip 里可查。
        type: "custom",
        silent: true,
        z: 10,
        animation: false,
        data: pts.map((pt) => ({ name: pt.name, value: pt.value })),
        renderItem: (params: any, api: any) => {
          const spec = labelBoxes(api)[params.dataIndex];
          if (!spec?.placed) return null;
          const anchorX =
            spec.align === "left" ? spec.x : spec.align === "right" ? spec.x + spec.w : spec.x + spec.w / 2;
          return {
            type: "text",
            style: {
              text: spec.name,
              x: anchorX,
              y: spec.y + spec.h / 2,
              align: spec.align,
              verticalAlign: "middle",
              fontSize: BUBBLE_LABEL_FONT,
              fontFamily: BUBBLE_LABEL_FONT_FAMILY,
              fill: spec.selected ? p.text : p.text2,
              fontWeight: spec.selected ? 600 : 400,
              // 与卡片底色同色的描边当作文字光晕，压在象限底色/气泡上仍可读。
              stroke: p.panel,
              lineWidth: 3,
            },
          };
        },
      },
    ] as any,
  };
}

/** 收益分布直方图 */
export function distributionChart(
  p: Palette,
  bins: { b: number; n: number; lo: number; hi: number }[],
  stats: { med: number | null; p25?: number | null; p75?: number | null; n: number },
  lang: string,
): EChartsOption {
  const N = 44;
  const lo = -0.11;
  const hi = 0.11;
  const step = (hi - lo) / N;
  const counts = new Array(N).fill(0) as number[];
  bins.forEach((x) => {
    const i = Math.min(N - 1, Math.max(0, x.b));
    counts[i] += x.n;
  });
  const centers = Array.from({ length: N }, (_, i) => ((lo + (i + 0.5) * step) * 100));
  const omitted = Math.max(0, stats.n - counts.reduce((sum, n) => sum + n, 0));
  const data = counts.map((n, i) => ({
    value: [centers[i], n],
    itemStyle: {
      color: centers[i] >= 0 ? p.up : p.down,
      opacity: 0.78,
      borderRadius: 1.5,
    },
  }));

  return {
    ...baseChart(p),
    grid: { left: 6, right: 10, top: 16, bottom: 38, containLabel: true },
    graphic: [{ type: "text", right: 12, top: 0, style: {
      text: L(lang, `±11%外未绘制 ${omitted} 只`, `${omitted} stocks outside ±11% omitted`),
      fill: p.muted, fontSize: 10,
    } }],
    tooltip: {
      ...baseChart(p).tooltip,
      formatter: (params: unknown) => {
        const q = params as { data: { value: [number, number] } };
        const [c, n] = q.data.value;
        return `<div style="font-family:monospace">${(c - step * 50).toFixed(2)}% – ${(c + step * 50).toFixed(2)}% · ${n} ${lang === "en" ? "stocks" : "只"}</div>`;
      },
    },
    xAxis: {
      type: "value",
      min: -11,
      max: 11,
      splitNumber: 6,
      ...axisStyle(p),
      name: L(lang, "个股收益", "Return"),
      nameLocation: "middle",
      nameGap: 24,
      nameTextStyle: { color: p.muted, fontSize: 11 },
      axisLine: { show: true, lineStyle: { color: p.axis } },
      axisTick: { show: true, lineStyle: { color: p.axis } },
      splitLine: { show: false },
      axisLabel: {
        ...axisStyle(p).axisLabel,
        formatter: "{value}%",
        fontSize: 11.5,
        hideOverlap: true,
        showMinLabel: false,
        showMaxLabel: false,
      },
    },
    yAxis: {
      type: "value",
      ...axisStyle(p),
      axisLine: { show: true, lineStyle: { color: p.axis } },
      axisLabel: { ...axisStyle(p).axisLabel, fontSize: 11 },
      splitLine: { lineStyle: { color: p.grid } },
    },
    series: [
      {
        type: "bar",
        data,
        barWidth: 10,
        markLine: stats.med == null ? undefined : {
          silent: true,
          symbol: "none",
          data: [{ xAxis: +(stats.med * 100).toFixed(2) }],
          lineStyle: { color: p.text2, width: 1, type: "dashed" },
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
