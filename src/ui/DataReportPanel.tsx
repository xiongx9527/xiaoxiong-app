/**
 * 数据报表展示（仿 app-product 的 media.report）：
 * 由系统工具 show_data_report 触发，渲染在光球下方（非右侧浮层）。
 * 支持 chart（柱状/折线）、table（明细表）、image（图片）三种块，
 * 带图表类型切换 / 明细表切换 / 全屏 / 关闭。
 */
import React, { useRef, useState } from 'react';
import { Image, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View, useWindowDimensions } from 'react-native';
import { BarChart } from 'react-native-chart-kit';
import Svg, { Circle, G, Line, Polyline, Text as SvgText } from 'react-native-svg';
import type { DataReportPayload, ReportBlock, DataReportChartType } from '../core/voice/types';
import {
  inferAxes, isNumericValue, isNumericColumn, niceScale, sortRows,
  type ChartRow, type SortDir,
} from '../core/report/chartModel';
import { t } from '../core/i18n';
import { useTheme } from './theme';

interface Props {
  payload: DataReportPayload;
  onClose: () => void;
}

const CHART_COLORS = ['4f8cff', '9be8cd', 'ffb454', 'ff6b9d'];

/** #hex → rgba()（chart-kit 的 color 回调需要 rgba） */
function hexToRgba(hex: string, opacity: number): string {
  const h = hex.replace('#', '');
  const r = parseInt(h.slice(0, 2), 16), g = parseInt(h.slice(2, 4), 16), b = parseInt(h.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${opacity})`;
}

function toNumber(v: string | number | undefined): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const n = Number(v.replace(/,/g, '').trim());
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

/** 真实数据最大值 + 整洁刻度（数量轴） */
function rawMaxOf(rows: ChartRow[], keys: string[]): number {
  let max = 0;
  for (const key of keys) {
    for (const r of rows) {
      const n = toNumber(r[key]);
      if (n > max) max = n;
    }
  }
  return max;
}

/** 柱顶/条尾数值：去千分位、去多余小数尾零 */
function formatValue(v: string | number | undefined): string {
  const s = String(v ?? '');
  const n = Number(s.replace(/,/g, '').trim());
  if (!Number.isFinite(n)) return s;
  return String(Number(n.toFixed(2)));
}

/**
 * 横向条形图（自绘，仿 app-product）：左侧分类标签 + 横向条 + 条尾数值，底部数量轴。
 * chart-kit 只有竖向 BarChart，bar 类型必须自绘才能和 column 区分开。
 */
function HorizontalBarView({
  axes, rows, width, height, accentRgb,
}: {
  axes: { xKey: string; yKeys: string[] };
  rows: ChartRow[];
  width: number;
  height: number;
  accentRgb: string;
}) {
  const { tokens: c } = useTheme();
  const scale = niceScale(rawMaxOf(rows, axes.yKeys));
  const labelW = Math.min(90, width * 0.28);
  const valueW = 42;
  const trackW = Math.max(60, width - labelW - valueW - 12);
  const rowH = Math.max(22, Math.min(38, (height - 24) / Math.max(1, rows.length)));
  const barH = axes.yKeys.length > 1 ? 8 : Math.min(16, rowH - 8);
  const ticks: number[] = [];
  for (let v = scale.max; v >= 0; v -= scale.step) ticks.push(v);

  return (
    <View style={{ width }}>
      {rows.map((r, ri) => (
        <View key={ri} style={{ flexDirection: 'row', alignItems: 'center', height: rowH }}>
          <Text style={{ width: labelW, color: c.text, fontSize: 12, textAlign: 'right' }} numberOfLines={1}>
            {String(r[axes.xKey] ?? '')}
          </Text>
          <View style={{ width: trackW, marginHorizontal: 6 }}>
            {axes.yKeys.map((key, si) => {
              const pct = Math.max(2, Math.min(100, (toNumber(r[key]) / scale.max) * 100));
              const hex = si === 0 ? accentRgb : CHART_COLORS[si % CHART_COLORS.length];
              return (
                <View
                  key={key}
                  style={{
                    width: `${pct}%`, height: barH, borderRadius: 3,
                    backgroundColor: hexToRgba(hex, si === 0 ? 1 : 0.85), marginVertical: 1,
                  }}
                />
              );
            })}
          </View>
          <Text style={{ width: valueW, color: c.text, fontSize: 12, textAlign: 'right' }}>
            {formatValue(r[axes.yKeys[0]])}
          </Text>
        </View>
      ))}
      {/* 数量轴：0 → max */}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between', marginLeft: labelW + 6, width: trackW, marginTop: 2 }}>
        {[...ticks].reverse().map((tick, i) => (
          <Text key={i} style={{ color: c.textDim, fontSize: 11 }}>{tick}</Text>
        ))}
      </View>
    </View>
  );
}

/**
 * 折线图（SVG 自绘，仿 app-product canvas）：统一像素坐标，线宽 3 + 白色实心点描边，
 * 比 chart-kit 默认折线更清晰，x 标签过多时隔行显示、过长截断。
 */
function LineChartSvg({
  axes, rows, width, height, accentRgb,
}: {
  axes: { xKey: string; yKeys: string[] };
  rows: ChartRow[];
  width: number;
  height: number;
  accentRgb: string;
}) {
  const { tokens: c } = useTheme();
  const scale = niceScale(rawMaxOf(rows, axes.yKeys));
  const padL = 34, padR = 12, padT = 12, padB = 28;
  const plotW = Math.max(20, width - padL - padR);
  const plotH = Math.max(20, height - padT - padB);
  const n = rows.length;
  const xAt = (i: number) => (n <= 1 ? padL + plotW / 2 : padL + (plotW * i) / (n - 1));
  const yAt = (v: number) => padT + plotH - (Math.max(0, v) / scale.max) * plotH;
  const ticks: number[] = [];
  for (let v = scale.max; v >= 0; v -= scale.step) ticks.push(v);
  const labelStep = n > 8 ? Math.ceil(n / 8) : 1;

  return (
    <Svg width={width} height={height}>
      {ticks.map((tick, i) => {
        const y = padT + (plotH * i) / Math.max(1, ticks.length - 1);
        return (
          <G key={i}>
            <Line x1={padL} y1={y} x2={width - padR} y2={y} stroke={c.cardBorder} strokeWidth={1} />
            <SvgText x={padL - 5} y={y + 4} fill="#ffffff" fontSize={12} textAnchor="end">{tick}</SvgText>
          </G>
        );
      })}
      {axes.yKeys.map((key, si) => {
        const hex = si === 0 ? accentRgb : CHART_COLORS[si % CHART_COLORS.length];
        const points = rows.map((r, i) => `${xAt(i)},${yAt(toNumber(r[key]))}`).join(' ');
        return (
          <G key={key}>
            <Polyline points={points} fill="none" stroke={hex} strokeWidth={3} strokeLinejoin="round" strokeLinecap="round" />
            {rows.map((r, i) => (
              <Circle key={i} cx={xAt(i)} cy={yAt(toNumber(r[key]))} r={4.5} fill="#ffffff" stroke={hex} strokeWidth={2.5} />
            ))}
          </G>
        );
      })}
      {rows.map((r, i) => {
        if (i % labelStep !== 0 && i !== n - 1) return null;
        const label = String(r[axes.xKey] ?? '');
        const short = label.length > 5 ? `${label.slice(0, 4)}…` : label;
        return (
          <SvgText key={i} x={xAt(i)} y={height - 8} fill="#ffffff" fontSize={12} textAnchor="middle">{short}</SvgText>
        );
      })}
    </Svg>
  );
}

/** 单个图表块：column 竖向柱(chart-kit) / bar 横向条(自绘) / line 折线(SVG 自绘) */
function ChartBlockView({
  block, chartType, width, height, accentRgb,
}: {
  block: Extract<ReportBlock, { type: 'chart' }>;
  chartType: DataReportChartType;
  width: number;
  height: number;
  accentRgb: string;
}) {
  const { tokens: c } = useTheme();
  const axes = inferAxes(block.columns, block.rows);
  if (!axes) return <Text style={[styles.noChart, { color: c.textDim }]}>{t('card.reportNoChart')}</Text>;
  const rows = block.rows as ChartRow[];

  if (chartType === 'bar') {
    return <HorizontalBarView axes={axes} rows={rows} width={width} height={height} accentRgb={accentRgb} />;
  }
  if (chartType === 'line') {
    return <LineChartSvg axes={axes} rows={rows} width={width} height={height} accentRgb={accentRgb} />;
  }

  // column：chart-kit 竖向柱
  const labels = rows.map(r => String(r[axes.xKey] ?? ''));
  const series = axes.yKeys.map((key, i) => {
    const hex = i === 0 ? accentRgb : CHART_COLORS[i % CHART_COLORS.length];
    return {
      data: rows.map(r => toNumber(r[key])),
      color: (opacity = 1) => hexToRgba(hex, opacity),
      strokeWidth: 2,
    };
  });
  const chartConfig = {
    backgroundColor: c.bg,
    backgroundGradientFrom: c.bg,
    backgroundGradientTo: c.bg,
    decimalPlaces: 0,
    color: (opacity = 1) => `rgba(${accentRgb},${opacity})`,
    labelColor: (_opacity = 1) => '#ffffff',
    propsForLabels: { fontSize: 14, fill: '#ffffff', fontWeight: '600' },
    propsForHorizontalLabels: { fontSize: 14, fill: '#ffffff', fontWeight: '600' },
    propsForVerticalLabels: { fontSize: 14, fill: '#ffffff', fontWeight: '600' },
    propsForBackgroundLines: { stroke: c.cardBorder },
    fillShadowGradient: `rgba(${accentRgb},0.25)`,
    fillShadowGradientOpacity: 1,
  };
  return (
    <BarChart
      data={{ labels, datasets: series }}
      width={width}
      height={height}
      chartConfig={chartConfig}
      fromZero
      withInnerLines
      withHorizontalLabels
      withVerticalLabels
      yAxisLabel=""
      yAxisSuffix=""
      segments={4}
      showValuesOnTopOfBars
    />
  );
}

/** 明细表：列平分可用宽度（占满）+ 列头点击三态排序（none→desc→asc）+ 数字列右对齐 */
function TableBlockView({ block, width }: { block: Extract<ReportBlock, { type: 'table' }>; width: number }) {
  const { tokens: c } = useTheme();
  const cellWidth = Math.max(64, Math.floor((width - 20) / Math.max(1, block.columns.length)));
  const [sortKey, setSortKey] = useState('');
  const [sortDir, setSortDir] = useState<SortDir>('none');
  const rows = block.rows as ChartRow[];
  // 三态循环：none → desc → asc → none（与 app-product ReportTable 一致）
  const cycleSort = (key: string) => {
    if (sortKey !== key) {
      setSortKey(key);
      setSortDir('desc');
      return;
    }
    setSortDir(prev => prev === 'none' ? 'desc' : prev === 'desc' ? 'asc' : 'none');
  };
  const arrowFor = (key: string) =>
    sortKey !== key || sortDir === 'none' ? '▾' : sortDir === 'asc' ? '▲' : '▼';
  const sortedRows = sortKey && sortDir !== 'none'
    ? sortRows(rows, sortKey, sortDir)
    : rows;

  return (
    <View style={styles.tableScroll}>
      <View style={{ width: cellWidth * block.columns.length }}>
        <View style={[styles.tableRow, styles.tableHead, { borderBottomColor: c.cardBorder }]}>
          {block.columns.map((col, i) => {
            const numeric = isNumericColumn(rows, col.value);
            const active = sortKey === col.value && sortDir !== 'none';
            return (
              <TouchableOpacity
                key={i}
                onPress={() => cycleSort(col.value)}
                style={[styles.tableCell, styles.tableHeadCell, { width: cellWidth }]}
                hitSlop={{ top: 6, bottom: 6, left: 2, right: 2 }}
              >
                <Text numberOfLines={2} style={[styles.tableHeadText, { color: active ? c.accent : c.textDim }, numeric && styles.tableNum]}>
                  {col.name}{arrowFor(col.value)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
        {sortedRows.map((row, ri) => (
          <View key={ri} style={[styles.tableRow, ri % 2 === 1 && styles.tableRowAlt, { borderBottomColor: c.cardBorder }]}>
            {block.columns.map((col, ci) => {
              const v = row[col.value] ?? '';
              const numeric = isNumericValue(v);
              return (
                <Text key={ci} style={[styles.tableCell, { color: c.text, width: cellWidth }, numeric && styles.tableNum]} numberOfLines={2}>
                  {String(v)}
                </Text>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

export function DataReportPanel({ payload, onClose }: Props) {
  const { tokens: c } = useTheme();
  const { width: winWidth, height: winHeight } = useWindowDimensions();
  // 宽度占满屏宽（左右各留 12px），图表/表格都用满
  const panelWidth = winWidth - 24;
  // chart-kit 的 x 轴标签画在图表高度底部之外，需留 ~24px 余量，否则被 panel 裁掉
  const chartHeight = Math.max(130, Math.min(190, Math.floor(winHeight * 0.24)));
  const canChart = payload.blocks.some(b => b.type === 'chart' && !!inferAxes(b.columns, b.rows));
  const initialChartType: DataReportChartType =
    (payload.blocks.find(b => b.type === 'chart')?.type === 'chart'
      ? (payload.blocks.find(b => b.type === 'chart') as Extract<ReportBlock, { type: 'chart' }>).chartType
      : undefined) as DataReportChartType | undefined ?? 'column';
  const [view, setView] = useState<'chart' | 'table'>('chart');
  const [chartType, setChartType] = useState<DataReportChartType>(
    (['column', 'bar', 'line'] as DataReportChartType[]).includes(initialChartType) ? initialChartType : 'column',
  );
  const [fullscreen, setFullscreen] = useState(false);
  const [expanded, setExpanded] = useState(true); // 点标题栏收缩/展开（同旧 SidePanel）
  const [typeMenu, setTypeMenu] = useState(false); // 图表类型下拉（浮层）
  const [menuPos, setMenuPos] = useState({ x: 0, y: 0 }); // 下拉浮层锚点（按钮下方）
  // RN 0.88 + React 19 的 View ref 类型签名异常，用 any 断言拿到 measureInWindow
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const typeBtnRef = useRef<any>(null);
  const chartTypeLabel = (tp: DataReportChartType) => tp === 'column'
    ? t('card.chartColumn') : tp === 'bar' ? t('card.chartBar') : t('card.chartLine');

  const renderBlocks = (w: number, h: number) => (
    <ScrollView nestedScrollEnabled style={styles.blocks}>
      {view === 'chart' && canChart ? payload.blocks.map((block, i) => {
        if (block.type === 'chart') {
          return <ChartBlockView key={i} block={block} chartType={chartType} width={w - 32} height={h} accentRgb={c.accentRgb} />;
        }
        if (block.type === 'image') {
          return <Image key={i} source={{ uri: block.url }} style={[styles.image, { width: w - 32 }]} resizeMode="contain" />;
        }
        return null; // 明细表 tab 才渲染
      }) : payload.blocks.map((block, i) => {
        if (block.type === 'table') return <TableBlockView key={i} block={block} width={w - 16} />;
        if (block.type === 'chart') {
          return <TableBlockView key={i} block={{ type: 'table', columns: block.columns, rows: block.rows }} width={w - 16} />;
        }
        if (block.type === 'image') {
          return <Image key={i} source={{ uri: block.url }} style={[styles.image, { width: w - 32 }]} resizeMode="contain" />;
        }
        return null;
      })}
    </ScrollView>
  );

  return (
    <>
      <View style={[styles.panel, { width: panelWidth, maxHeight: expanded ? Math.floor(winHeight * 0.36) : undefined, backgroundColor: c.cardBg, borderColor: c.cardBorder }]}>
        <View style={styles.toolbar}>
          {/* 点标题栏收缩/展开（同旧 SidePanel） */}
          <TouchableOpacity style={styles.headToggle} onPress={() => setExpanded(v => !v)} hitSlop={{ top: 8, bottom: 8, left: 0, right: 8 }}>
            <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>{payload.title ?? t('card.dataReport')}</Text>
            <Text style={[styles.toggleArrow, { color: c.textDim }]}>{expanded ? '▴' : '▾'}</Text>
          </TouchableOpacity>
          {expanded ? (
            <View style={styles.toolbarActions}>
              {/* 图表类型按钮 = 图表视图本身：点开下拉选类型，也切回图表 tab */}
              {canChart ? (
                <View ref={typeBtnRef} collapsable={false}>
                  <TouchableOpacity
                    onPress={() => {
                      setView('chart');
                      typeBtnRef.current?.measureInWindow((x: number, y: number, _w: number, h: number) => {
                        setMenuPos({ x, y: y + h + 4 });
                        setTypeMenu(true);
                      });
                    }}
                    style={[styles.tabBtn, view === 'chart' && { borderBottomColor: c.accent }]}
                  >
                    <Text style={[styles.toolText, { color: view === 'chart' ? c.accent : c.textDim }]}>{chartTypeLabel(chartType)} ▾</Text>
                  </TouchableOpacity>
                </View>
              ) : null}
              {/* 明细表 tab */}
              <TouchableOpacity onPress={() => { setView('table'); setTypeMenu(false); }} style={[styles.tabBtn, view === 'table' && { borderBottomColor: c.accent }]}>
                <Text style={[styles.toolText, { color: view === 'table' ? c.accent : c.textDim }]}>{t('card.reportTable')}</Text>
              </TouchableOpacity>
              <TouchableOpacity onPress={() => setFullscreen(true)} style={styles.toolBtn}>
                <Text style={[styles.toolText, { color: c.accent }]}>⛶</Text>
              </TouchableOpacity>
            </View>
          ) : null}
          {/* 关闭按钮：红色圆形，与 dataList 一致 */}
          <TouchableOpacity onPress={onClose} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} style={styles.closeBtn}>
            <Text style={styles.closeText}>✕</Text>
          </TouchableOpacity>
        </View>
        {expanded ? renderBlocks(panelWidth, chartHeight) : null}
      </View>
      <Modal visible={fullscreen} animationType="slide" onRequestClose={() => setFullscreen(false)}>
        <View style={[styles.fullScreen, { backgroundColor: c.bg, width: winWidth }]}>
          <View style={styles.toolbar}>
            <Text style={[styles.title, { color: c.text }]} numberOfLines={1}>{payload.title ?? t('card.dataReport')}</Text>
            <TouchableOpacity onPress={() => setFullscreen(false)} hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }} style={styles.closeBtn}>
              <Text style={styles.closeText}>✕</Text>
            </TouchableOpacity>
          </View>
          {renderBlocks(winWidth, Math.floor(winHeight * 0.55))}
        </View>
      </Modal>
      {/* 图表类型下拉浮层：锚定在按钮下方，背景不压暗，点外部关闭 */}
      <Modal visible={typeMenu} transparent animationType="fade" onRequestClose={() => setTypeMenu(false)}>
        <TouchableOpacity style={styles.menuMask} activeOpacity={1} onPress={() => setTypeMenu(false)}>
          <View style={[styles.dropdown, { left: menuPos.x, top: menuPos.y, backgroundColor: c.cardBg, borderColor: c.cardBorder }]}>
            {(['column', 'bar', 'line'] as DataReportChartType[]).map(tp => (
              <TouchableOpacity
                key={tp}
                style={[styles.menuItem, chartType === tp && styles.menuItemActive]}
                onPress={() => { setChartType(tp); setTypeMenu(false); }}
              >
                <Text style={[styles.menuText, { color: chartType === tp ? c.accent : c.text }]}>
                  {chartTypeLabel(tp)}{chartType === tp ? ' ✓' : ''}
                </Text>
              </TouchableOpacity>
            ))}
          </View>
        </TouchableOpacity>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  panel: { alignSelf: 'center', borderRadius: 12, borderWidth: 1, overflow: 'hidden', marginTop: 4 },
  toolbar: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 10, paddingVertical: 8 },
  headToggle: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 6 },
  title: { fontSize: 13, fontWeight: '600', flexShrink: 1 },
  toggleArrow: { fontSize: 16, lineHeight: 18, width: 16, textAlign: 'center' },
  // 与 dataList / 设置页同款：红色圆形关闭按钮
  closeBtn: { width: 24, height: 24, borderRadius: 12, backgroundColor: 'rgba(220,53,69,0.9)', alignItems: 'center', justifyContent: 'center' },
  closeText: { color: '#fff', fontSize: 13, fontWeight: '700', lineHeight: 15 },
  toolbarActions: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  toolBtn: { paddingHorizontal: 6, paddingVertical: 4 },
  tabBtn: { paddingHorizontal: 6, paddingVertical: 4, borderBottomWidth: 2, borderBottomColor: 'transparent' },
  toolText: { fontSize: 12 },
  // 下拉浮层：背景完全透明（不压暗报表），菜单锚定在按钮下方
  menuMask: { flex: 1, backgroundColor: 'transparent' },
  dropdown: { position: 'absolute', minWidth: 120, borderRadius: 8, borderWidth: 1, paddingVertical: 4, zIndex: 100 },
  inlineMenu: { flexDirection: 'row', paddingHorizontal: 8, paddingVertical: 4, gap: 4 },
  menuItem: { paddingHorizontal: 10, paddingVertical: 6, borderRadius: 6 },
  menuItemActive: { opacity: 0.8 },
  menuText: { fontSize: 12 },
  blocks: { paddingHorizontal: 8, paddingBottom: 8 },
  chart: { borderRadius: 8, marginVertical: 4 },
  noChart: { fontSize: 12, padding: 12, textAlign: 'center' },
  image: { height: 160, marginVertical: 4 },
  tableScroll: { marginVertical: 4 },
  tableRow: { flexDirection: 'row', borderBottomWidth: 1, paddingVertical: 6 },
  tableRowAlt: { opacity: 0.92 },
  tableHead: { opacity: 0.95 },
  tableCell: { minWidth: 80, paddingHorizontal: 8, fontSize: 12, textAlign: 'center' },
  tableHeadCell: { justifyContent: 'center' },
  tableHeadText: { fontWeight: '600', fontSize: 12 },
  tableNum: { textAlign: 'center' },
  fullScreen: { flex: 1, paddingTop: 40 },
});
