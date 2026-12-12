/**
 * 前端自测（React 新版）。
 * 旧版前端退役删除（归档 tag legacy-frontend-final）后，原先读旧 index.html /
 * prototype-api.ts / src/modules 的源码级断言全部失效，这里只保留对新版
 * 入口、路由、产品配置与搬入新版的两个小模块的检查。
 */
import { existsSync, readFileSync } from "node:fs";
import { strict as assert } from "node:assert";
import { calcLeadScore } from "./app/modules/lead-score.js";
import { safeRandomUUID } from "./app/modules/shared.js";
import { WHATSAPP_THEME_MESSAGE } from "./app/modules/whatsapp-theme.js";
import { shanghaiDateKey, shanghaiToday } from "./app/local-date.js";
import { escapeCsvCell, rowsToCsv } from "./utils/csv-escape.js";
import { groupTimelineItems } from "./app/components/timeline-group.js";
import { maskTokenTail, roleLabel, statusLabel } from "./app/labels.js";

const read = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
const exists = (rel: string) => existsSync(new URL(rel, import.meta.url));

let checked = 0;
function check(condition: unknown, message: string) {
  assert.ok(condition, message);
  checked += 1;
}

// 入口：单入口 index.html 即 React 新版，标题与挂载点正确。
const indexHtml = read("../index.html");
check(indexHtml.includes("<title>Anywhere_CRM</title>"), "index.html 标题应为 Anywhere_CRM");
check(indexHtml.includes('id="root"'), "index.html 应有 React 挂载点 #root");
check(indexHtml.includes("/src/app/main.tsx"), "index.html 应加载新版入口 main.tsx");
check(!exists("../app.html"), "app.html 已并入 index.html，不应再存在双入口");

// 旧版已删：这些文件回来说明旧前端被误恢复（要恢复请走 tag legacy-frontend-final）。
for (const gone of [
  "./prototype-api.ts",
  "./modules",
  "./customer-map.ts",
  "./planet.ts",
  "./prospect-radar.ts",
  "./integrations/integration-center.ts",
  "./integrations/local-runner-center.ts",
  "../public/assets/map"
]) {
  check(!exists(gone), `旧版文件不应存在：${gone}`);
}

// 构建配置：vite 单入口，网关不再做 app.html 覆盖 hack。
const viteConfig = read("../vite.config.ts");
check(!viteConfig.includes("app.html"), "vite 不应再引用 app.html 双入口");
const gatewayDockerfile = read("../../deploy/docker-compose/Dockerfile.gateway");
check(!gatewayDockerfile.includes("cp -f /usr/share/nginx/html/app.html"), "网关不应再覆盖 index.html");

// 产品配置与标题一致。
const productConfig = JSON.parse(read("../public/product-config.json")) as { productName?: string };
check(productConfig.productName === "Anywhere_CRM", "product-config 产品名应为 Anywhere_CRM");

// 路由：菜单层面的页面一个不少（旧版 56 入口已由新版路由覆盖）。
const router = read("./app/router.tsx");
for (const route of [
  "dashboard", "customers", "leads", "deals", "pool", "orders",
  "documents", "mail", "files", "whatsapp-plugin", "integration-center",
  "module-config", "ai-agent", "exams", "db-maintenance", "permission-audit"
]) {
  check(router.includes(`name: "${route}"`), `路由缺失：${route}`);
}

// WhatsApp 插件主题常量：与插件侧 HOST_THEME_MESSAGE 必须一致，改名断换肤。
check(WHATSAPP_THEME_MESSAGE === "goodjob:theme", "WhatsApp 主题消息常量名不得改");
const pluginTheme = read("../../whatsapp-plugin/src/web/theme.ts");
check(pluginTheme.includes(`HOST_THEME_MESSAGE = "${WHATSAPP_THEME_MESSAGE}"`), "插件侧主题常量与宿主不一致");
const whatsAppPluginPage = read("./app/pages/WhatsAppPlugin.tsx");
check(whatsAppPluginPage.includes("syncWhatsAppFrameTheme"), "WhatsApp 插件页应同步宿主主题");
check(whatsAppPluginPage.includes("appendHostThemeParams"), "WhatsApp 插件页首次装载应带主题参数");

// 搬入新版的两个小模块行为不变。
check(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/u.test(safeRandomUUID()), "safeRandomUUID 应生成 v4 UUID");
const strong = calcLeadScore({
  estimatedAmount: 200000, country: "德国", lastActivityAt: "刚刚",
  source: "官网", intent: "高"
} as never);
check(strong.total === 100, `强线索评分应为 100，实际 ${strong.total}`);
const weak = calcLeadScore({} as never);
check(weak.total > 0 && weak.total < strong.total, "空线索评分应低于强线索且不为 0");
check(weak.details.length === 5, "线索评分应有 5 个维度");

