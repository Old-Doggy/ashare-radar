import { useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { api, type MarketDay } from "../lib/api";
import { useUI } from "../store/ui";
import { paletteFor } from "../lib/theme";
import { money, pct, ratio, trendClass } from "../lib/format";
import { regimeScatter, regimeColor, regimeLegendGradient } from "../lib/charts2";
import { regimeLabel, regimeOf, similarDateLabel, type RegimeKey } from "../lib/regime";
import { DataState } from "../components/DataState";
import EChart from "../components/EChart";
import { Card, MicroLabel } from "../components/Card";
import { PageHead } from "../components/PageHead";
import { Segmented } from "../components/Segmented";
import { pickRange } from "../lib/viewMetrics";
import { REGIME_WINDOWS, filterNaturalDays, windowLabel } from "../lib/ranges";

/**
 * 图1 区间：自然日语义（30/90/180/365/730），按「最后交易日 − N 个自然日」截取（§3.1/§3.2）；
 * 指标内部（30 个交易日轨迹等）仍按交易日定义，文案见「30 个交易日」。
 */
type RangeKey = "1M" | "3M" | "6M" | "1Y" | "2Y";
const RANGE_KEYS = REGIME_WINDOWS.map((w) => w.value) as RangeKey[];
const DEFAULT_RANGE: RangeKey = "1Y";

const KEYS: RegimeKey[] = ["broad_up", "concentrated_up", "mixed", "broad_down", "unknown"];

function std(xs: number[]) {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const v = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / xs.length) || 1;
  return { m, v };
}

