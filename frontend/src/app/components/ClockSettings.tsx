/**
 * 时钟卡内设置（2026-12-09）：仪表盘世界时间卡标题栏的齿轮入口。
 * 点齿轮弹出设置面板：切换样式、勾选显示地区、数字样式两个开关。
 * 写回走现成的 anywhere-module-config（localStorage）clock 字段，
 * 与模块化配置页共用同一份存储，不新建存储键、不走后端。
 * 样式（.clock-gear-btn / .clock-panel / .clock-style-* / .clock-zone-*
 * / .clock-switch* / .clock-panel-status）由 app.css 写，这里只挂类名。
 *
 * 浮层定位照抄 DatePicker 的 updatePosition 范式：position: fixed
 * （卡片 overflow: hidden，absolute 会被裁掉），面板宽 300px，锚在齿轮
 * 按钮下方、右边缘对齐齿轮右边缘；下方放不下且上方放得下时翻到上方；
 * 打开后定位，滚动（capture）/ 改尺寸时跟着齿轮走；点外面或按 Esc 关闭。
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { ICONS } from "./icons";
import { useToast } from "./Toast";
import { useModuleConfig } from "../modules/useModuleConfig";
import { applyModuleConfig, loadModuleConfig, matchPreset, saveModuleConfig } from "../modules/themes";
import { CLOCK_STYLES, visibleClockZones } from "../modules/clock-capacity";
import type { ClockConfig, ClockStyleId } from "../modules/clock-capacity";

export interface ClockSettingsProps {
  /** 卡片网格尺寸（w×h 格），容量与状态行用它算。 */
  rect: { w: number; h: number };
  /** 卡体内宽实测值（ClockCard 用 ResizeObserver 量 .clock-body 得到）；
   * 量不到时不传，容量回落 1920 模型。 */
  innerWidthPx?: number;
}

const PANEL_WIDTH = 300;