// 旧版独有依赖不应再出现在前端 package.json。
const frontendPkg = JSON.parse(read("../package.json")) as {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};
const allDeps = { ...frontendPkg.dependencies, ...frontendPkg.devDependencies };
for (const dep of ["echarts", "globe.gl", "d3-geo", "topojson-client", "world-atlas", "jspdf", "html2canvas", "i18n-iso-countries", "flag-icons"]) {
  check(!(dep in allDeps), `旧版独有依赖不应保留：${dep}`);
}

// xlsx 只许出现在 devDependencies（e2e 生成导入文件用），不进运行时包；
// 此前 e2e 靠 workspace hoist 借后端那份，未声明（治理第 2 批补声明）。
check(!("xlsx" in (frontendPkg.dependencies ?? {})), "xlsx 不应是前端运行时依赖");
check("xlsx" in (frontendPkg.devDependencies ?? {}), "xlsx 应声明为前端 devDependency（e2e 用）");

// 错误边界：页面层（key 随路由重置）+ 应用层两层都在，单页抛错不整站白屏。
const mainTsx = read("./app/main.tsx");
check(mainTsx.includes('variant="app"'), "main.tsx 应有应用层 ErrorBoundary");
check(mainTsx.includes("key={route.name}"), "页面层 ErrorBoundary 应随路由重置");
const errorBoundary = read("./app/components/ErrorBoundary.tsx");
check(errorBoundary.includes("getDerivedStateFromError"), "ErrorBoundary 应实现 getDerivedStateFromError");
check(errorBoundary.includes("重试本页"), "ErrorBoundary 应给重试入口");
// 部署后旧 chunk 自愈：认出动态 import 失败、整页刷新一次、冷却防循环。
const chunkReload = read("./app/chunk-reload.ts");
check(chunkReload.includes("Failed to fetch dynamically imported module"), "chunk 自愈应认动态 import 失败");
check(chunkReload.includes("vite:preloadError"), "chunk 自愈应监听 vite:preloadError");
check(chunkReload.includes("COOLDOWN_MS"), "chunk 自愈应有冷却防循环");
check(errorBoundary.includes("reloadOnceForChunkError"), "ErrorBoundary 遇 chunk 失败应整页刷新自愈");
check(mainTsx.includes("installChunkReloadGuard"), "main.tsx 应装 chunk 自愈守卫");
const uiAccess = read("./app/pages/UiAccess.tsx");
check(uiAccess.includes("部分开通"), "界面开通部分开通应有文字标签，不只靠颜色");
const ordersPage = read("./app/pages/Orders.tsx");
check(ordersPage.includes("一键标记完成"), "订单交付满 7/7 应有一键标记完成");
check(!ordersPage.includes("请编辑改状态"), "订单不应再让用户编辑改状态");

// 时区“今天”：上海凌晨 00:30（UTC 前一天 16:30）必须是当天，不是 UTC 昨天。
check(shanghaiToday(new Date("2026-12-10T16:30:00.000Z")) === "2026-12-11", "上海凌晨 00:30 的今天应是当天");
check(shanghaiDateKey("2026-12-11T15:59:00.000Z") === "2026-12-11", "上海 23:59 仍是当天");
check(shanghaiDateKey("2026-12-11T16:00:00.000Z") === "2026-12-12", "上海次日 00:00 翻日");

// CSV 公式注入：= + - @ 开头（及前导空白藏公式）导出必须加单引号前缀，
// 客户导出必须走 rowsToCsv，不能手拼。
for (const dangerous of ["=2+5", "+2+5", "-2+5", "@SUM(A1)", " =2+5", "\t=2+5", "=cmd|' /C calc'!A0"]) {
  check(escapeCsvCell(dangerous).startsWith("'"), `CSV 危险单元格未转义：${JSON.stringify(dangerous)}`);
}
check(escapeCsvCell("Nordic Tools AB") === "Nordic Tools AB", "普通 CSV 单元格不应被改");
const csvOut = rowsToCsv([["公司名称", "联系人"], ["=EVIL()", 'A "quoted", Co']]);
check(csvOut.includes(`"'=EVIL()"`), "rowsToCsv 应转义公式并引号包裹");
check(csvOut.includes(`"A ""quoted"", Co"`), "rowsToCsv 应转义内部引号防串列");
const systemDeep = read("./app/pages/deep/SystemDeep.tsx");
check(systemDeep.includes("rowsToCsv("), "客户 CSV 导出必须用 rowsToCsv（csv-escape）");
check(!systemDeep.includes('join(",")'), "SystemDeep 不应再手拼 CSV 行");
check(systemDeep.includes("检查更新失败"), "在线更新检查失败必须明确报错，不能显示已是最新");
check(systemDeep.includes('scope: "team"'), "发系统通知必须走 scope=team 真广播");

