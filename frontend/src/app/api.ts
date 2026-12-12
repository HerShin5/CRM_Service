import { clearSensitiveLocalStorage } from "../utils/session-cleanup";
import { clearQueryCache } from "./query-cache";

/**
 * Service CRM 新前端数据层：仿 Refine 的 dataProvider 契约。
 * 所有后端通信只走这里；页面禁止直接 fetch。
 *
 * 认证与旧前端 `modules/ui.ts` 的 api() 一字不差：
 * 同源 Cookie 会话 + 写操作带 x-csrf-token（gj_csrf）；401 → 回登录页。
 */

function cookieValue(name: string): string {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? decodeURIComponent(match[1]) : "";
}

/** 写操作要带的 CSRF token（gj_csrf Cookie）。上传走 XHR（要拿真实进度）时也用它。 */
export function getCsrfToken(): string {
  return cookieValue("gj_csrf");
}

/** 未就绪/英文报错统一人话：未装工具、未配置一律标「未开通」，不甩 ENOENT/codebuddy。 */
export function humanizeApiMessage(message: string): string {
  const m = String(message || "");
  if (/ENOENT|codebuddy|spawn .*not found|command not found/i.test(m)) {
    return "该功能未开通：服务器上还没装好/没配好需要的本地工具，配好后才能用；其他功能不受影响。";
  }
  if (/Scrapling 未安装|Agent-Reach 未安装|未安装.*(pip|install)/i.test(m)) {
    return "该功能未开通：服务器上还没装需要的工具，装好后才能用；其他功能不受影响。";
  }
  if (/^Invalid input/i.test(m)) return "请检查填写内容：有必填项还没填或格式不正确。";
  if (/^Failed to fetch|NetworkError|Load failed/i.test(m)) return "连接服务失败，请检查网络后重试。";
  return m;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/**
 * 请求超时：读（GET）8 秒、写 30 秒（导入/同步等慢操作可传 timeoutMs 放宽）。
 * 2026-12-12 发货页实测：一次请求在网络上挂满旧的 30 秒超时才自动重试成功，
 * 页面干转半分钟。读请求 8 秒没回来就重试/报错，不让用户干等。
 */
const API_READ_TIMEOUT_MS = 8_000;
const API_WRITE_TIMEOUT_MS = 30_000;

export async function apiClient<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs, ...fetchInit } = init;
  const method = (init.method || "GET").toUpperCase();
  const csrfToken = cookieValue("gj_csrf");
  const controller = new AbortController();
  const limit = timeoutMs ?? (method === "GET" ? API_READ_TIMEOUT_MS : API_WRITE_TIMEOUT_MS);
  const timeout = window.setTimeout(() => controller.abort(), limit);
  let response: Response;
  try {
    response = await fetch(path, {
      ...fetchInit,
      signal: controller.signal,
      credentials: "same-origin",
      headers: {
        "content-type": "application/json",
        ...(!["GET", "HEAD", "OPTIONS"].includes(method) && csrfToken
          ? { "x-csrf-token": csrfToken }
          : {}),
        ...(fetchInit.headers || {}),
      },
    });
  } catch (err) {
    // 中止可能是 30 秒超时，也可能是浏览器/路由切换时取消了请求。
    // 只认 instanceof DOMException 会漏掉跨 realm 的 AbortError，
    // 原样透出就是用户看到的 "signal is aborted without reason"，所以按名字认。
    if (
      err instanceof DOMException ? err.name === "AbortError"
      : !!err && typeof err === "object" && "name" in err && (err as { name?: unknown }).name === "AbortError"
    ) {
      throw new ApiError(408, `请求超时（${Math.round(limit / 1000)} 秒），请检查网络后重试`);
    }
    throw err;
  } finally {
    window.clearTimeout(timeout);
  }
  if (!response.ok) {
    const body = await response.json().catch(() => ({ message: "请求失败" }));
    if (response.status === 401 && path !== "/api/auth/login") {
      // 会话过期被踢：localStorage 和内存里的 useQuery 缓存都要清。
      // 只清前者的话，同标签页换账号登录后会先看到上一账号的客户/线索
      // （缓存 key 不含用户）；主动登出有整页 reload，唯独这条路漏。
      clearSensitiveLocalStorage();
      clearQueryCache(false);
      window.location.hash = "#/login";
    }
    throw new ApiError(response.status, humanizeApiMessage((body as { message?: string }).message || "请求失败"));
  }
  if (path === "/api/auth/login") {
    // 登录成功再清一次：兜住没走 401 就换账号的路径（如会话被服务端
    // 换掉、或在登录页直接换人登录）。此时新账号还没取过数，清表无损；
    // 同用户正常使用不走登录接口，缓存不受影响。
    clearQueryCache(false);
  }
  return response.json() as Promise<T>;
}

