/**
 * 模块化配置页（C 批）。
 * 点一下就全站换上，刷新、重新登录后还保持（localStorage + 开机应用，见 themes.ts）。
 *
 * 三标签整理：外观（风格预设在前，卡片/配色/曲线/柱状收进高级自定义）/
 * 仪表盘模块（显示中/已隐藏分组 + 名称搜索）/ 世界时间。
 * 另有一个“世界时间”区（时钟样式设计 §3.1）：样式与地区是个人口味，
 * 所有角色可见，不放在 5 类仅 admin/super 可见的样式区里。
 * 每个选项都是活的真组件预览（不是截图）：预览容器上的 data-* 属性只影响
 * 容器内部（A 批 `:root[data-x], [data-x]` 并列选择器），点选是唯一改全站的入口。
 * 权限（H1，2026-12-08）：按分类守卫——登录用户总能进页看到第 6 分类
 * “仪表盘模块”（自己的布局自己管）；5 类样式（卡片 / 配色 / 风格 /
 * 曲线图 / 柱状图）与页顶“恢复默认”仍仅 admin / super_admin 可见，
 * 非管理员打开时样式区隐藏并给一句说明。未登录仍看无权限提示。
 * 菜单入口在 router.tsx（module-config 的 allowedRoles 已写全部五个角色，
 * Layout 的通用过滤逻辑不动）。
 *
 * 第 6 分类“仪表盘模块”：开关 / 顺序改了立刻 apply + save 全站生效
 * （dashboard-layout.ts 的 applyDashboardLayout + saveDashboardLayout），
 * 刷新、重新登录后还保持（useDashboardLayout 订阅事件 + storage 同步）。
 * 只列当前角色可见的模块（isModuleVisibleToRole），开关 / 顺序 / 恢复默认
 * 只对可见模块生效；不可见模块的 enabled 与 rect 原样留在存储里不动。
 * 位置与大小不在这里改：每张卡只显示当前网格位置与尺寸，
 * 去仪表盘点“编辑布局”拖动、改大小。顶部是 12 列画布的缩小预览，
 * 按各模块 rect 画出矩形位置与尺寸，已隐藏的单独一组置灰。
 */
import "./ModuleConfig.css";
import { useEffect, useMemo, useState } from "react";
import { useAuth } from "../store";
import { useToast } from "../components/Toast";
import { Button, EmptyState } from "../components/ui";
import { ConfigOptionCard, ConfigSection } from "../components/ConfigOption";
import { SAMPLE_TREND, TrendChart } from "../components/TrendChart";
import { useModuleConfig } from "../modules/useModuleConfig";
import { useDashboardLayout } from "../modules/useDashboardLayout";
import {
  MODULES,
  applyDashboardLayout,
  isModuleVisibleToRole,
  resetVisibleDashboardLayout,
  saveDashboardLayout,
} from "../modules/dashboard-layout";
import type {
  DashboardLayout,
  DashboardModuleId,
} from "../modules/dashboard-layout";
import {
  applyModuleConfig,
  applyPreset,
  matchPreset,
  resetModuleConfig,
  saveModuleConfig,
  BAR_STYLES,
  CARD_STYLES,
  LINE_STYLES,
  PALETTES,
  PRESETS,
} from "../modules/themes";
import type { BarStyleId, CardStyleId, LineStyleId, ModuleConfig, PaletteId, PresetId } from "../modules/themes";
import { CLOCK_STYLES, PRESET_CLOCK_ZONES } from "../modules/clock-capacity";
import type { ClockStyleId, ClockZone } from "../modules/clock-capacity";

/** 自定义时区下拉：Intl.supportedValuesOf('timeZone')（约 426 个 IANA 时区，零依赖）；
 * 老浏览器没有这个 API 时回落到预设城市列表，不报错。 */
function listSupportedTimeZones(): string[] {
  try {
    const fn = (Intl as { supportedValuesOf?: (key: string) => unknown }).supportedValuesOf;
    if (typeof fn === "function") {
      const list = fn("timeZone");
      if (Array.isArray(list) && list.length > 0) return [...(list as string[])].sort();
    }
  } catch {
    // 回落到预设列表。
  }
  return PRESET_CLOCK_ZONES.map((z) => z.tz);
}

/** 时区值转默认显示名：America/New_York → New York（用户可在输入框里改）。 */
function tzToName(tz: string): string {
  const last = tz.split("/").pop() ?? tz;
  return last.replace(/_/g, " ");
}