// 时间线降噪：连续同订单重复动态折叠一组，重要动态（跟进/WhatsApp）不折叠、断组。
{
  const mk = (id: string, type: string, title: string, content: string) =>
    ({ id, type, title, content, at: "2026-12-08T13:55:00" }) as never;
  const dup = Array.from({ length: 18 }, (_, i) => mk(`o${i}`, "order", "订单动态 · GJ-1", "更新订单条款/明细"));
  const groups = groupTimelineItems([
    mk("a1", "activity", "跟进记录", "确认样品"),
    mk("w1", "whatsapp", "WhatsApp 收到", "hi"),
    ...dup,
    mk("a2", "activity", "跟进记录", "确认样品"),
    mk("oX", "order", "订单动态 · GJ-1", "更新订单条款/明细"),
  ]);
  check(groups.length === 5, `时间线应折叠为 5 组，实际 ${groups.length}`);
  check(groups[2].items.length === 18, "18 条同订单重复动态应折叠为一组");
  check(groups[0].items.length === 1 && groups[1].items.length === 1, "跟进/WhatsApp 不得折叠");
  check(groups[4].items.length === 1, "被重要动态隔开的同类动态不得跨组吞并");
}

// 巡检 C 批：提成下线、未开通标记、人话标签、权限审计同源。
check(!router.includes('name: "commission"'), "提成已下线，路由不应再有 commission");
check(router.includes('label: "地图搜商家"'), "全球航线应改名为地图搜商家");
check(roleLabel("legacy_sales") === "业务员", "legacy_sales 应显示业务员");
check(roleLabel("finance") === "财务", "finance 应显示财务");
check(statusLabel("completed") === "已完成", "completed 应显示已完成");
check(statusLabel("mysql_polling") === "数据库轮询", "mysql_polling 应显示人话");
check(statusLabel("some_unknown_code") === "其他状态", "未知英文状态不得原样上屏");
check(!maskTokenTail("••••1234").includes("1234"), "令牌尾号不得显示");
for (const page of ["AutoFlow", "GlobalMap", "Cases", "Mail", "AiConfig", "Wecom", "LeadFinder", "LeadAds"]) {
  check(read(`./app/pages/${page}.tsx`).includes("NotEnabledNotice"), `${page} 应有未开通标记`);
}
const permAudit = read("./app/pages/PermissionAudit.tsx");
check(permAudit.includes("已授权 / 全部") && !permAudit.includes("permissionCount ?? 0"), "权限审计已授权与覆盖必须同源");
const layout = read("./app/components/Layout.tsx");
check(layout.includes("NAV_HIDDEN") && !layout.includes('"commission"'), "导航应去重且无提成入口");

// 全站跑通批（2026-12-12）：状态中文、入口齐全、未开通人话、计数口径。
check(statusLabel("pending_approval") === "待审批", "pending_approval 应显示待审批");
check(statusLabel("exported") === "已导出", "exported 应显示已导出");
check(read("./app/pages/Deals.tsx").includes("推进阶段："), "商机应有推进弹窗");
check(read("./app/pages/Approvals.tsx").includes("单据三方审批"), "审批中心应合并单据待审");
check(read("./app/pages/deep/DocumentDeep.tsx").includes("须先提交审批并集齐财务、销售主管、老板三票"), "单据未审批发送应说明原因");
check(read("./app/pages/Customers.tsx").includes("本范围共"), "客户计数应区分筛选与范围总数");
check(read("./app/pages/Exams.tsx").includes("开始答题"), "考试应有答题入口");
check(read("./app/pages/Competitors.tsx").includes("编辑竞争公司"), "竞争公司应有编辑入口");
check(read("./app/pages/Knowledge.tsx").includes("已归档，不能再发布/归档"), "知识库归档禁用应说明");
check(read("./app/pages/Exchange.tsx").includes("基础 URL（回调地址）"), "对接中心 URL 字段应指明");
check(read("./app/api.ts").includes("humanizeApiMessage"), "API 英文报错应统一中文");
check(permAudit.includes('timeZone: "Asia/Shanghai"'), "权限审计时间应统一上海时区");

console.log(JSON.stringify({ ok: true, checked }, null, 2));
