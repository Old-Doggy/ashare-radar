import { useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import type * as echarts from "echarts";
import { api, type SectorDay, type SectorRank } from "../lib/api";
import { useUI } from "../store/ui";
import { paletteFor, prefersReducedMotion } from "../lib/theme";
import { money, pct, ratio, trendClass } from "../lib/format";
import { RANK_WINDOWS, filterNaturalDays, naturalCutoff, windowLabel } from "../lib/ranges";
import { sectorBubble } from "../lib/charts";
import { treemapChart } from "../lib/charts2";
import { monthlyPathChart, rankTrail, rotationPulse, zoomStartPercent } from "../lib/charts3";
import { downloadDataUrl } from "../lib/download";
import EChart, { type EChartHandle } from "../components/EChart";
import { Card } from "../components/Card";
import { MonthlyGrid } from "../components/MonthlyGrid";
import { DataState } from "../components/DataState";
import { Segmented } from "../components/Segmented";
import { RotationPanel, type RotationPanelHandle } from "../components/RotationPanel";
import { RotationDataState } from "../components/RotationDataState";
import { cumulativePath, pickRange } from "../lib/viewMetrics";
import {
  breadthBasisText,
  distributionDomain,
  distributionPercent,
  heatGroups,
  missingHeatCount,
  pickDefaultSector,
  sortSectorBoard,
} from "../lib/rotation";
import { PageHead } from "../components/PageHead";

/** 卡片 05 信息框：20 日收益（小数 → ±x.x%，缺失 —）。 */
const fmtRet20 = (v: number | null): string =>
  v == null ? "—" : `${v > 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;

/** 卡片 05 信息框：较窗口起点的名次变化（正 = 上升；0/缺失单独处理）。 */
const fmtRankDelta = (v: number | null, zh: boolean): string => {
  if (v == null) return "—";
  const unit = zh ? "名" : "places";
  if (v === 0) return `0 ${unit}`;
  return `${v > 0 ? "+" : "−"}${Math.abs(v)} ${unit}`;
};

export default function Sectors() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const zh = lang === "zh";
  const { theme, colorblind } = useUI();
  const p = paletteFor(theme, colorblind);
  const chartRef = useRef<EChartHandle>(null);
  const rotRef = useRef<RotationPanelHandle>(null);
  const [params, setParams] = useSearchParams();
  const sel = params.get("sector");
  const mode: "day" | "rot" = params.get("mode") === "rot" ? "rot" : "day";
  const setMode = (m: "day" | "rot") => {
    const next = new URLSearchParams(params);
    if (m === "rot") next.set("mode", "rot");
    else next.delete("mode");
    setParams(next, { replace: true });
  };
  const setSel = (s: string | null) => {
    const next = new URLSearchParams(params);
    if (s) next.set("sector", s);
    else next.delete("sector");
    setParams(next, { replace: true });
  };

  // 卡片 05 窗口：URL `rw`，默认 6M；非法值回退 6M 并改写 URL（replace，保留 sector/mode/hm/hs 等参数）。
  const rankWinValues = RANK_WINDOWS.map((w) => w.value);
  const rw = pickRange(params.get("rw"), rankWinValues, "6M");
  const win = RANK_WINDOWS.find((w) => w.value === rw) ?? RANK_WINDOWS[0];
  const setRw = (v: string) => {
    const next = new URLSearchParams(params);
    next.set("rw", v);
    setParams(next, { replace: true });
  };
  useEffect(() => {
    const raw = params.get("rw");
    if (raw != null && raw !== rw) {
      const next = new URLSearchParams(params);
      next.set("rw", rw);
      setParams(next, { replace: true });
    }
  }, [params, rw, setParams]);

  const { data: meta, isError: metaError, isPending: metaPending } = useQuery({ queryKey: ["meta"], queryFn: api.meta });
  const d = meta?.last_trade_date;

  const { data: sectors, isError: sectorError, isPending: sectorPending } = useQuery({
    queryKey: ["sectors", d],
    queryFn: () => api.sectors(d as string),
    enabled: !!d,
  });
  const { data: monthly } = useQuery({ queryKey: ["sector-monthly"], queryFn: () => api.sectorMonthly() });
  const { data: rotation } = useQuery({ queryKey: ["rotation"], queryFn: api.rotation });
  const { data: ranks } = useQuery({ queryKey: ["sector-ranks"], queryFn: api.sectorRanks });
  // 轮动模式：滚动强度序列（后端默认最近 250 个交易日），只在轮动模式取数
  const { data: roll, error: rollError, isPending: rollPending } = useQuery({
    queryKey: ["sector-roll", d],
    queryFn: () => api.sectorRoll(),
    enabled: mode === "rot" && !!d,
    retry: false,
  });
  const { data: allStocks } = useQuery({
    queryKey: ["stocks-all", d],
    queryFn: () => api.stocks(d as string),
    enabled: !!d,
  });
  const { data: stocks } = useQuery({
    queryKey: ["stocks", d, sel],
    queryFn: () => api.stocks(d as string, sel || undefined),
    enabled: !!d,
  });

  const rows = sectors ?? [];
  // W8-02：默认选中行业用确定规则（广度→收益→名称），不依赖 API/静态 payload 的行序。
  const selected = pickDefaultSector(rows, sel);
  const selRow = rows.find((r) => r.sw_l1 === selected) as SectorDay | undefined;
  // F6-6：导出前先暂停（exportPng 内部同步 pause rAF），轮动模式下取 LiveChart 当前帧
  const exportPng = () => {
    if (mode === "rot") {
      const frame = rotRef.current?.exportPng(p.bg);
      if (frame) downloadDataUrl(frame.url, `ashare-radar_sector-rotation_${frame.date}.png`);
      return;
    }
    downloadDataUrl(chartRef.current?.getDataURL(p.bg) ?? null, `ashare-radar_sectors_${d ?? ""}.png`);
  };

  const [heatWindow, setHeatWindowState] = useState<12 | 24>(params.get("hm") === "24" ? 24 : 12);
  const [heatScope, setHeatScopeState] = useState<"focus" | "all">(params.get("hs") === "all" ? "all" : "focus");

  const setHeatWindow = (v: 12 | 24) => {
    setHeatWindowState(v);
    const next = new URLSearchParams(params);
    next.set("hm", String(v));
    setParams(next, { replace: true });
  };

  const setHeatScope = (fn: (s: "focus" | "all") => "focus" | "all") => {
    const v = fn(heatScope);
    setHeatScopeState(v);
    const next = new URLSearchParams(params);
    next.set("hs", v);
    setParams(next, { replace: true });
  };

  const heat = useMemo(() => {
    const all = [...new Set((monthly ?? []).map((m) => m.month))].sort();
    const winMonths = all.slice(-heatWindow);
    const winSet = new Set(winMonths);
    const rows = (monthly ?? []).filter((m) => winSet.has(m.month));
    const ret = new Map(rows.map((m) => [`${m.month}|${m.sw_l1}`, m.ew_ret_cum]));
    // W8-07：缺月行业不再被 filter 掉，保留并排到末尾（灰显），行数 = 行业总数。
    const scored = [...new Set(rows.map((m) => m.sw_l1))].map((name) => {
      const monthlyReturns = winMonths.map((mo) => ret.get(`${mo}|${name}`) ?? null);
      const path = cumulativePath(monthlyReturns);
      return { name, score: path[path.length - 1] ?? null, values: monthlyReturns };
    });
    const groups = heatGroups(scored, heatScope);
    return {
      months: winMonths,
      rows: rows.length,
      groups,
      count: groups.flat().length,
      total: scored.length,
      missing: missingHeatCount(scored),
    };
  }, [monthly, heatWindow, heatScope]);
  const heatMax = Math.max(
    ...heat.groups.flat().map((s) => (s.score == null ? 0 : Math.abs(s.score))),
    0.01,
  );

  // W8-03：广度榜与 best/worst 用确定的 tiebreak（广度 → 等权收益 → 名称码位）。
  const board = useMemo(() => sortSectorBoard(rows), [rows]);

  const rotStats = useMemo(() => {
    const list = [...(rotation ?? [])].sort((a, b) => a.trade_date.localeCompare(b.trade_date));
    if (!list.length) return null;
    const latest = list[list.length - 1];
    const last20 = list.slice(-20);
    const avg20 = last20.reduce((a, r) => a + r.rotation_intensity, 0) / Math.max(1, last20.length);
    const pctile = list.filter((r) => r.rotation_intensity <= latest.rotation_intensity).length / list.length;
    return { latest: latest.rotation_intensity, avg20, pctile, days: list.length };
  }, [rotation]);
  const quadCounts = useMemo(() => {
    // W6-05：与 metric_contracts/regime.ts 一致——ew_ret<=0 且 breadth>=50% 才是“结构分化”。
    const broad = rows.filter((r) => r.ew_ret > 0 && r.breadth >= 0.5).length;
    const narrow = rows.filter((r) => r.ew_ret > 0 && r.breadth < 0.5).length;
    const selloff = rows.filter((r) => r.ew_ret <= 0 && r.breadth < 0.5).length;
    const mixed = rows.filter((r) => r.ew_ret <= 0 && r.breadth >= 0.5).length;
    return { broad, narrow, selloff, mixed, over50: rows.filter((r) => r.breadth >= 0.5).length };
  }, [rows]);
  const selStocks = (stocks ?? []).filter((s) => s.sw_l1 === selected).sort((a, b) => b.ret - a.ret);
  const top = selStocks.slice(0, 6);
  const bottom = selStocks.slice(-6).reverse();

  // 卡片 05：排名迁移窗口（自然日截断；日频，不再每 5 个交易日采样）。
  // 契约：lastRankDate = 全量 ranks 按 trade_date 升序的最后一天；winRows 只保留窗口内行。
  const lastRankDate = useMemo(() => {
    const list = [...(ranks ?? [])].sort((a, b) => a.trade_date.localeCompare(b.trade_date));
    return list.length ? list[list.length - 1].trade_date : "";
  }, [ranks]);
  const rankWinRows = useMemo(
    () => filterNaturalDays(ranks ?? [], lastRankDate, win.days),
    [ranks, lastRankDate, win.days],
  );

  // 卡片 05 的图表常驻全量（后端近 1 年）数据：窗口切换不再重建 series（那样会重放
  // 「点先出、线后画、轴与线不同步」的入场动画），而是用 rAF 补间 dataZoom 视窗，
  // 轴/折线/endLabel 一起平滑缩放 —— 动画天然同步。
  const rankDatesAll = useMemo(() => [...new Set((ranks ?? []).map((r) => r.trade_date))].sort(), [ranks]);
  const rankZoomTarget = useMemo(() => {
    const last = lastRankDate || rankDatesAll[rankDatesAll.length - 1] || "";
    return zoomStartPercent(rankDatesAll, naturalCutoff(last, win.days), 2);
  }, [rankDatesAll, lastRankDate, win.days]);
  const rankInstRef = useRef<echarts.ECharts | null>(null);
  const rankZoomPctRef = useRef<number | null>(null);
  const rankZoomCancelRef = useRef<(() => void) | null>(null);
  if (rankZoomPctRef.current == null && rankDatesAll.length > 1) rankZoomPctRef.current = rankZoomTarget;
  const rankChartOption = useMemo(
    () => rankTrail(p, ranks ?? [], lang, selected, rankZoomPctRef.current ?? 0),
    // 故意不依赖 rw：切窗口只动画 dataZoom（不重建 option），避免入场动画重放。
    [p, ranks, lang, selected],
  );
  useEffect(() => {
    const inst = rankInstRef.current;
    if (!inst || inst.isDisposed() || rankDatesAll.length < 2) {
      if (rankDatesAll.length > 1) rankZoomPctRef.current = rankZoomTarget;
      return;
    }
    const from = rankZoomPctRef.current ?? rankZoomTarget;
    if (Math.abs(from - rankZoomTarget) < 0.02) {
      rankZoomPctRef.current = rankZoomTarget;
      return;
    }
    rankZoomCancelRef.current?.();
    if (prefersReducedMotion()) {
      rankZoomPctRef.current = rankZoomTarget;
      inst.dispatchAction({ type: "dataZoom", start: rankZoomTarget, end: 100 });
      return;
    }
    // 360ms cubic-out：窗口越宽→越窄时线会平滑收拢，反向则平滑展开。
    const startedAt = performance.now();
    const duration = 360;
    const easeOutCubic = (t: number) => 1 - (1 - t) ** 3;
    let frame = 0;
    const tick = (now: number) => {
      const k = Math.min(1, (now - startedAt) / duration);
      const pct = from + (rankZoomTarget - from) * easeOutCubic(k);
      rankZoomPctRef.current = pct;
      inst.dispatchAction({ type: "dataZoom", start: pct, end: 100 });
      if (k < 1) frame = requestAnimationFrame(tick);
      else rankZoomCancelRef.current = null;
    };
    frame = requestAnimationFrame(tick);
    rankZoomCancelRef.current = () => cancelAnimationFrame(frame);
  }, [rankZoomTarget, rankDatesAll.length]);
  useEffect(() => () => rankZoomCancelRef.current?.(), []);
  // 信息框 + 下拉：全部从 winRows 计算（最新一天 = 窗口最后交易日）。
  const rankInfo = useMemo(() => {
    const byDate = new Map<string, Map<string, SectorRank>>();
    rankWinRows.forEach((row) => {
      if (!byDate.has(row.trade_date)) byDate.set(row.trade_date, new Map());
      byDate.get(row.trade_date)!.set(row.sw_l1, row);
    });
    const dates = [...byDate.keys()].sort();
    const latestDate = dates[dates.length - 1] ?? "";
    const firstDate = dates[0] ?? "";
    const latest = selected ? byDate.get(latestDate)?.get(selected) : undefined;
    const first = selected ? byDate.get(firstDate)?.get(selected) : undefined;
    const latestRank = latest?.rank20 ?? null;
    const startRank = first?.rank20 ?? null;
    const ret20 =
      latest && typeof latest.ret20 === "number" && Number.isFinite(latest.ret20) ? latest.ret20 : null;
    // 31 个行业按最新排名升序；ranks 为空时返回空数组（select 只留占位，不崩溃）。
    const sectors = latestDate
      ? [...(byDate.get(latestDate)?.values() ?? [])]
          .sort((a, b) => a.rank20 - b.rank20 || a.sw_l1.localeCompare(b.sw_l1, "zh"))
          .map((row) => ({ name: row.sw_l1, rank20: row.rank20 }))
      : [];
    return {
      latestRank,
      ret20,
      // 正 = 排名上升（数字变小）。
      delta: latestRank != null && startRank != null ? startRank - latestRank : null,
      sectors,
    };
  }, [rankWinRows, selected]);

  if (!rows.length) return <DataState error={metaError || sectorError} loading={metaPending || (!!d && sectorPending && !sectorError)} />;

  const best = board[0];
  const worst = board[board.length - 1];
  const upCount = rows.filter((r) => r.ew_ret > 0).length;
  // W8-05：q10–q90 分布条轴域按该行业数据自适应，超出 ±11% 时不再静默截尾。
  const distDom = distributionDomain(selRow?.q10, selRow?.q90);
  const distPos = (v: number | null | undefined) => distributionPercent(v, distDom) ?? 0;
  const distAdaptive = distDom > 0.11 + 1e-9;

  return (
    <div className="flex flex-col gap-3.5">
      <PageHead
        kicker={`${zh ? "行业参与" : "Sectors"} / ${d} · ${rows.length} ${zh ? "个申万一级" : "SW L1"}`}
        title={
          zh
            ? `${best.sw_l1} 上涨家数占比 ${ratio(best.breadth, 0)}（平盘剔除），${worst.sw_l1} 仅 ${ratio(worst.breadth, 0)}`
            : `${best.sw_l1} ${ratio(best.breadth, 0)} advancing (flats excluded) vs ${worst.sw_l1} ${ratio(worst.breadth, 0)}`
        }
        dek={
          zh
            ? `同一天，${rows.length} 个申万一级行业的上涨家数占比（上涨 /（上涨 + 下跌），平盘剔除）从 ${ratio(worst.breadth, 0)} 到 ${ratio(best.breadth, 0)}；可查看收益、成交额、行业内部结构与月度轨迹`
            : `On the same day, sector breadth — advancers / (advancers + decliners), flats excluded — ranges from ${ratio(worst.breadth, 0)} to ${ratio(best.breadth, 0)}; inspect returns, turnover, internal structure and monthly paths`
        }
        chips={
          <>
            <span className="pill">{zh ? "申万一级" : "SW L1"}</span>
            <span className="pill">{zh ? "等权" : "Equal-weight"}</span>
            <span className="pill">{rows.length} {zh ? "个行业" : "sectors"}</span>
          </>
        }
        right={
          <div className="flex items-center gap-4">
            {[
              { k: zh ? "上涨行业" : "Sectors up", v: `${upCount} / ${rows.length}` },
              { k: zh ? "最强广度" : "Broadest", v: `${best.sw_l1} ${ratio(best.breadth, 0)}` },
              { k: zh ? "最弱广度" : "Narrowest", v: `${worst.sw_l1} ${ratio(worst.breadth, 0)}` },
            ].map((s, i) => (
              <div key={s.k} className={i ? "border-l border-[var(--border)] pl-4" : ""}>
                <div className="micro">{s.k}</div>
                <div className="mono mt-1 text-[13px] text-[var(--text)]">{s.v}</div>
              </div>
            ))}
          </div>
        }
      />

      <div className="grid grid-cols-12 gap-3.5">
        <div className="col-span-12 xl:col-span-8">
          <Card
            index="01"
            title={mode === "rot" ? t("rotate.title") : zh ? "收益 × 广度" : "Return × breadth"}
            subtitle={
              mode === "rot"
                ? t("rotate.subtitle")
                : zh
                  ? "横轴 = 行业等权收益 · 纵轴 = 上涨占比 · 气泡 = 成交额 · 四象限：普涨 / 集中 / 普跌 / 分化"
                  : "Bubble = turnover · quadrants at 0% / 50% · click to drill in"
            }
            right={
              <div className="flex flex-wrap items-center justify-end gap-2.5 text-[10.5px] text-[var(--faint)]">
                <Segmented
                  options={[
                    { value: "day", label: t("rotate.modeDay") },
                    { value: "rot", label: t("rotate.modeRot") },
                  ]}
                  value={mode}
                  onChange={setMode}
                />
                {mode === "day"
                  ? [
                      { c: p.up, l: `${zh ? "普涨" : "Broad"} ${quadCounts.broad}` },
                      { c: p.copper, l: `${zh ? "集中" : "Narrow"} ${quadCounts.narrow}` },
                      { c: p.down, l: `${zh ? "普跌" : "Selloff"} ${quadCounts.selloff}` },
                      { c: p.muted, l: `${zh ? "分化" : "Mixed"} ${quadCounts.mixed}` },
                    ].map((q) => (
                      <span key={q.l} className="flex items-center gap-1">
                        <i className="inline-block h-[6px] w-[6px] rounded-full" style={{ background: q.c }} />
                        {q.l}
                      </span>
                    ))
                  : null}
                <button
                  onClick={exportPng}
                  disabled={mode === "rot" && !roll?.length}
                  className="ml-1 h-[27px] rounded border border-[var(--border)] px-2 font-mono text-[11px] text-[var(--faint)] hover:text-[var(--text)]"
                >
                  PNG
                </button>
              </div>
            }
            prov={
              mode === "rot"
                ? t("rotate.hint")
                : zh
                  ? "横轴行业等权收益，纵轴行业内上涨家数占比（平盘剔除），气泡大小按成交额缩放；行业名只标注能无歧义贴住气泡的（正上/正下/正左/正右），未标注的悬浮气泡即可在 tooltip 看到行业名"
                  : "x = EW return, y = breadth (adv/(adv+dec)), bubble size scales with turnover; only labels that can sit unambiguously right next to their bubble are drawn — hover any bubble to read the rest"
            }
            padded={false}
            bodyClass="pt-0"
            footer={
              <div className="provline">
                <span>SOURCE <b>{mode === "rot" ? "mart_sector_roll" : "daily / sw_daily"}</b></span>
                <span>N <b>{mode === "rot" ? `${roll?.length ?? "—"} ${zh ? "行" : "rows"}` : rows.length}</b></span>
                <span>{mode === "rot" ? (zh ? "排名取原始列" : "raw ranks") : zh ? "申万一级" : "SW L1"}</span>
                <a className="r hover:underline" href="#/about">{zh ? "口径说明 →" : "Method →"}</a>
              </div>
            }
          >
            {mode === "day" ? (
              <div className="h-[360px] px-1 pb-1 md:h-[420px] md:px-2">
                <EChart
                  ref={chartRef}
                  option={sectorBubble(p, rows, lang, selected)}
                  onEvents={{
                    click: (params: unknown) => {
                      const name = (params as { data?: { name?: string } })?.data?.name;
                      if (name) setSel(name);
                    },
                  }}
                  ariaLabel={zh ? "行业收益与广度气泡图" : "Sector return vs breadth"}
                />
              </div>
            ) : roll?.length ? (
              <div className="h-[540px] md:h-[610px]">
                <RotationPanel ref={rotRef} rows={roll} p={p} lang={lang} selected={selected} onSelect={setSel} />
              </div>
            ) : (
              <div className="h-[300px]">
                <RotationDataState error={rollError} pending={rollPending} />
              </div>
            )}
          </Card>
        </div>

        <div className="col-span-12 xl:col-span-4">
          <Card
            index="02"
            title={zh ? "行业广度榜" : "Breadth ranking"}
            subtitle={`${breadthBasisText(lang)} · 50% ${zh ? "是分水岭" : "is the divide"} · ${zh ? "点击下钻" : "click to drill"}`}
            right={<span className="pill">{quadCounts.over50}/{rows.length} ≥50%</span>}
            prov={`${breadthBasisText(lang)}；${zh ? "右列为当日等权收益；并列按等权收益 → 名称码位排序" : "right column is EW return; ties broken by EW return then name"}`}
            padded={false}
            bodyClass="pt-0"
            footer={
              <div className="provline">
                <span>SOURCE <b>sw_daily</b></span>
                <span>{zh ? "申万一级" : "SW L1"}</span>
                <span className="r">{zh ? "按广度排序" : "sorted by breadth"}</span>
              </div>
            }
          >
            <div className="flex max-h-[420px] flex-col overflow-y-auto px-2 pb-2">
              <div className="grid grid-cols-[20px_68px_1fr_38px_48px] items-center gap-2 px-2 pb-1 pt-1 text-[10.5px] uppercase tracking-wider text-[var(--faint)]">
                <span>#</span>
                <span>{zh ? "行业" : "Sector"}</span>
                <span className="text-center">0% · 50% · 100%</span>
                <span className="text-right">{zh ? "广度" : "Breadth"}</span>
                <span className="text-right">{zh ? "今日" : "Today"}</span>
              </div>
              {board.map((s, i) => (
                <button
                  key={s.sw_l1}
                  onClick={() => setSel(s.sw_l1)}
                  className={`grid grid-cols-[20px_68px_1fr_38px_48px] items-center gap-2 rounded px-2 py-[5px] text-left transition-colors ${
                    s.sw_l1 === selected ? "bg-[var(--accent)]/10 ring-1 ring-[var(--accent)]/20" : "hover:bg-[var(--surface-2)]"
                  }`}
                >
                  <span className={`mono text-[10.5px] ${i < 3 ? "text-[var(--copper)]" : "text-[var(--faint)]"}`}>
                    {String(i + 1).padStart(2, "0")}
                  </span>
                  <span className={`truncate text-[11.5px] ${s.sw_l1 === selected ? "text-[var(--text)]" : "text-[var(--text-2)]"}`}>
                    {s.sw_l1}
                  </span>
                  <div className="relative h-[5px] rounded-full bg-[var(--surface-2)]">
                    <span className="absolute left-1/2 top-[-2px] z-10 h-[9px] w-px bg-[var(--border-strong)]" />
                    <div
                      className="h-full rounded-full"
                      style={{ width: `${s.breadth * 100}%`, background: s.breadth >= 0.5 ? p.accent : p.muted, opacity: 0.95 }}
                    />
                  </div>
                  <span className="mono text-right text-[11px] text-[var(--muted)]">{ratio(s.breadth, 0)}</span>
                  <span className={`mono text-right text-[11px] ${trendClass(s.ew_ret)}`}>{pct(s.ew_ret)}</span>
                </button>
              ))}
            </div>
          </Card>
        </div>
      </div>

      <Card
        index="03"
        title={zh ? "市场云图 · 成交额 × 今日涨跌" : "Market map · turnover × return"}
        subtitle={zh ? "面积 = 成交额 · 颜色 = 涨跌幅 · 分组 = 申万一级 · 成交额前 30 只 · 点击色块选行业" : "Area = turnover · colour = return · grouped by SW L1 · top 30 by turnover · click a tile to select"}
        right={<div className="flex items-center gap-1.5"><span className="micro">{zh ? "跌" : "Down"}</span><span className="h-[6px] w-20 rounded-full" style={{ background: `linear-gradient(90deg, ${p.down}, #b9a67a, ${p.up})` }} /><span className="micro">{zh ? "涨" : "Up"}</span></div>}
        prov={zh ? "面积 = 成交额；颜色按当日涨跌幅连续映射，低涨幅接近沙色，高涨幅深红，跌幅转绿" : "Area = turnover; colour maps continuously from green through sand to red"}
        padded={false}
        bodyClass="pt-0"
        footer={
          <div className="provline">
            <span>SOURCE <b>daily / daily_basic</b></span>
            <span>{zh ? "流通市值" : "float cap"}</span>
            <span>{zh ? "申万一级" : "SW L1"}</span>
            <span className="r">{zh ? "红涨绿跌" : "red up / green down"}</span>
          </div>
        }
      >
        <div className="h-[380px] px-2 pb-2 md:px-3">
          {allStocks?.length ? (
            <EChart
              option={treemapChart(p, allStocks, lang)}
              onEvents={{
                click: (params: unknown) => {
                  const sector = (params as { data?: { sector?: string } })?.data?.sector;
                  if (sector) setSel(sector);
                },
              }}
              ariaLabel={zh ? "市场热力图" : "Market treemap"}
            />
          ) : (
            <DataState />
          )}
        </div>
      </Card>

      <Card
        index="04"
        title={zh ? "行业月度收益 · 轨迹" : "Monthly return paths"}
        subtitle={
          zh
            ? `近 ${heatWindow} 个月 · ${heatScope === "focus" ? "领涨 / 落后各 6 · 小倍数 · 同一纵轴 · 点击卡片选中" : `${heat.total} 个申万一级行业 · ${heatWindow}M 累计收益排序`}`
            : `Last ${heatWindow} months · ${heatScope === "focus" ? "top / bottom 6 · cumulative paths · click a line" : `all ${heat.total} SW L1 · ranked by ${heatWindow}M cumulative return`}`
        }
        right={
          <div className="flex flex-wrap items-center gap-1.5">
            <div className="flex rounded-md border border-[var(--border)] bg-[var(--surface)] p-0.5">
              {([12, 24] as const).map((v) => (
                <button
                  key={v}
                  onClick={() => setHeatWindow(v)}
                  className={`rounded px-2 py-[3px] font-mono text-[10.5px] transition-colors ${
                    heatWindow === v ? "bg-[var(--accent)] text-white" : "text-[var(--muted)] hover:text-[var(--text)]"
                  }`}
                >
                  {v}M
                </button>
              ))}
            </div>
            <button
              onClick={() => setHeatScope((s) => (s === "focus" ? "all" : "focus"))}
              className="rounded-md border border-[var(--border)] px-2 py-[4px] text-[11px] text-[var(--muted)] transition-colors hover:text-[var(--text)]"
            >
              {heatScope === "focus"
                ? zh
                  ? `重点 ${Math.min(12, heat.total)}`
                  : `Focus ${Math.min(12, heat.total)}`
                : zh
                  ? `全部 ${heat.total}`
                  : `All ${heat.total}`}
            </button>
          </div>
        }
        prov={
          zh
            ? heatScope === "focus"
              ? "每条线 = 该行业区间累计收益（月初归一为 0）；点击线选中行业；缺月行业显示为 —"
              : `横条 = 区间累计收益；按 ${heatWindow}M 累计收益排序；缺月行业保留并灰显为 —`
            : "Each line = compounded monthly return; click a line to select; sectors with missing months stay as —"
        }
        padded={false}
        bodyClass="pt-0"
        footer={
          <div className="provline">
            <span>SOURCE <b>sw_daily</b></span>
            <span>{zh ? "申万一级" : "SW L1"}</span>
            <span>{heat.count} {zh ? "个行业" : "sectors"} · {heat.months.length} {zh ? "个月" : "months"} · {heat.months[0]?.slice(0, 7)} → {heat.months[heat.months.length - 1]?.slice(0, 7)}</span>
            {heat.missing > 0 && (
              <span className="text-[var(--warn)]">{zh ? `缺月行业 ${heat.missing} 个` : `${heat.missing} sectors with missing months`}</span>
            )}
            <span className="r">{heatScope === "focus" ? (zh ? "累计复利" : "compounded") : zh ? `${heatWindow}M 累计` : `${heatWindow}M cumulative`}</span>
          </div>
        }
      >
        <div className="px-3 pb-3">
          {!heat.rows ? (
            <DataState />
          ) : heatScope === "all" ? (
            <div className="space-y-0.5">
              <div className="mb-2 flex items-center justify-between">
                <span className="micro">{zh ? `${heatWindow}M 累计收益排序` : `${heatWindow}M cumulative ranking`}</span>
                <span className="micro text-[var(--faint)]">{zh ? "点击行下钻" : "click to drill"}</span>
              </div>
              {heat.groups[0].map((s) => {
                // W8-07：缺月行业 score=null，保留并灰显为 —（不参与条形长度）
                const score = s.score;
                const w = score == null ? 0 : (Math.abs(score) / heatMax) * 50;
                return (
                  <button
                    key={s.name}
                    onClick={() => setSel(s.name)}
                    className={`grid w-full grid-cols-[68px_1fr_58px] items-center gap-2 rounded px-1 py-[4px] text-left transition-colors ${
                      s.name === selected ? "bg-[var(--accent)]/10" : "hover:bg-[var(--surface-2)]"
                    }`}
                  >
                    <span className={`truncate text-[11px] ${score == null ? "text-[var(--faint)]" : s.name === selected ? "text-[var(--text)]" : "text-[var(--text-2)]"}`}>{s.name}</span>
                    <span className="relative h-[7px] rounded-full bg-[var(--surface-2)]">
                      <span className="absolute inset-y-0 left-1/2 w-px bg-[var(--border-strong)]" />
                      <span
                        className="absolute inset-y-0 rounded-full"
                        style={{
                          width: `${w}%`,
                          left: score == null ? "50%" : score >= 0 ? "50%" : `${50 - w}%`,
                          background: score == null ? p.muted : score >= 0 ? p.up : p.down,
                          opacity: score == null ? 0.3 : 0.82,
                        }}
                      />
                    </span>
                    <span className={`mono text-right text-[11px] ${trendClass(score)}`}>{pct(score)}</span>
                  </button>
                );
              })}
            </div>
          ) : heat.groups.length > 1 ? (
            <MonthlyGrid groups={heat.groups} months={heat.months} p={p} lang={lang} onSelect={setSel} />
          ) : (
            <div className="h-[260px]">
              <EChart
                option={monthlyPathChart(p, heat.months, heat.groups[0], lang)}
                onEvents={{
                  click: (params) => {
                    const name = (params as { seriesName?: string }).seriesName;
                    if (name) setSel(name);
                  },
                }}
                ariaLabel={zh ? "行业累计收益曲线" : "Sector cumulative return paths"}
              />
            </div>
          )}
        </div>
      </Card>

      <div className="grid grid-cols-12 gap-3.5">
        <div className="col-span-12 xl:col-span-7">
          <Card
            index="05"
            title={zh ? "行业排名迁移" : "Rank trail"}
            subtitle={`${windowLabel(win, lang)} · ${zh ? "20 个交易日收益排名（约 1 个自然月）" : "rank20 (20 sessions ≈ 1 month)"} · ${zh ? "越靠上越强" : "higher is stronger"}`}
            right={
              <Segmented
                className="[&_button]:px-1.5 [&_button]:py-[4px] [&_button]:text-[11px]"
                options={RANK_WINDOWS.map((w) => ({ value: w.value, label: zh ? w.zh : w.en }))}
                value={rw}
                onChange={setRw}
              />
            }
            prov={zh ? "只显示当前选中行业；排名 1 = 最强；20 个交易日 ≈ 1 个自然月" : "Only the selected sector; rank 1 = strongest; 20 sessions ≈ 1 natural month"}
            padded={false}
            bodyClass="pt-0"
            footer={
              <div className="provline">
                <span>SOURCE <b>sw_daily · rank20</b>{zh ? "（20 个交易日）" : " (20 sessions)"}</span>
                <a className="r hover:underline" href="#/stocks">{zh ? "查看全部个股 →" : "View all stocks →"}</a>
              </div>
            }
          >
            <div className="flex flex-wrap items-center gap-2 px-3 pb-1">
              <div className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-1 rounded-md border border-[var(--border)] bg-[var(--surface)] px-2.5 py-[5px]">
                <span className="micro">{zh ? "当前行业" : "Sector"}</span>
                <span className="pill" data-testid="rank-current-sector">{selected ?? "—"}</span>
                <span className="flex items-baseline gap-1">
                  <span className="micro">{zh ? "最新排名" : "Latest rank"}</span>
                  <b className="mono text-[11.5px] text-[var(--copper)]" data-testid="rank-current-rank">{rankInfo.latestRank == null ? "—" : `#${rankInfo.latestRank}`}</b>
                </span>
                <span className="flex items-baseline gap-1" title={zh ? "20 个交易日（rank20）收益，约 1 个自然月" : "20-session (rank20) return, ~1 month"}>
                  <span className="micro">{zh ? "近 1 个月收益" : "1-month return"}</span>
                  <b className={`mono text-[11.5px] ${trendClass(rankInfo.ret20)}`} data-testid="rank-current-ret20">{fmtRet20(rankInfo.ret20)}</b>
                </span>
                <span className="flex items-baseline gap-1">
                  <span className="micro">{zh ? "较窗口起点" : "vs window start"}</span>
                  <b className={`mono text-[11.5px] ${trendClass(rankInfo.delta)}`} data-testid="rank-current-delta">{fmtRankDelta(rankInfo.delta, zh)}</b>
                </span>
              </div>
              <label className="flex items-center gap-1.5">
                <span className="micro">{zh ? "行业" : "Sector"}</span>
                <select
                  aria-label={zh ? "选择行业" : "Select sector"}
                  value={selected ?? ""}
                  onChange={(e) => setSel(e.target.value)}
                  className="mono rounded-md border border-[var(--border)] bg-[var(--panel-2)] px-2 py-[5px] text-[12px] text-[var(--text)]"
                >
                  {rankInfo.sectors.length && rankInfo.sectors.some((s) => s.name === selected) ? null : (
                    <option value={selected ?? ""}>{selected ?? "—"}</option>
                  )}
                  {rankInfo.sectors.map((s) => (
                    <option key={s.name} value={s.name}>{`#${s.rank20} ${s.name}`}</option>
                  ))}
                </select>
              </label>
            </div>
            <div className="h-[390px] px-2 pb-2">
              {(ranks?.length ?? 0) > 0 ? (
                <EChart
                  option={rankChartOption}
                  testId="rank-trail"
                  onReady={(inst) => {
                    rankInstRef.current = inst;
                    return () => {
                      if (rankInstRef.current === inst) rankInstRef.current = null;
                    };
                  }}
                  ariaLabel={zh ? "行业排名迁移" : "Sector rank trail"}
                />
              ) : (
                <DataState />
              )}
            </div>
          </Card>
        </div>
        <div className="col-span-12 xl:col-span-5">
          <Card
            index="06"
            title={zh ? "轮动强度" : "Rotation pulse"}
            subtitle={zh ? "月度平均排名变化 · 越高轮动越快" : "Monthly mean rank change · higher = faster rotation"}
            right={<span className="pill">3Y</span>}
            prov={zh ? "每日计算行业近 1 个月（20 个交易日）收益排名的平均绝对变化，再按月平均" : "Daily mean absolute rank change over the past month (20 sessions), averaged by month"}
            padded={false}
            bodyClass="pt-0"
            footer={
              <div className="provline">
                <span>SOURCE <b>sw_daily · rank20</b></span>
                <span>{rotStats ? `${rotStats.days} ${zh ? "个交易日" : "sessions"}` : "—"}</span>
                <span className="r">{zh ? "月度平均" : "monthly avg"}</span>
              </div>
            }
          >
            {rotStats ? (
              <>
                <div className="grid grid-cols-3 gap-2 px-4 pb-1 pt-3">
                  {[
                    { k: zh ? "最新日" : "Latest", v: rotStats.latest.toFixed(2), tone: "text-[var(--copper)]" },
                    { k: zh ? "近 1 个月均值" : "1M avg", v: rotStats.avg20.toFixed(2), tone: "text-[var(--text)]" },
                    { k: zh ? "3Y 分位" : "3Y pct", v: ratio(rotStats.pctile, 0), tone: "text-[var(--text)]" },
                  ].map((s) => (
                    <div key={s.k}>
                      <div className="micro">{s.k}</div>
                      <div className={`mono mt-1.5 text-[21px] leading-none tracking-[-0.03em] ${s.tone}`}>{s.v}</div>
                    </div>
                  ))}
                </div>
                <div className="h-[245px] px-2 pb-1">
                  <EChart option={rotationPulse(p, rotation!, lang)} ariaLabel={zh ? "轮动强度" : "Rotation pulse"} />
                </div>
                <div className="px-4 pb-3 text-[11px] leading-relaxed text-[var(--faint)]">
                  {zh ? "柱越高，行业排名换得越快；最近月份柱为铜色，虚线为 12 个月均值" : "Taller bars mean faster rank changes; latest month bar is copper, dashed = 12-month mean"}
                </div>
              </>
            ) : (
              <DataState />
            )}
          </Card>
        </div>
      </div>

      <div className="grid grid-cols-12 gap-3.5">
        <div className="col-span-12 xl:col-span-4">
          <Card
            index="07"
            title={selected ? `${selected} · ${zh ? "内部结构" : "inside"}` : zh ? "行业内结构" : "Inside"}
            subtitle={
              selRow
                ? `${selRow.n} ${zh ? "只" : "stocks"} · ${zh ? "广度" : "breadth"} ${ratio(selRow.breadth, 0)} · IQR ${(selRow.iqr * 100).toFixed(1)}pp`
                : ""
            }
            prov={
              zh
                ? `q10–q90 为行业内收益分布，竖线为中位数；分布条轴域 ±${(distDom * 100).toFixed(0)}%${distAdaptive ? "（按数据自适应）" : ""}`
                : `q10–q90 distribution, line = median; bar domain ±${(distDom * 100).toFixed(0)}%${distAdaptive ? " (adaptive)" : ""}`
            }
          >
            <div className="grid grid-cols-2 gap-2.5">
              {[
                { k: zh ? "等权收益" : "Equal-weight", v: pct(selRow?.ew_ret ?? null), tone: trendClass(selRow?.ew_ret) },
                { k: zh ? "行业流通市值加权" : "Sector float-cap weight", v: pct(selRow?.cw_ret ?? null), tone: trendClass(selRow?.cw_ret) },
                { k: zh ? "成交额" : "Turnover", v: money(selRow?.amount ?? null) },
                { k: zh ? "涨停家数" : "Limit-ups", v: `${selRow?.limit_up_n ?? "—"}` },
              ].map((s) => (
                <div key={s.k}>
                  <div className="micro">{s.k}</div>
                  <div className={`mono mt-1 text-[14px] ${s.tone || "text-[var(--text)]"}`}>{s.v}</div>
                </div>
              ))}
            </div>

            {selRow ? (
              <div className="mt-3">
                <div className="flex items-center justify-between font-mono text-[10.5px] text-[var(--faint)]">
                  <span>q10 {pct(selRow.q10 ?? null)}</span>
                  <span>{zh ? "行业内分布" : "inside distribution"}</span>
                  <span>q90 {pct(selRow.q90 ?? null)}</span>
                </div>
                {/* W8-05：轴域随 q10/q90 自适应（默认 ±11%），条形不再静默截尾 */}
                <div className="relative mt-1.5 h-[6px] rounded-full bg-[var(--surface-2)]">
                  <div
                    className="absolute inset-y-0 rounded-full bg-[var(--accent)]/25"
                    style={{
                      left: `${distPos(selRow.q10)}%`,
                      width: `${Math.max(0, distPos(selRow.q90) - distPos(selRow.q10))}%`,
                    }}
                  />
                  <div
                    className="absolute inset-y-0 rounded-full bg-[var(--accent)]/60"
                    style={{
                      left: `${distPos(selRow.q25)}%`,
                      width: `${Math.max(0, distPos(selRow.q75) - distPos(selRow.q25))}%`,
                    }}
                  />
                  <div className="absolute -top-[2px] h-[10px] w-[2px] rounded bg-[var(--text)]" style={{ left: `${Math.min(99, distPos(selRow.med_ret))}%` }} />
                </div>
                {distAdaptive && (
                  <div className="mt-1 font-mono text-[9.5px] text-[var(--warn)]">
                    {zh ? `分布条轴域 ±${(distDom * 100).toFixed(0)}%（超出 ±11%，按数据自适应）` : `bar domain ±${(distDom * 100).toFixed(0)}% (outside ±11%, adaptive)`}
                  </div>
                )}
              </div>
            ) : null}

            {selRow ? (
              <div className="mono mt-3 text-[11px] leading-relaxed text-[var(--muted)]">
                {zh ? "等权 − 流通市值加权" : "EW − float-cap"} {((selRow.ew_ret - selRow.cw_ret) * 100).toFixed(2)}pp · IQR {(selRow.iqr * 100).toFixed(2)}pp
              </div>
            ) : null}
          </Card>
        </div>

        <div className="col-span-12 xl:col-span-4">
          <Card index="08" title={zh ? "行业内领涨" : "Leaders"} padded={false} bodyClass="pt-0">
            <div className="flex flex-col px-3 pb-2">
              {top.map((s) => (
                <div key={s.ts_code} className="grid grid-cols-[1fr_70px_48px] items-center gap-2 border-b border-[var(--border)] px-1 py-[7px] last:border-0">
                  <div className="min-w-0">
                    <div className="truncate text-[11.5px] text-[var(--text)]">{s.name}</div>
                    <div className="mono text-[10.5px] text-[var(--faint)]">{s.ts_code}</div>
                  </div>
                  <div className="mono text-right text-[10.5px] text-[var(--muted)]">{money(s.amount)}</div>
                  <div className={`mono text-right text-[11px] ${trendClass(s.ret)}`}>{pct(s.ret)}</div>
                </div>
              ))}
            </div>
          </Card>
        </div>

        <div className="col-span-12 xl:col-span-4">
          <Card index="09" title={zh ? "行业内领跌" : "Laggards"} padded={false} bodyClass="pt-0">
            <div className="flex flex-col px-3 pb-2">
              {bottom.map((s) => (
                <div key={s.ts_code} className="grid grid-cols-[1fr_70px_48px] items-center gap-2 border-b border-[var(--border)] px-1 py-[7px] last:border-0">
                  <div className="min-w-0">
                    <div className="truncate text-[11.5px] text-[var(--text)]">{s.name}</div>
                    <div className="mono text-[10.5px] text-[var(--faint)]">{s.ts_code}</div>
                  </div>
                  <div className="mono text-right text-[10.5px] text-[var(--muted)]">{money(s.amount)}</div>
                  <div className={`mono text-right text-[11px] ${trendClass(s.ret)}`}>{pct(s.ret)}</div>
                </div>
              ))}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