/** 三套整套预设的中文名 / 说明（PRESETS 只给 id 和值，名字由本页定）。 */
const PRESET_META: { id: PresetId; label: string; hint: string }[] = [
  { id: "command", label: "指挥台", hint: "石墨琥珀 + 发丝线白卡 + 圆角竖条（V2 默认）" },
  { id: "paper-desk", label: "纸面工作台", hint: "纸面暖调 + 扁平无边框 + 直角扁平" },
  { id: "route-map", label: "航线图", hint: "航线蓝 + 发丝线白卡 + 渐变填充" },
];

export function ModuleConfig() {
  const toast = useToast();
  const { user } = useAuth();
  const config = useModuleConfig();
  const currentPreset = matchPreset(config);
  // 仪表盘布局：初始值即 loadDashboardLayout()，改动经事件实时跟随（useDashboardLayout）。
  const layout = useDashboardLayout();

  /* ---- 世界时间（时钟样式设计 §3.1 / §3.5）：所有角色可见 ----
   * 当前卡片尺寸从仪表盘布局读（clock 的 rect）；读不到时回落默认 4×3。
   * 样式与数字开关点选即生效；地区列表先改本地草稿，点“保存地区”才生效。 */

  const [draftZones, setDraftZones] = useState<ClockZone[]>(() => config.clock.zones);
  // 与仪表盘时钟卡同一口径：只数未隐藏（有效）地区，hidden 的不算已选。
  const effectiveDraftCount = draftZones.filter((z) => !config.clock.hidden.includes(z.tz)).length;
  // 配置里的地区变了（保存后 / 别的标签页改了），草稿跟上；样式切换不碰
  // zones 引用，不会丢掉没保存的草稿。
  useEffect(() => {
    setDraftZones(config.clock.zones);
  }, [config.clock.zones]);

  // 自定义时区下拉：约 426 个 IANA 时区；老浏览器回落到预设列表。
  const allTimeZones = useMemo(() => listSupportedTimeZones(), []);
  const [customTz, setCustomTz] = useState("Asia/Tokyo");
  const [customName, setCustomName] = useState("东京");
  const [nameEdited, setNameEdited] = useState(false);

  // 三标签整理：外观 / 仪表盘模块 / 世界时间，一次只显示一个分区。
  const [activeTab, setActiveTab] = useState<"appearance" | "modules" | "clock">("appearance");
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [moduleSearch, setModuleSearch] = useState("");
  const [hiddenOpen, setHiddenOpen] = useState(false);

  // H1 按分类守卫（2026-12-08）：未登录仍看无权限提示；登录用户总能进页，
  // 5 类样式区与页顶“恢复默认”再由 canManageStyles 单独控制。
  if (!user) {
    return (
      <div className="page-grid">
        <EmptyState title="无权限访问" hint="请先登录后再访问模块化配置。" />
      </div>
    );
  }

  // 5 类样式（卡片 / 配色 / 风格 / 曲线图 / 柱状图）仍仅 admin / super_admin 可见；
  // 非管理员只管自己的仪表盘模块。
  const canManageStyles = user.role === "admin" || user.role === "super_admin";
  // 非管理员没有外观标签，落到仪表盘模块。
  const effectiveTab = !canManageStyles && activeTab === "appearance" ? "modules" : activeTab;

  // H1：第 6 分类只列当前角色可见的模块（顺序即 layout.items 里的顺序，
  // 不可见模块不在这个列表里，开关 / 顺序 / 恢复默认都碰不到它们）。
  const visibleItems = layout.items.filter((m) => isModuleVisibleToRole(m.id, user?.role));

  /** 点选单个类目：拼出新 config（preset 按五项重算，匹配不上就是 custom），apply + save 全站实时跟随。 */
  function applyChange(next: ModuleConfig, message: string) {
    const withPreset: ModuleConfig = { ...next, preset: matchPreset(next) };
    applyModuleConfig(withPreset);
    saveModuleConfig(withPreset);
    toast.success(message);
  }

  function handleReset() {
    resetModuleConfig();
    toast.success("已恢复默认配置");
  }

  /* ---- 仪表盘模块布局（第 6 分类）：每次改动 apply + save，立刻全站生效并持久化 ---- */
  function applyLayoutChange(next: DashboardLayout, message: string) {
    applyDashboardLayout(next);
    saveDashboardLayout(next);
    toast.success(message);
  }

  function toggleModule(id: DashboardModuleId) {
    const entry = layout.items.find((m) => m.id === id);
    if (!entry) return;
    const label = MODULES.find((m) => m.id === id)?.label ?? id;
    const next: DashboardLayout = {
      version: 2,
      items: layout.items.map((m) => (m.id === id ? { ...m, enabled: !m.enabled } : m)),
    };
    applyLayoutChange(next, entry.enabled ? `已隐藏${label}` : `已显示${label}`);
  }

  function moveModule(id: DashboardModuleId, direction: -1 | 1) {
    // H1：只在可见模块的子序列里换顺序，再把新顺序写回整份布局——
    // 不可见模块在原数组里的位置原地不动（顺序与 rect 都保留）。
    const visible = layout.items.filter((m) => isModuleVisibleToRole(m.id, user?.role));
    const index = visible.findIndex((m) => m.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= visible.length) return;
    const label = MODULES.find((m) => m.id === id)?.label ?? id;
    const swapped = [...visible];
    [swapped[index], swapped[target]] = [swapped[target], swapped[index]];
    let cursor = 0;
    const items = layout.items.map((m) =>
      isModuleVisibleToRole(m.id, user?.role) ? swapped[cursor++] : m,
    );
    applyLayoutChange({ version: 2, items }, direction < 0 ? `已把${label}上移` : `已把${label}下移`);
  }

  function handleResetLayout() {
    // H1：恢复默认只对当前角色可见的模块生效，不可见模块的开关 / rect 原样保留。
    const next = resetVisibleDashboardLayout(layout, user?.role);
    applyLayoutChange(next, "已恢复默认布局");
  }

  /* ---- 世界时间：样式与开关点选即生效，地区列表草稿 + 保存 ---- */

  /** 切换样式：即时提示该样式在当前卡片下的显示数；配置里的地区一个不少。 */
  function handleClockStyle(id: ClockStyleId) {
    if (id === config.clock.style) return;
    const next = { ...config.clock, style: id };
    const m = next.zones.length;
    const label = CLOCK_STYLES.find((s) => s.id === id)?.label ?? id;
    const message = `已切换为${label}，已选 ${m} 个地区全部显示`;
    applyChange({ ...config, clock: next }, message);
  }

  /** 数字样式的两个开关：12/24 小时制、显示/隐藏秒。 */
  function handleClockToggle(key: "hour12" | "showSeconds") {
    const nextValue = !config.clock[key];
    applyChange(
      { ...config, clock: { ...config.clock, [key]: nextValue } },
      key === "hour12"
        ? nextValue
          ? "已切换为 12 小时制"
          : "已切换为 24 小时制"
        : nextValue
          ? "数字时钟已显示秒"
          : "数字时钟已隐藏秒",
    );
  }

  /** 往草稿里加一个地区：同个时区只留一个，不硬拦数量（M > N 只提示）。 */
  function addDraftZone(zone: ClockZone) {
    const name = zone.name.trim();
    const tz = zone.tz.trim();
    if (!name || !tz) {
      toast.error("请填写地区名字并选择时区");
      return;
    }
    if (draftZones.some((z) => z.tz === tz)) {
      toast.error(`${name}（${tz}）已在列表中`);
      return;
    }
    setDraftZones([...draftZones, { name, tz }]);
  }

  function moveDraftZone(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= draftZones.length) return;
    const next = [...draftZones];
    [next[index], next[target]] = [next[target], next[index]];
    setDraftZones(next);
  }

  function removeDraftZone(index: number) {
    setDraftZones(draftZones.filter((_, i) => i !== index));
  }

  /** 保存地区：走现有 anywhere-module-config-changed 事件 + saveModuleConfig，仪表盘实时跟随。 */
  function saveDraftZones() {
    applyChange({ ...config, clock: { ...config.clock, zones: draftZones } }, "已保存世界时间地区");
  }

  const zonesDirty = JSON.stringify(draftZones) !== JSON.stringify(config.clock.zones);

  // 仪表盘模块分组 + 名称搜索：只影响本页展示，不改布局数据。
  const moduleQuery = moduleSearch.trim().toLowerCase();
  const matchesModule = (entry: (typeof visibleItems)[number]) => {
    if (!moduleQuery) return true;
    const meta = MODULES.find((x) => x.id === entry.id);
    return [meta?.label ?? "", meta?.hint ?? "", entry.id].some((t) =>
      t.toLowerCase().includes(moduleQuery),
    );
  };
  const shownItems = visibleItems.filter((m) => m.enabled && matchesModule(m));
  const hiddenItems = visibleItems.filter((m) => !m.enabled && matchesModule(m));
  const showHidden = hiddenOpen || moduleQuery.length > 0;

  function renderModuleCard(entry: (typeof visibleItems)[number]) {
    const index = visibleItems.indexOf(entry);
          const meta = MODULES.find((x) => x.id === entry.id);
          if (!meta) return null;
          const isFirst = index === 0;
          const isLast = index === visibleItems.length - 1;
          return (
            <ConfigOptionCard
              key={entry.id}
              title={meta.label}
              hint={meta.hint}
              selected={entry.enabled}
              onSelect={() => toggleModule(entry.id)}
            >
              {/* 卡内三组控制：点击 / 键盘都要 stopPropagation，别触发整卡 onSelect 误切换 */}
              <div
                className="mc-dash-controls"
                onClick={(e) => e.stopPropagation()}
                onKeyDown={(e) => e.stopPropagation()}
              >
                <div className="mc-dash-row">
                  <span className="mc-dash-label">显示状态</span>
                  <button
                    type="button"
                    className={`mc-switch${entry.enabled ? " is-on" : ""}`}
                    role="switch"
                    aria-checked={entry.enabled}
                    aria-label={`${meta.label}显示开关`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleModule(entry.id);
                    }}
                  >
                    <span className="mc-switch-knob" />
                    <span className="mc-switch-text">{entry.enabled ? "显示中" : "已隐藏"}</span>
                  </button>
                </div>
                <div className="mc-dash-row">
                  <span className="mc-dash-label">顺序</span>
                  <span className="mc-dash-btns">
                    <button
                      type="button"
                      className="mc-mini-btn"
                      disabled={isFirst}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveModule(entry.id, -1);
                      }}
                    >
                      ↑ 上移
                    </button>
                    <button
                      type="button"
                      className="mc-mini-btn"
                      disabled={isLast}
                      onClick={(e) => {
                        e.stopPropagation();
                        moveModule(entry.id, 1);
                      }}
                    >
                      ↓ 下移
                    </button>
                  </span>
                </div>
                <div className="mc-dash-row">
                  <span className="mc-dash-label">网格位置</span>
                  <span className="mc-dash-pos">
                    位置 第 {entry.rect.y + 1} 行第 {entry.rect.x + 1} 列 · {entry.rect.w}×{entry.rect.h}
                  </span>
                </div>
                <p className="mc-dash-guide">去仪表盘点“编辑布局”拖动、改大小</p>
              </div>
            </ConfigOptionCard>
          );
  }

  return (
    <div className="page-grid mc-page">
      <div className="page-head">
        <div>
          <h1>模块化配置</h1>
          <p>界面外观与仪表盘模块（不是业务模块开关）· 点一下就全站换上，刷新、重新登录后还保持</p>
          {/* H1：非管理员只管自己的仪表盘模块，样式区隐藏时给一句说明 */}
          {!canManageStyles && (
            <p style={{ margin: "6px 0 0", fontSize: 13, color: "var(--muted)" }}>
              样式由管理员统一设置，这里只管理你自己的仪表盘模块。
            </p>
          )}
        </div>
        {/* 页顶“恢复默认”是 5 类样式那个，随样式区一起仅 admin / super 可见；
            仪表盘布局的恢复默认在第 6 分类底部，所有角色都有。 */}
        {canManageStyles && (
          <div style={{ display: "flex", gap: 8 }}>
            <Button variant="subtle" onClick={handleReset}>
              恢复默认
            </Button>
          </div>
        )}
      </div>

      <div className="mc-tabs" role="tablist" aria-label="模块化配置分区">
        {canManageStyles && (
          <button
            type="button"
            role="tab"
            aria-selected={effectiveTab === "appearance"}
            className={`mc-tab${effectiveTab === "appearance" ? " is-active" : ""}`}
            onClick={() => setActiveTab("appearance")}
          >
            外观
          </button>
        )}
        <button
          type="button"
          role="tab"
          aria-selected={effectiveTab === "modules"}
          className={`mc-tab${effectiveTab === "modules" ? " is-active" : ""}`}
          onClick={() => setActiveTab("modules")}
        >
          仪表盘模块
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={effectiveTab === "clock"}
          className={`mc-tab${effectiveTab === "clock" ? " is-active" : ""}`}
          onClick={() => setActiveTab("clock")}
        >
          世界时间
        </button>
      </div>

      {effectiveTab === "appearance" && canManageStyles && (
        <>
      {/* ---- 3. 风格（整套预设） ---- */}
      <ConfigSection
        title="风格"
        hint={
          currentPreset === "custom"
            ? "三套整套预设，点一下配色、卡片、图表整站一起换 · 当前为自定义组合"
            : "三套整套预设，点一下配色、卡片、图表整站一起换"
        }
      >
        {PRESET_META.map((meta) => {
          const preset = PRESETS[meta.id];
          return (
            <ConfigOptionCard
              key={meta.id}
              title={meta.label}
              hint={meta.hint}
              selected={currentPreset === meta.id}
              onSelect={() => {
                applyPreset(meta.id);
                toast.success(`已切换为${meta.label}`);
              }}
            >
              <div
                className="mc-preview"
                data-palette={preset.palette}
                data-card-style={preset.cardStyle}
                data-bar-style={preset.barStyle}
              >
                <div className="mc-preset-mini">
                  <div className="mc-mini-side">
                    <span className="mc-mini-side-dot" />
                    <span className="mc-mini-side-line" />
                    <span className="mc-mini-side-line" />
                  </div>
                  <div className="mc-preset-main">
                    <div className="card mc-mini-card">
                      <div className="card-body">
                        <div className="mc-mini-label">本月新增客户</div>
                        <div className="mc-mini-num num">128</div>
                      </div>
                    </div>
                    <div className="mc-mini-bars">
                      {[45, 70, 55, 90].map((h, i) => (
                        <span key={i} style={{ height: `${h}%` }} />
                      ))}
                    </div>
                  </div>
                </div>
              </div>
            </ConfigOptionCard>
          );
        })}
      </ConfigSection>

      <div className="mc-advanced">
        <button
          type="button"
          className="mc-advanced-toggle"
          aria-expanded={advancedOpen}
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          <span>高级自定义</span>
          <span className="mc-advanced-hint">卡片样式 / 网页配色 / 曲线图 / 柱状图，单项调整会变成自定义组合</span>
          <span aria-hidden="true">{advancedOpen ? "▾" : "▸"}</span>
        </button>
        {advancedOpen && (
          <div className="mc-advanced-body">
      {/* ---- 1. 卡片样式 ---- */}
      <ConfigSection title="卡片样式" hint="卡片底色、描边、圆角和阴影，点一下全站卡片一起换">
        {CARD_STYLES.map((opt) => (
          <ConfigOptionCard
            key={opt.id}
            title={opt.label}
            hint={opt.hint}
            selected={config.cardStyle === opt.id}
            onSelect={() =>
              applyChange({ ...config, cardStyle: opt.id as CardStyleId }, `已切换为${opt.label}`)
            }
          >
            <div className="mc-preview" data-card-style={opt.id}>
              <div className="card mc-mini-kpi">
                <div className="card-body">
                  <div className="mc-mini-label">本月新增客户</div>
                  <div className="mc-mini-num num">128</div>
                </div>
              </div>
            </div>
          </ConfigOptionCard>
        ))}
      </ConfigSection>

      {/* ---- 2. 网页配色 ---- */}
      <ConfigSection title="网页配色" hint="品牌色、侧边栏和页面底色，点一下全站一起换">
        {(Object.entries(PALETTES) as [PaletteId, (typeof PALETTES)[PaletteId]][]).map(([id, meta]) => (
          <ConfigOptionCard
            key={id}
            title={meta.label}
            hint={meta.hint}
            selected={config.palette === id}
            onSelect={() => applyChange({ ...config, palette: id }, `已切换为${meta.label}`)}
          >
            <div className="mc-preview" data-palette={id}>
              <div className="mc-swatches">
                {meta.swatches.map((color) => (
                  <span key={color} style={{ background: color }} />
                ))}
              </div>
              <div className="mc-palette-mini">
                <div className="mc-mini-side">
                  <span className="mc-mini-side-dot" />
                  <span className="mc-mini-side-line" />
                  <span className="mc-mini-side-line" />
                  <span className="mc-mini-side-line" />
                </div>
                <div className="mc-mini-main">
                  <span className="btn btn-primary btn-sm">新建客户</span>
                  <div className="card mc-mini-card">
                    <div className="card-body">
                      <div className="mc-mini-label">本月新增客户</div>
                      <div className="mc-mini-num num">128</div>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </ConfigOptionCard>
        ))}
      </ConfigSection>

      {/* ---- 4. 曲线图 ---- */}
      <ConfigSection title="曲线图" hint="仪表盘趋势图用曲线显示时的线型，点选后趋势图切到曲线">
        {LINE_STYLES.map((opt) => (
          <ConfigOptionCard
            key={opt.id}
            title={opt.label}
            hint={opt.hint}
            selected={config.trendKind === "line" && config.lineStyle === opt.id}
            onSelect={() =>
              applyChange(
                { ...config, lineStyle: opt.id as LineStyleId, trendKind: "line" },
                `已切换为${opt.label}`,
              )
            }
          >
            <div className="mc-preview">
              <TrendChart data={SAMPLE_TREND} kind="line" lineStyle={opt.id} barStyle={config.barStyle} />
            </div>
          </ConfigOptionCard>
        ))}
      </ConfigSection>

      {/* ---- 5. 柱状图 ---- */}
      <ConfigSection
        title="柱状图"
        hint="仪表盘趋势图用柱状显示时的条形，漏斗条跟随一起变，点选后趋势图切到柱状"
      >
        {BAR_STYLES.map((opt) => (
          <ConfigOptionCard
            key={opt.id}
            title={opt.label}
            hint={opt.hint}
            selected={config.trendKind === "bar" && config.barStyle === opt.id}
            onSelect={() =>
              applyChange(
                { ...config, barStyle: opt.id as BarStyleId, trendKind: "bar" },
                `已切换为${opt.label}`,
              )
            }
          >
            <div className="mc-preview">
              <TrendChart data={SAMPLE_TREND} kind="bar" barStyle={opt.id} lineStyle={config.lineStyle} />
              {/* 漏斗条迷你预览：复用仪表盘 .funnel-* 结构；容器带 data-bar-style，
                  样式见 ModuleConfig.css 的 .mc-funnel 镜像规则（app.css 的漏斗规则只认
                  html[data-bar-style]，容器属性本身带不动它）。 */}
              <div className="mc-funnel" data-bar-style={opt.id}>
                <div className="funnel-step">
                  <span className="funnel-dot" />
                  <span className="funnel-name">线索</span>
                  <div className="funnel-track">
                    <div className="funnel-fill" style={{ width: "80%" }} />
                  </div>
                  <span className="funnel-num num">32</span>
                </div>
              </div>
            </div>
          </ConfigOptionCard>
        ))}
      </ConfigSection>
          </div>
        )}
      </div>
        </>
      )}
      {/* ---- 仪表盘模块 ---- */}
      {effectiveTab === "modules" && (
      <ConfigSection
        title="仪表盘模块"
        hint="仪表盘上显示哪些模块、按什么顺序排（顺序即手机单列堆叠顺序），改了立刻全站生效，刷新、重新登录后还保持；位置与大小去仪表盘点“编辑布局”调"
      >
        {/* 当前布局预览：12 列画布缩小画出各已开启模块的矩形位置与尺寸，
            已隐藏的单独一组置灰标“已隐藏”；改开关 / 顺序 / 编辑模式拖动后
            实时跟随（同一 layout 事件 + 同一存储键）。 */}
        <div className="mc-layout-preview" aria-live="polite">
          <div className="mc-layout-preview-title">当前布局预览 · 12 列画布</div>
          {visibleItems.filter((m) => m.enabled).length === 0 ? (
            <div className="mc-grid-empty">暂无已开启模块</div>
          ) : (
            <div className="mc-grid-preview">
              {visibleItems
                .filter((m) => m.enabled)
                .map((m) => {
                  const meta = MODULES.find((x) => x.id === m.id);
                  const { x, y, w, h } = m.rect;
                  return (
                    <div
                      key={m.id}
                      className="mc-grid-cell"
                      style={{ gridColumn: `${x + 1} / span ${w}`, gridRow: `${y + 1} / span ${h}` }}
                      title={`${meta?.label ?? m.id} · 第 ${y + 1} 行第 ${x + 1} 列 · ${w}×${h}`}
                    >
                      <span className="mc-grid-cell-label">{meta?.label ?? m.id}</span>
                      <span className="mc-grid-cell-size">
                        {w}×{h}
                      </span>
                    </div>
                  );
                })}
            </div>
          )}
          {visibleItems.filter((m) => !m.enabled).length > 0 && (
            <div className="mc-grid-hidden">
              <span className="mc-grid-hidden-title">已隐藏</span>
              {visibleItems
                .filter((m) => !m.enabled)
                .map((m) => {
                  const meta = MODULES.find((x) => x.id === m.id);
                  return (
                    <span key={m.id} className="mc-grid-hidden-pill">
                      {meta?.label ?? m.id} · 已隐藏
                    </span>
                  );
                })}
            </div>
          )}
        </div>

        <div className="mc-module-tools">
          <input
            className="mc-module-search"
            type="search"
            value={moduleSearch}
            placeholder="搜索模块名称…"
            aria-label="搜索模块名称"
            onChange={(e) => setModuleSearch(e.target.value)}
          />
          <span className="mc-module-count">
            显示中 {visibleItems.filter((m) => m.enabled).length} · 已隐藏 {visibleItems.filter((m) => !m.enabled).length}
          </span>
        </div>

        <div className="mc-module-group-head">显示中（{shownItems.length}）</div>
        {shownItems.length === 0 ? (
          <p className="mc-module-empty">{moduleQuery ? "没有匹配的显示中模块" : "暂无显示中模块"}</p>
        ) : (
          shownItems.map((entry) => renderModuleCard(entry))
        )}

        <div className="mc-module-group-head">
          <button
            type="button"
            className="mc-module-group-toggle"
            aria-expanded={showHidden}
            onClick={() => setHiddenOpen((v) => !v)}
          >
            已隐藏（{hiddenItems.length}）{showHidden ? " ▾" : " ▸"}
          </button>
        </div>
        {showHidden &&
          (hiddenItems.length === 0 ? (
            <p className="mc-module-empty">{moduleQuery ? "没有匹配的已隐藏模块" : "暂无已隐藏模块"}</p>
          ) : (
            hiddenItems.map((entry) => renderModuleCard(entry))
          ))}

        {/* 恢复默认布局：只恢复仪表盘模块的开关 / 顺序 / 网格位置，别和页顶“恢复默认”（5 类样式）混淆 */}
        <div className="mc-dash-actions">
          <Button variant="subtle" onClick={handleResetLayout}>
            恢复默认布局
          </Button>
          <span className="mc-dash-actions-hint">回到默认网格：KPI 第 1 行占整行，趋势 / 漏斗在左、时间 / 动态在右，待办 / 新线索 / 跟进提醒 / 备忘录关闭</span>
        </div>
      </ConfigSection>
      )}

      {/* ---- 世界时间：所有角色可见（时钟是个人口味，不进 5 类样式区） ---- */}
      {effectiveTab === "clock" && (
      <ConfigSection
        title="世界时间"
        hint="仪表盘时钟的样式与地区：样式点选即生效；地区改完点“保存地区”生效，仪表盘实时跟随，不用刷新"
      >
        {/* 样式选择：4 种，一个卡片一种样式，点选即生效。独立一行网格，
            不与下方地区管理共用行高，避免卡片被拉高留白 */}
        <div className="mc-clock-styles">
        {CLOCK_STYLES.map((opt) => (
          <ConfigOptionCard
            key={opt.id}
            title={opt.label}
            hint={opt.hint}
            selected={config.clock.style === opt.id}
            onSelect={() => handleClockStyle(opt.id)}
          >
            <div className="mc-mini-label">
              {opt.id === "digital"
                ? "12 / 24 小时、显示秒在下方设置"
                : opt.id === "flip"
                  ? "只显示时和分，适合 1–2 个地区"
                  : "表盘样式，秒针走法见上方说明"}
            </div>
          </ConfigOptionCard>
        ))}
        </div>

        {/* 地区管理独立成块，整行宽度 */}
        <div className="mc-clock-regions">
        {/* 数字样式的两个开关：只在数字样式时显示 */}
        {config.clock.style === "digital" && (
          <div className="mc-dash-controls">
            <div className="mc-dash-row">
              <span className="mc-dash-label">12 / 24 小时制</span>
              <button
                type="button"
                className={`mc-switch${config.clock.hour12 ? " is-on" : ""}`}
                role="switch"
                aria-checked={config.clock.hour12}
                aria-label="12 小时制开关"
                onClick={() => handleClockToggle("hour12")}
              >
                <span className="mc-switch-knob" />
                <span>{config.clock.hour12 ? "12 小时" : "24 小时"}</span>
              </button>
            </div>
            <div className="mc-dash-row">
              <span className="mc-dash-label">显示秒</span>
              <button
                type="button"
                className={`mc-switch${config.clock.showSeconds ? " is-on" : ""}`}
                role="switch"
                aria-checked={config.clock.showSeconds}
                aria-label="显示秒开关"
                onClick={() => handleClockToggle("showSeconds")}
              >
                <span className="mc-switch-knob" />
                <span>{config.clock.showSeconds ? "显示秒" : "隐藏秒"}</span>
              </button>
            </div>
          </div>
        )}

        {/* 状态行：当前卡片可显示几个、已选几个；M > N 时黄色提示，不阻断、不禁用添加 */}
        <p
          style={{
            margin: "4px 0 0",
            fontSize: 13,
            lineHeight: 1.6,
            color: "var(--muted)",
          }}
        >
          已选显示 {effectiveDraftCount} 个地区（卡片内可滚动）
        </p>

        {/* 已选地区列表：名字 + 时区 + 上移 / 下移 / 删除 */}
        {draftZones.length === 0 ? (
          <p style={{ margin: "4px 0 0", fontSize: 13, color: "var(--muted)" }}>
            还没选地区，时钟卡会是空的——从下面预设里点一个，或自定义时区加上。
          </p>
        ) : (
          <div className="mc-dash-controls">
            {draftZones.map((zone, index) => (
              <div className="mc-dash-row mc-clock-zone-row" key={`${zone.tz}-${index}`}>
                <span className="mc-dash-label">
                  {zone.name} · <span style={{ color: "var(--muted)" }}>{zone.tz}</span>
                </span>
                <span className="mc-dash-btns">
                  <button
                    type="button"
                    className="mc-mini-btn"
                    disabled={index === 0}
                    onClick={() => moveDraftZone(index, -1)}
                  >
                    ↑ 上移
                  </button>
                  <button
                    type="button"
                    className="mc-mini-btn"
                    disabled={index === draftZones.length - 1}
                    onClick={() => moveDraftZone(index, 1)}
                  >
                    ↓ 下移
                  </button>
                  <button type="button" className="mc-mini-btn" onClick={() => removeDraftZone(index)}>
                    删除
                  </button>
                </span>
              </div>
            ))}
          </div>
        )}

        {/* 添加地区：预设城市点选 + 自定义时区下拉 + 名字输入框 + 添加按钮 */}
        <div className="mc-dash-controls">
          <div className="mc-clock-add-row">
            <span className="mc-dash-label">预设城市</span>
            <span className="mc-dash-btns mc-clock-presets">
              {PRESET_CLOCK_ZONES.map((zone) => (
                <button
                  key={zone.tz}
                  type="button"
                  className={`mc-mini-btn${draftZones.some((z) => z.tz === zone.tz) ? " is-active" : ""}`}
                  title={zone.tz}
                  onClick={() => addDraftZone(zone)}
                >
                  {zone.name}
                </button>
              ))}
            </span>
          </div>
          <div className="mc-clock-add-row">
            <span className="mc-dash-label">自定义时区</span>
            <span className="mc-dash-btns mc-clock-custom">
              <select
                value={customTz}
                aria-label="自定义时区"
                style={{
                  font: "inherit",
                  fontSize: 12,
                  padding: "6px 8px",
                  borderRadius: 8,
                  border: "1px solid var(--line)",
                  background: "var(--surface)",
                  color: "var(--text)",
                  minWidth: 0,
                }}
                onChange={(e) => {
                  const tz = e.target.value;
                  setCustomTz(tz);
                  if (!nameEdited) setCustomName(tzToName(tz));
                }}
              >
                {allTimeZones.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
              <input
                value={customName}
                aria-label="地区显示名"
                placeholder="显示名，如 美西"
                style={{
                  font: "inherit",
                  fontSize: 12,
                  padding: "6px 8px",
                  borderRadius: 8,
                  border: "1px solid var(--line)",
                  background: "var(--surface)",
                  color: "var(--text)",
                  minWidth: 0,
                }}
                onChange={(e) => {
                  setCustomName(e.target.value);
                  setNameEdited(true);
                }}
              />
              <button
                type="button"
                className="mc-mini-btn"
                onClick={() => {
                  addDraftZone({ name: customName, tz: customTz });
                  setNameEdited(false);
                }}
              >
                添加
              </button>
            </span>
          </div>
        </div>

        {/* 保存 / 撤销：地区改完点保存即生效；没改动时保存禁用 */}
        <div className="mc-dash-actions">
          <Button variant="subtle" disabled={!zonesDirty} onClick={saveDraftZones}>
            保存地区
          </Button>
          {zonesDirty && (
            <button type="button" className="mc-mini-btn" onClick={() => setDraftZones(config.clock.zones)}>
              撤销未保存的更改
            </button>
          )}
          <span className="mc-dash-actions-hint">{zonesDirty ? "地区有未保存的更改" : "地区与已保存的一致"}</span>
        </div>
        </div>
      </ConfigSection>
      )}
    </div>
  );
}