/* ===================== 类型（与后端 types.ts 对齐的最小子集） ===================== */

export interface User {
  id: string;
  name: string;
  email: string;
  username?: string;
  managerId?: string;
  department?: string;
  role: string;
  teamId: string;
}

/** 成员：姓名（真实姓名）/ 用户名（登录用）/ 邮箱 / 角色 / 部门 / 上级经理 / 状态 */
export interface Member {
  id: string;
  name: string;
  username?: string;
  email: string;
  role: string;
  teamId: string;
  department?: string;
  managerId?: string;
  status: "active" | "disabled" | "pending";
  expiresAt?: string;
  expired?: boolean;
  daysLeft?: number | null;
}

export const DEPARTMENTS = ["销售", "运营", "财务", "人事", "管理层"] as const;

export const MEMBER_ROLES: { value: string; label: string }[] = [
  { value: "sales", label: "业务员" },
  { value: "manager", label: "销售主管" },
  { value: "admin", label: "公司管理员" },
  { value: "finance", label: "财务" },
];

/** 客户首选联系方式 */
export type CustomerContactMethod = "whatsapp" | "telegram" | "wecom" | "phone" | "email";

export const CONTACT_METHODS: { value: CustomerContactMethod; label: string; placeholder: string }[] = [
  { value: "whatsapp", label: "WhatsApp", placeholder: "+971…" },
  { value: "telegram", label: "Telegram", placeholder: "@username" },
  { value: "wecom", label: "企业微信", placeholder: "企业微信号" },
  { value: "phone", label: "电话", placeholder: "电话号码" },
  { value: "email", label: "邮箱", placeholder: "name@company.com" },
];

/** 客户来源（可留空） */
export const CUSTOMER_SOURCES = ["展会", "网络搜索", "朋友介绍", "TikTok", "Instagram", "WhatsApp", "其他"] as const;

export interface Customer {
  id: string;
  company: string;
  companyFullName?: string;
  country: string;
  contact: string;
  whatsapp?: string;
  wechat?: string;
  contactMethod?: CustomerContactMethod;
  telegram?: string;
  phone?: string;
  email?: string;
  customerNumber?: string;
  stage: string;
  amount: number;
  health: number;
  source: string;
  grade: "S" | "A" | "B" | "C" | "D";
  /** 多标签：如 VIP 客户、TÜV 认证、DDP 需求。 */
  tags?: string[];
  lifecycleStatus: "open" | "won";
  ownerId: string;
  teamId: string;
  updatedAt?: string;
  /** 进入公池时间（后端 Customer.releasedAt；释放进公池时写，公池客户才有）。 */
  releasedAt?: string;
  /** 最近一次从公池认领的时间（后端 Customer.claimedAt；直接新建、从未进过公池的客户没有）。 */
  claimedAt?: string;
  /** 公池状态（后端 Customer.poolStatus）：public = 在公池待认领，owned = 有归属。 */
  poolStatus?: "owned" | "public";
}

export interface Lead {
  id: string;
  company: string;
  country: string;
  contact?: string;
  email?: string;
  phone?: string;
  source: string;
  /** 来源渠道：如 scrapling、website、表单线索等（智能评分用）。 */
  sourceChannel?: string;
  /** 意向：高 / 中 / 低（智能评分用）。 */
  intent?: string;
  /** 预估金额（智能评分用）。 */
  estimatedAmount?: number;
  /** 最近活动时间：ISO 日期，或“刚刚”这种相对时间（智能评分用）。 */
  lastActivityAt?: string;
  status?: string;
  ownerId: string;
  teamId: string;
  deletedAt?: string | null;
  createdAt?: string;
}

export type DealStage = "询盘" | "已联系" | "已报价" | "样品" | "谈判" | "成交" | "丢单";
export const DEAL_STAGES: DealStage[] = ["询盘", "已联系", "已报价", "样品", "谈判", "成交", "丢单"];

export interface Deal {
  id: string;
  customerId: string;
  title: string;
  stage: DealStage;
  product: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  currency: string;
  ownerId: string;
  teamId: string;
  nextAction?: string;
  nextActionAt?: string;
  expectedCloseAt?: string;
  /** 最后一次阶段变更时间（后端原样返回；仪表盘“本月进入该阶段”统计用）。 */
  stageChangedAt?: string;
  /** 成交时间（进入“成交”阶段时写入；仪表盘“本月成交”统计用）。 */
  closedAt?: string;
  /** 归档时间；活跃商机口径排除已归档（与商机/报表一致）。 */
  archivedAt?: string;
}