export function ClockSettings({ rect, innerWidthPx }: ClockSettingsProps) {
  const config = useModuleConfig();
  const toast = useToast();
  const clock = config.clock;
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const gearRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  // 有效地区 = zones 去掉 hidden 含有的时区；面板里的容量一律用有效地区数。
  const effectiveZones = visibleClockZones(clock);
  const visibleCount = effectiveZones.length;

  const updatePosition = () => {
    const el = gearRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const margin = 8;
    // 面板高度按实测取（内容随样式/开关行变化），量不到时按 360 估算。
    const panelH = panelRef.current?.getBoundingClientRect().height ?? 360;
    let top = r.bottom + 6;
    // 下方放不下、且上方放得下时，翻到齿轮上方。
    if (top + panelH > window.innerHeight - margin && r.top - 6 - panelH > margin) {
      top = r.top - 6 - panelH;
    }
    // 右边缘对齐齿轮右边缘，左右不出视口。
    const left = Math.max(margin, Math.min(r.right - PANEL_WIDTH, window.innerWidth - PANEL_WIDTH - margin));
    setPos({ top, left });
  };

  // 打开后定位；滚动/改尺寸时跟着齿轮走；样式切换改了面板高度时重定位。
  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener("scroll", updatePosition, true);
    window.addEventListener("resize", updatePosition);
    return () => {
      window.removeEventListener("scroll", updatePosition, true);
      window.removeEventListener("resize", updatePosition);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, clock.style]);

  // 点外面（mousedown 判 panelRef / gearRef 之外）或按 Esc 关闭。
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (panelRef.current?.contains(target)) return;
      if (gearRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  /**
   * 写回：照抄 ModuleConfig.applyChange——base 用 loadModuleConfig()
   * 现读，clock 换成 nextClock，preset 重算，apply + save + toast。
   * nextClock 必须从当前 config.clock 展开，hidden 字段随每次写回一起保留。
   */
  function applyChange(nextClock: ClockConfig, message?: string) {
    const base = loadModuleConfig();
    const next = { ...base, clock: nextClock, preset: matchPreset({ ...base, clock: nextClock }) };
    applyModuleConfig(next);
    saveModuleConfig(next);
    if (message) toast.success(message);
  }

  /** 切换样式：toast 文案与 ModuleConfig.handleClockStyle 一字相同；
   * m、n 用有效地区数算；切换后面板不关闭（用户可能连续换着看）。 */
  function handleStyle(id: ClockStyleId) {
    if (id === clock.style) return;
    const nextClock = { ...clock, style: id };
    const m = visibleClockZones(nextClock).length;
    const label = CLOCK_STYLES.find((s) => s.id === id)?.label ?? id;
    const message = `已切换为${label}，已选 ${m} 个地区全部显示`;
    applyChange(nextClock, message);
  }

  /** 勾选切换只改 hidden 数组：勾上 = 从 hidden 移除，取消 = 加入 hidden。
   * 静默即时生效（不弹 toast），不删 zones、不改顺序。 */
  function toggleZone(tz: string) {
    const hidden = new Set(clock.hidden);
    if (hidden.has(tz)) hidden.delete(tz);
    else hidden.add(tz);
    applyChange({ ...clock, hidden: [...hidden] });
  }

  /** 数字样式的两个开关：toast 文案与 ModuleConfig.handleClockToggle 相同。 */
  function handleToggle(key: "hour12" | "showSeconds") {
    const nextValue = !clock[key];
    applyChange(
      { ...clock, [key]: nextValue },
      key === "hour12"
        ? nextValue
          ? "已切换为 12 小时制"
          : "已切换为 24 小时制"
        : nextValue
          ? "数字时钟已显示秒"
          : "数字时钟已隐藏秒",
    );
  }

  const hiddenSet = new Set(clock.hidden);
  const overCount = 0;

  return (
    <>
      <button
        ref={gearRef}
        type="button"
        className="clock-gear-btn"
        aria-label="时钟设置"
        title="时钟设置"
        aria-expanded={open}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
      >
        {ICONS.settings({ size: 16 })}
      </button>
      {open && (
        <div
          ref={panelRef}
          className="clock-panel"
          role="dialog"
          aria-label="时钟设置"
          style={{ position: "fixed", top: pos.top, left: pos.left }}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
        >
          <p className="clock-panel-title">时钟样式</p>
          <div className="clock-style-grid">
            {CLOCK_STYLES.map((opt) => (
              <button
                key={opt.id}
                type="button"
                className={`clock-style-opt${clock.style === opt.id ? " is-selected" : ""}`}
                aria-pressed={clock.style === opt.id}
                onClick={() => handleStyle(opt.id)}
              >
                <span className="clock-style-opt-name">{opt.label}</span>
                <span className="clock-style-opt-hint">{opt.hint}</span>
              </button>
            ))}
          </div>

          <p className="clock-panel-title">显示地区</p>
          {clock.zones.length === 0 ? (
            <p className="clock-zone-empty">暂无地区，请在模块化配置里添加</p>
          ) : (
            <div className="clock-zone-list">
              {clock.zones.map((zone) => (
                <label key={zone.tz} className="clock-zone-row">
                  <input
                    type="checkbox"
                    className="clock-zone-check"
                    checked={!hiddenSet.has(zone.tz)}
                    aria-label={`${zone.name}显示开关`}
                    onChange={() => toggleZone(zone.tz)}
                  />
                  <span className="clock-zone-name">{zone.name}</span>
                  <span className="clock-zone-tz">{zone.tz}</span>
                </label>
              ))}
            </div>
          )}

          {clock.style === "digital" && (
            <div className="clock-switch-row">
              <button
                type="button"
                className={`clock-switch${clock.hour12 ? " is-on" : ""}`}
                aria-pressed={clock.hour12}
                onClick={() => handleToggle("hour12")}
              >
                {clock.hour12 ? "12 小时" : "24 小时"}
              </button>
              <button
                type="button"
                className={`clock-switch${clock.showSeconds ? " is-on" : ""}`}
                aria-pressed={clock.showSeconds}
                onClick={() => handleToggle("showSeconds")}
              >
                {clock.showSeconds ? "显示秒" : "隐藏秒"}
              </button>
            </div>
          )}

          <p className={`clock-panel-status${overCount > 0 ? " is-warn" : ""}`}>
            共 {clock.zones.length} 个地区，已选显示 {effectiveZones.length} 个（卡片内可滚动）
          </p>
        </div>
      )}
    </>
  );
}