export default function Regime() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language;
  const zh = lang === "zh";
  const { theme, colorblind } = useUI();
  const p = paletteFor(theme, colorblind);
  const [params, setParams] = useSearchParams();
  const rawRange = params.get("range");
  // 非法 range 回退默认区间并修正 URL（W7-11）；旧的 ?range=3Y / ALL 同样回退到 1Y
  const range = pickRange<RangeKey>(rawRange, RANGE_KEYS, DEFAULT_RANGE);
  useEffect(() => {
    if (rawRange != null && rawRange !== range) {
      const next = new URLSearchParams(params);
      next.set("range", range);
      setParams(next, { replace: true });
    }
  }, [rawRange, range, params, setParams]);
  const setRange = (r: RangeKey) => {
    const p = new URLSearchParams(params);
    p.set("range", r);
    setParams(p, { replace: true });
  };
  const [sel, setSel] = useState<string | null>(null);

  const { data, isError, isPending } = useQuery({ queryKey: ["market-all"], queryFn: () => api.marketSeries() });
  const all = data ?? [];
  const opt = REGIME_WINDOWS.find((w) => w.value === range) ?? REGIME_WINDOWS[3];
  // 自然日窗口：保留 trade_date >= 最后交易日 − N 个自然日的行；窗口内不足 2 个点时回退最后 2 行
  const rows = useMemo(() => filterNaturalDays(all, all[all.length - 1]?.trade_date ?? "", opt.days), [all, range]);

  const selected = sel ?? rows[rows.length - 1]?.trade_date ?? null;
  const selRow = rows.find((r) => r.trade_date === selected);

  const counts = useMemo(() => {
    const c: Record<string, number> = {};
    KEYS.forEach((k) => (c[k] = 0));
    rows.forEach((r) => (c[regimeOf(r)] += 1));
    return c;
  }, [rows]);

  const regimeStats = useMemo(() => {
    const runs: Record<string, number[]> = { broad_up: [], concentrated_up: [], mixed: [], broad_down: [], unknown: [] };
    let cur: string | null = null;
    let len = 0;
    rows.forEach((r) => {
      const k = regimeOf(r);
      if (k === cur) len++;
      else {
        if (cur) runs[cur].push(len);
        cur = k;
        len = 1;
      }
    });
    if (cur) runs[cur].push(len);
    const agg = new Map(KEYS.map((k) => [k, { n: 0, s5: 0, c5: 0, s20: 0, c20: 0 }]));
    rows.forEach((r, i) => {
      const a = agg.get(regimeOf(r))!;
      a.n++;
      const f5 = rows.slice(i + 1, i + 6);
      if (f5.length === 5) {
        a.s5 += f5.reduce((x, y) => x * (1 + y.ew_ret), 1) - 1;
        a.c5++;
      }
      const f20 = rows.slice(i + 1, i + 21);
      if (f20.length === 20) {
        a.s20 += f20.reduce((x, y) => x * (1 + y.ew_ret), 1) - 1;
        a.c20++;
      }
    });
    return KEYS.map((k) => {
      const ds = runs[k];
      const a = agg.get(k)!;
      return {
        k,
        // 该状态在区间内从未出现时"平均持续"应为未知而不是 0 天（W7-09）
        avgDur: ds.length ? ds.reduce((x, y) => x + y, 0) / ds.length : null,
        fwd5: a.c5 ? a.s5 / a.c5 : null,
        fwd20: a.c20 ? a.s20 / a.c20 : null,
      };
    });
  }, [rows]);

  const similar = useMemo(() => {
    const complete = (r: MarketDay) => [r.ew_ret, r.breadth, r.csd, r.top10_share].every((v) => v != null && Number.isFinite(v));
    const comparable = rows.filter(complete);
    if (!selRow || !complete(selRow) || comparable.length < 30) return [] as { r: MarketDay; d: number }[];
    const ew = std(comparable.map((r) => r.ew_ret));
    const br = std(comparable.map((r) => r.breadth));
    const cs = std(comparable.map((r) => r.csd));
    const tp = std(comparable.map((r) => r.top10_share));
    const z = (v: number, s: { m: number; v: number }) => (v - s.m) / s.v;
    return comparable
      .filter((r) => r.trade_date !== selRow.trade_date)
      .map((r) => {
        const d = Math.sqrt(
          (z(r.ew_ret, ew) - z(selRow.ew_ret, ew)) ** 2 +
            (z(r.breadth, br) - z(selRow.breadth, br)) ** 2 +
            (z(r.csd, cs) - z(selRow.csd, cs)) ** 2 +
            (z(r.top10_share, tp) - z(selRow.top10_share, tp)) ** 2,
        );
        return { r, d };
      })
      .sort((a, b) => a.d - b.d)
      .slice(0, 7);
  }, [rows, selRow]);

  if (!rows.length) return <DataState error={isError} loading={isPending} />;

  const total = rows.length;

  return (
    <div className="flex flex-col gap-4">
      <PageHead
        kicker={`${zh ? "市场状态" : "Market state"} / ${rows[0].trade_date} → ${rows[rows.length - 1].trade_date} · ${windowLabel(opt, lang)}`}
        title={zh ? "收益 × 广度：状态云" : "Return × breadth: state cloud"}
        dek={
          zh
            ? "颜色随等权收益连续渐变：跌 → 沙 → 涨；横轴 0%、纵轴 50% 分四象限，点大小 = 成交额，虚线 = 最近 30 个交易日"
            : "continuous down → sand → up by EW return; split at 0% / 50%, size = turnover, dashed = last 30 sessions"
        }
        chips={
          <>
            <span className="pill">{zh ? "颜色 = 等权收益" : "Colour = EW return"}</span>
            <span className="pill">{zh ? "大小 = 成交额" : "Size = turnover"}</span>
            <span className="pill">{zh ? "虚线 = 最近 30 个交易日" : "Trail = last 30 sessions"}</span>
          </>
        }
        right={
          // 窄屏（390px）放得下 5 个区间；万一溢出也只横向滚动按钮条，不撑破页面
          <div className="max-w-full overflow-x-auto">
            <Segmented
              options={REGIME_WINDOWS.map((w) => ({ value: w.value as RangeKey, label: windowLabel(w, lang) }))}
              value={range}
              onChange={setRange}
            />
          </div>
        }
      />

      <div className="grid grid-cols-12 gap-4">
        <div className="col-span-12 flex flex-col gap-4 xl:col-span-9">
          <Card
            index="01"
            prov={zh ? "散点 = 交易日；颜色 = 等权收益连续渐变，大小 = 成交额，虚线 = 最近 30 个交易日轨迹" : "Each dot = a session; colour = EW return, size = turnover, dashed = 30-session trail"}
            title={t("regime.scatter")}
            subtitle={
              lang === "en"
                ? "Each dot is a trading day · size = turnover · dashed line = last 30 sessions"
                : "每个点是一个交易日 · 大小 = 成交额 · 虚线 = 最近 30 个交易日轨迹"
            }
            right={
              <div className="flex items-center gap-2.5">
                <div className="hidden items-center gap-1.5 md:flex">
                  <span className="micro">{zh ? "跌" : "down"}</span>
                  {/* 图例渐变与散点 tone 同一曲线采样，0% 处为沙色（W6-14） */}
                  <span className="h-[6px] w-20 rounded-full" style={{ background: regimeLegendGradient(p) }} />
                  <span className="micro">{zh ? "涨" : "up"}</span>
                </div>
                {selRow && (
                  <div className="flex items-center gap-2">
                    <span className="mono text-[12px] text-[var(--text-2)]">{selRow.trade_date}</span>
                    <span className="pill h-[24px] px-2 text-[11px]">{regimeLabel(regimeOf(selRow), lang)}</span>
                  </div>
                )}
              </div>
            }
            padded={false}
            bodyClass="pt-0"
          >
            <div className="h-[500px] px-1 pb-1 md:h-[520px]">
              <EChart
                option={regimeScatter(p, rows, selected, lang)}
                testId="regime-scatter"
                ariaLabel={zh ? "收益与广度的状态散点图，含四象限与近 30 个交易日轨迹" : "Return vs breadth regime scatter with quadrants and the last 30-session trail"}
                onEvents={{
                  click: (params: unknown) => {
                    const d = (params as { data?: { trade_date?: string } })?.data?.trade_date;
                    if (d) setSel(d);
                  },
                }}
              />
            </div>
          </Card>

          {/* 选中日明细：放进左栏、紧贴散点卡下方，填补左右两栏的高度差（原来放在整页底部，左栏留下大片空白） */}
          {selRow && (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
              {[
                { k: t("metric.ew"), v: pct(selRow.ew_ret), tone: selRow.ew_ret >= 0 ? "up" : "down" },
                { k: t("metric.breadth"), v: ratio(selRow.breadth, 0) },
                { k: t("metric.csd"), v: `${(selRow.csd * 100).toFixed(2)}pp` },
                { k: t("metric.top10"), v: ratio(selRow.top10_share, 0) },
                {
                  k: `${t("metric.limitUp")} / ${t("metric.limitDown")}`,
                  // 用价格口径（收盘价 vs stk_limit 涨跌停价，含 ST），与「今日盘面」一致；
                  // 官方名单口径 limit_*_list_n 依赖 Tushare limit_list_d，无权限日期为空。
                  v: `${selRow.limit_up_n ?? "—"} / ${selRow.limit_down_n ?? "—"}`,
                  hint: zh ? "价格口径：收盘价 ≥ 涨停价 × 0.999 / ≤ 跌停价 × 1.001，含 ST" : "Price caliber: close ≥ up-limit × 0.999 / ≤ down-limit × 1.001, ST included",
                },
                { k: t("metric.amount"), v: money(selRow.amount) },
              ].map((s) => (
                <div
                  key={s.k}
                  title={s.hint}
                  className="card flex items-center justify-between gap-3 px-4 py-2.5"
                >
                  <MicroLabel>{s.k}</MicroLabel>
                  <div className={`mono text-[16px] font-semibold ${s.tone === "up" ? "up" : s.tone === "down" ? "down" : ""}`}>{s.v}</div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="col-span-12 flex flex-col gap-4 xl:col-span-3">
          <Card index="02" title={t("regime.stats")} subtitle={lang === "en" ? `${total} sessions in range` : `区间共 ${total} 个交易日`}>
            <div className="flex flex-col gap-3">
              {KEYS.map((k) => {
                const n = counts[k];
                const share = total ? n / total : 0;
                return (
                  <div key={k}>
                    <div className="flex items-center justify-between">
                      <span className="flex items-center gap-2 text-[12.5px] text-[var(--text-2)]">
                        <span className="h-[7px] w-[7px] rounded-full" style={{ background: regimeColor(k, p) }} />
                        {regimeLabel(k, lang)}
                      </span>
                      <span className="mono text-[12.5px] text-[var(--text)]">
                        {n}
                        {/* 份额保留 1 位小数，避免逐项 0 位取整合计 101%（W7-09） */}
                        <span className="ml-1 text-[11px] text-[var(--muted)]">{ratio(share, 1)}</span>
                      </span>
                    </div>
                    <div className="mt-1.5 h-[3px] w-full rounded-full bg-[var(--panel-3)]">
                      <div className="h-full rounded-full" style={{ width: `${share * 100}%`, background: regimeColor(k, p), opacity: 0.75 }} />
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="mt-4 border-t border-[var(--border)] pt-3">
              <div className="grid grid-cols-[1fr_42px_50px_54px] text-[11px] uppercase tracking-wider text-[var(--faint)]">
                <span>{lang === "en" ? "Regime" : "状态"}</span>
                <span className="text-right" title={lang === "en" ? "average duration in sessions" : "平均持续（交易日）"}>
                  {lang === "en" ? "dur" : "持续"}
                </span>
                <span className="text-right" title={lang === "en" ? "forward return, next 5 sessions (~1 week)" : "后 5 个交易日（约 1 周）收益"}>
                  {lang === "en" ? "fwd1w" : "后1周"}
                </span>
                <span className="text-right" title={lang === "en" ? "forward return, next 20 sessions (~1 month)" : "后 20 个交易日（约 1 个月）收益"}>
                  {lang === "en" ? "fwd1m" : "后1月"}
                </span>
              </div>
              {regimeStats.map((s) => (
                <div key={s.k} className="grid grid-cols-[1fr_42px_50px_54px] items-center py-[3px] text-[11.5px]">
                  <span className="flex items-center gap-1.5 text-[var(--text-2)]">
                    <span className="h-[5px] w-[5px] rounded-full" style={{ background: regimeColor(s.k, p) }} />
                    {regimeLabel(s.k, lang)}
                  </span>
                  <span className="mono text-right text-[var(--muted)]" title={s.avgDur == null ? undefined : (lang === "en" ? `${s.avgDur.toFixed(1)} sessions` : `${s.avgDur.toFixed(1)} 个交易日`)}>
                    {s.avgDur == null ? "—" : `${s.avgDur.toFixed(1)}d`}
                  </span>
                  <span className={`mono text-right ${trendClass(s.fwd5)}`}>{s.fwd5 == null ? "—" : pct(s.fwd5)}</span>
                  <span className={`mono text-right ${trendClass(s.fwd20)}`}>{s.fwd20 == null ? "—" : pct(s.fwd20)}</span>
                </div>
              ))}

            </div>
          </Card>

          <Card
            index="03"
            title={t("regime.similar")}
            subtitle={
              lang === "en"
                ? "Nearest sessions in (return, breadth, dispersion, concentration)"
                : "按收益、广度、分化度、集中度的标准化距离"
            }
            padded={false}
            bodyClass="pt-0"
          >
            <div className="flex flex-col px-3 pb-2">
              {similar.map(({ r, d }) => (
                <button
                  key={r.trade_date}
                  onClick={() => setSel(r.trade_date)}
                  className="flex items-center gap-2 rounded-md px-2 py-[7px] text-left transition-colors hover:bg-[var(--panel-2)]"
                >
                  {/* 显示年份，避免跨年后两条相同的 "11/26"（W7-08） */}
                  <span className="mono w-[74px] text-[11.5px] text-[var(--text-2)]">{similarDateLabel(r.trade_date)}</span>
                  <span className={`mono w-[46px] text-[11.5px] ${r.ew_ret >= 0 ? "up" : "down"}`}>{pct(r.ew_ret)}</span>
                  <span className="mono w-[38px] text-[11.5px] text-[var(--muted)]">{ratio(r.breadth, 0)}</span>
                  <span className="ml-auto mono text-[11px] text-[var(--faint)]">d={d.toFixed(2)}</span>
                </button>
              ))}
              {!similar.length && <div className="py-6 text-center text-[12px] text-[var(--muted)]">—</div>}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