export interface MailTemplate {
  id: string;
  name: string;
  category: "development" | "follow_up" | "quotation" | "general";
  language: string;
  subject: string;
  body: string;
  usageCount: number;
}

export interface FileCenterStats {
  totalFiles?: number;
  totalSize?: number;
  byCategory?: { category: string; count: number }[];
  recentUploads?: number;
  [key: string]: unknown;
}

export interface StewardMessage {
  role: "user" | "assistant";
  text: string;
  actions?: { label: string; confirmToken?: string }[];
}

/** Scrapling 抓取结果（后端 /api/scrapling/scrape）。 */
export interface ScraplingResult {
  url: string;
  title: string;
  description: string;
  emails: string[];
  phones: string[];
  links: string[];
  matches: Record<string, { text: string; href: string; emails: string[]; phones: string[] }[]>;
  durationMs: number;
}

/** Agent-Reach 平台搜索结果（后端 /api/agent-reach/search）。 */
export interface AgentReachResult {
  platform: string;
  query: string;
  items: { title: string; url: string; snippet: string }[];
  rawText: string;
  durationMs: number;
}

/* ---- 优化第二批：客户详情 / 保存视图 / 全局搜索（后端 customer-detail.ts） ---- */

export type TimelineType = "activity" | "email" | "whatsapp" | "deal" | "order" | "payment";
export interface TimelineItem {
  id: string;
  type: TimelineType;
  title: string;
  content: string;
  at: string;
  direction?: "inbound" | "outbound";
  meta?: Record<string, unknown>;
}
export interface CustomerDetail {
  customer: Customer & { ownerName?: string };
  timeline: TimelineItem[];
  deals: {
    items: { id: string; title: string; stage: string; amount: number; currency: string; product?: string; nextAction?: string; nextActionAt?: string; expectedCloseAt?: string }[];
    summary: { count: number; activeCount: number; wonCount: number; activeAmountByCurrency: Record<string, number>; wonAmountByCurrency: Record<string, number> };
  };
  orders: {
    items: { id: string; orderNo: string; companyOrderNo?: string; status: string; amount: number; currency: string; createdAt?: string; expectedShipAt?: string }[];
    summary: { count: number; activeCount: number; amountByCurrency: Record<string, number> };
  };
  meta: { whatsappIncluded: boolean; whatsappSource: "stored"; timelineTotal: number; timelineLimit?: number; financeView: boolean };
}
export type SavedViewFilters = Record<string, string | boolean | string[]>;
export interface SavedView {
  id: string;
  name: string;
  scope: "customers" | "leads";
  filters: SavedViewFilters;
  createdAt: string;
}
export interface GlobalSearchItem { id: string; title: string; subtitle: string; path: string }
export interface GlobalSearchResult {
  q: string;
  customers: GlobalSearchItem[];
  leads: GlobalSearchItem[];
  deals: GlobalSearchItem[];
  orders: GlobalSearchItem[];
  files: GlobalSearchItem[];
}

/* ===================== dataProvider：资源方法组 ===================== */

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== undefined) sp.set(k, String(v));
  const s = sp.toString();
  return s ? `?${s}` : "";
}

export const api = {
  auth: {
    me: () => apiClient<{ user: User }>("/api/auth/me"),
  },
  members: {
    list: () => apiClient<{ accounts: Member[] }>("/api/accounts"),
    create: (body: { name: string; username?: string; email?: string; password: string; role: string; managerId?: string; department?: string }) =>
      apiClient<{ account: Member }>("/api/accounts", { method: "POST", body: JSON.stringify(body) }),
    update: (id: string, body: Partial<{ name: string; username: string; email: string; role: string; managerId: string; department: string; status: "active" | "disabled" | "pending" }>) =>
      apiClient<{ account: Member }>(`/api/accounts/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    // 4B-2 成员审批（2026-12-08）：批准 pending → active；驳回直接删除账号。
    approve: (id: string) =>
      apiClient<{ account: Member }>(`/api/accounts/${id}/approve`, { method: "POST" }),
    reject: (id: string) =>
      apiClient<{ ok: boolean }>(`/api/accounts/${id}/reject`, { method: "POST" }),
    setPassword: (id: string, password: string) =>
      apiClient<{ account: Member }>(`/api/accounts/${id}/password`, { method: "PATCH", body: JSON.stringify({ password }) }),
    disable: (id: string) =>
      apiClient<{ account: Member }>(`/api/accounts/${id}/disable`, { method: "PATCH" }),
    remove: (id: string) =>
      apiClient<{ ok: boolean }>(`/api/accounts/${id}`, { method: "DELETE" }),
  },
  customers: {
    list: (scope: "mine" | "public" | "team" = "mine") =>
      apiClient<{ customers: Customer[] }>(`/api/customers${qs({ scope })}`),
    create: (body: Partial<Customer>) =>
      apiClient<{ customer: Customer }>("/api/customers", { method: "POST", body: JSON.stringify(body) }),
    update: (id: string, body: Partial<Customer>) =>
      apiClient<{ customer: Customer }>(`/api/customers/${id}`, { method: "PATCH", body: JSON.stringify(body) }),
    claim: (id: string) =>
      apiClient<{ customer: Customer }>(`/api/customers/${id}/claim`, { method: "POST" }),
    release: (id: string, reason: string) =>
      apiClient<{ customer: Customer }>(`/api/customers/${id}/release`, {
        method: "POST",
        body: JSON.stringify({ reason }),
      }),
  },
  leads: {
    list: () => apiClient<{ leads: Lead[] }>("/api/leads"),
    assign: (id: string, memberId: string) =>
      apiClient(`/api/leads/${id}/assign`, { method: "POST", body: JSON.stringify({ memberId }) }),
  },
  deals: {
    list: () => apiClient<{ deals: Deal[]; events: unknown[] }>("/api/deals"),
  },
  mailTemplates: {
    list: () => apiClient<{ templates: MailTemplate[] }>("/api/mail-templates"),
    create: (body: Partial<MailTemplate>) =>
      apiClient<{ template: MailTemplate }>("/api/mail-templates", { method: "POST", body: JSON.stringify(body) }),
    render: (id: string, variables: Record<string, string>) =>
      apiClient<{ subject: string; body: string }>(`/api/mail-templates/${id}/render`, {
        method: "POST",
        body: JSON.stringify({ variables }),
      }),
  },
  fileCenter: {
    stats: () => apiClient<FileCenterStats>("/api/file-center/stats"),
  },
  autoSearch: {
    configs: () => apiClient<{ configs: unknown[] }>("/api/auto-search/configs"),
    stats: () => apiClient<Record<string, unknown>>("/api/auto-search/stats"),
  },
  scrapling: {
    status: () => apiClient<{ available: boolean; enabled: boolean; message: string }>("/api/scrapling/status"),
    scrape: (body: { url: string; selectors?: { name: string; css: string }[]; country?: string; useStealth?: boolean; limit?: number }) =>
      apiClient<{ result: ScraplingResult }>("/api/scrapling/scrape", { method: "POST", body: JSON.stringify(body) }),
    scrapeAndSync: (body: { url: string; selectors?: { name: string; css: string }[]; country?: string; useStealth?: boolean; limit?: number }) =>
      apiClient<{ result: ScraplingResult; created: number; duplicates: number; total: number; leads: { id: string; company: string; duplicate: boolean }[] }>("/api/scrapling/scrape-and-sync", { method: "POST", body: JSON.stringify(body) }),
  },
  agentReach: {
    status: () => apiClient<{ available: boolean; enabled: boolean; platforms: string[]; message: string }>("/api/agent-reach/status"),
    channels: () => apiClient<{ channels: { id: string; label: string; note: string; available: boolean }[] }>("/api/agent-reach/channels"),
    search: (body: { platform: string; query: string; limit?: number }) =>
      apiClient<{ result: AgentReachResult }>("/api/agent-reach/search", { method: "POST", body: JSON.stringify(body) }),
    read: (url: string) =>
      apiClient<{ result: { url: string; content: string; durationMs: number } }>("/api/agent-reach/read", { method: "POST", body: JSON.stringify({ url }) }),
  },
  translation: {
    history: (limit = 20) =>
      apiClient<{ records: unknown[] }>(`/api/translation/history${qs({ limit })}`),
  },
  aiSteward: {
    chat: async (text: string) => {
      const r = await apiClient<{ execution?: { resultSummary?: string; confirmToken?: string; id?: string; intent?: string }; message?: string }>(
        "/api/ai-steward/chat",
        { method: "POST", body: JSON.stringify({ message: text }) },
      );
      return {
        reply: r.execution?.resultSummary || r.message || "已处理。",
        intent: r.execution?.intent,
        confirmToken: r.execution?.confirmToken,
        executionId: r.execution?.id,
      };
    },
    confirm: (confirmToken: string, confirmed: boolean) =>
      apiClient<{ ok: boolean; message?: string }>("/api/ai-steward/confirm", {
        method: "POST",
        body: JSON.stringify({ confirmToken, confirmed }),
      }),
    executions: () => apiClient<{ executions: unknown[] }>("/api/ai-steward/executions"),
  },
};
