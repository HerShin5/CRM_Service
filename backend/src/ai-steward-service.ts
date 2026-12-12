/**
 * AI 管家 "大内总管" 服务 (AI Steward Service)
 *
 * 第三批功能 - CRM 完善 (Batch 3)
 * 参考 Kevin 视频 #28、#27：大内总管上线、AI 管家自然语言操作
 *
 * 功能：
 * - 自然语言操作 CRM："帮我找一下上周联系过的客户"、"给张三发个邮件"
 * - 理解用户意图，执行相应操作
 * - 支持查询、创建、更新、删除客户、线索、商机
 * - 危险操作前确认，操作后反馈结果
 *
 * 安全注意：
 * - 所有操作按 teamId 隔离，跨租户一律拒绝
 * - 删除/批量操作必须经用户二次确认（confirmToken 机制）
 * - AI 提示词注入防护：用户输入经转义后才拼入提示词
 * - 操作审计：所有 AI 执行的操作写入审计日志
 * - 成本控制：单次对话 AI 调用上限，防止成本放大攻击
 */

import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { SessionUser } from "./types.js";
import { callAiModel } from "./ai-model-runtime.js";
import { getAiConfig } from "./server-core.js";
import {
  persistModuleRecord,
  registerModuleStateLoader
} from "./module-state-persistence.js";

// ============================================================
// 类型定义
// ============================================================

export type StewardIntent =
  | "query_customers"      // 查询客户
  | "query_leads"          // 查询线索
  | "query_deals"          // 查询商机
  | "create_customer"      // 创建客户
  | "update_customer"      // 更新客户
  | "delete_customer"      // 删除客户
  | "query_followups"      // 查询跟进记录
  | "create_followup"      // 创建跟进
  | "send_email"           // 发送邮件
  | "query_stats"          // 查询统计
  | "unknown";             // 无法识别

export type StewardRiskLevel = "safe" | "confirm" | "dangerous";

export interface StewardParsedIntent {
  intent: StewardIntent;
  /** 置信度 0-1 */
  confidence: number;
  /** 提取的参数 */
  params: Record<string, unknown>;
  /** 风险等级 */
  riskLevel: StewardRiskLevel;
  /** 给用户的确认文案（危险操作） */
  confirmMessage?: string;
  /** AI 的理解说明 */
  explanation: string;
}

export interface StewardExecutionResult {
  id: string;
  teamId: string;
  userId: string;
  /** 用户原始指令 */
  instruction: string;
  /** 解析出的意图 */
  intent: StewardIntent;
  /** 是否需要确认 */
  needsConfirm: boolean;
  /** 确认令牌（危险操作） */
  confirmToken?: string;
  /** 执行状态 */
  status: "pending_confirm" | "executed" | "failed" | "cancelled";
  /** 执行结果摘要 */
  resultSummary?: string;
  /** 返回的数据 */
  resultData?: unknown;
  /** 错误信息 */
  error?: string;
  createdAt: string;
  executedAt?: string;
}

export interface StewardConversation {
  id: string;
  teamId: string;
  userId: string;
  messages: StewardMessage[];
  createdAt: string;
  updatedAt: string;
}

export interface StewardMessage {
  role: "user" | "assistant" | "system";
  content: string;
  timestamp: string;
  executionId?: string;
}

// ============================================================
// 内存存储（后续迁移到 MySQL）
// ============================================================

const executions = new Map<string, StewardExecutionResult>();
const conversations = new Map<string, StewardConversation>();
// P0-3 FIX (2026-12-06): Pending confirms now carry the executionId, so the
// confirm route can update the execution record to executed/failed. Previously
// the confirm handler had no link to the execution and never updated it.
const pendingConfirms = new Map<string, StewardParsedIntent & { instruction: string; user: SessionUser; executionId: string }>();

// 止血第 1 件：执行记录/对话 write-through 落库（module_state_records），
// 重启灌回。pendingConfirms 含确认令牌与用户快照，故意不落库：
// 重启后待确认操作失效、需重新发起。confirmToken 也不进落库 payload。
const STEWARD_EXECUTIONS = "ai_steward_executions";
const STEWARD_CONVERSATIONS = "ai_steward_conversations";

function persistExecution(exec: StewardExecutionResult) {
  persistModuleRecord(
    STEWARD_EXECUTIONS,
    exec.id,
    exec.teamId,
    exec as unknown as Record<string, unknown>,
    ["confirmToken"]
  );
}

function persistConversation(conv: StewardConversation) {
  persistModuleRecord(
    STEWARD_CONVERSATIONS,
    conv.id,
    conv.teamId,
    conv as unknown as Record<string, unknown>
  );
}

registerModuleStateLoader("ai-steward", async (load) => {
  for (const record of await load(STEWARD_EXECUTIONS)) {
    const exec = record.payload as unknown as StewardExecutionResult;
    if (!exec?.id) continue;
    if (exec.status === "pending_confirm") {
      exec.status = "cancelled";
      exec.error = "服务重启，待确认操作已失效，请重新发起";
      persistExecution(exec);
    }
    executions.set(exec.id, exec);
  }
  for (const record of await load(STEWARD_CONVERSATIONS)) {
    const conv = record.payload as unknown as StewardConversation;
    if (conv?.id) conversations.set(conv.id, conv);
  }
});

// ============================================================
// 意图识别提示词
// ============================================================

const INTENT_SYSTEM_PROMPT = `你是 CRM 系统的 AI 管家"大内总管"，负责理解用户的自然语言指令并解析为结构化操作。

支持的操作类型：
- query_customers: 查询客户（按名称、公司、时间、状态等）
- query_leads: 查询线索
- query_deals: 查询商机
- create_customer: 创建新客户
- update_customer: 更新客户信息
- delete_customer: 删除客户（危险操作）
- query_followups: 查询跟进记录
- create_followup: 创建跟进记录
- send_email: 发送邮件（需确认）
- query_stats: 查询统计数据（客户数、商机金额等）
- unknown: 无法识别的指令

输出 JSON 格式：
{
  "intent": "操作类型",
  "confidence": 0.0-1.0,
  "params": {"提取的参数，如 name, company, timeRange 等"},
  "riskLevel": "safe|confirm|dangerous",
  "explanation": "用中文简要说明理解"
}

风险等级规则：
- safe: 纯查询操作
- confirm: 创建、更新、发送邮件（需用户确认）
- dangerous: 删除、批量操作（必须二次确认）

注意：
- 只输出 JSON，不要输出其他内容
- params 中的值必须是字符串、数字或布尔值，不要嵌套对象
- 时间表达要转换为标准格式，如 "上周" -> {"timeRange": "last_week"}`;

// ============================================================
// 意图解析
// ============================================================

/** 转义用户输入，防止提示词注入 */
function escapeForPrompt(input: string): string {
  return input
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, "\\n")
    .slice(0, 2000); // 长度上限
}

export async function parseStewardIntent(
  instruction: string,
  user: SessionUser
): Promise<StewardParsedIntent> {
  const config = getAiConfig(user);
  if (!config?.enabled || !config.apiKey) {
    throw new Error("AI 管家未开通：还没配置 AI 模型，配好后才能用一句话操作 CRM；其他功能不受影响。");
  }

  const escaped = escapeForPrompt(instruction);
  const prompt = `${INTENT_SYSTEM_PROMPT}\n\n用户指令："${escaped}"\n\n请输出 JSON：`;

  const result = await callAiModel(config, prompt, 2000);
  const text = result.trim();

  // 提取 JSON（可能被 markdown 包裹）
  const jsonMatch = text.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return {
      intent: "unknown",
      confidence: 0,
      params: {},
      riskLevel: "safe",
      explanation: "无法理解您的指令，请换个说法试试",
    };
  }

  try {
    const parsed = JSON.parse(jsonMatch[0]) as {
      intent?: string;
      confidence?: number;
      params?: Record<string, unknown>;
      riskLevel?: string;
      explanation?: string;
    };

    const validIntents: StewardIntent[] = [
      "query_customers", "query_leads", "query_deals",
      "create_customer", "update_customer", "delete_customer",
      "query_followups", "create_followup", "send_email",
      "query_stats", "unknown",
    ];
    const intent = validIntents.includes(parsed.intent as StewardIntent)
      ? (parsed.intent as StewardIntent)
      : "unknown";

    const riskLevel: StewardRiskLevel =
      parsed.riskLevel === "dangerous" ? "dangerous"
      : parsed.riskLevel === "confirm" ? "confirm"
      : "safe";

    // 危险操作强制标记
    let finalRisk = riskLevel;
    if (intent === "delete_customer") finalRisk = "dangerous";
    if (intent === "create_customer" || intent === "update_customer" || intent === "send_email") {
      if (finalRisk === "safe") finalRisk = "confirm";
    }

    return {
      intent,
      confidence: typeof parsed.confidence === "number" ? Math.min(1, Math.max(0, parsed.confidence)) : 0.5,
      params: parsed.params ?? {},
      riskLevel: finalRisk,
      explanation: parsed.explanation ?? "已理解您的指令",
    };
  } catch {
    return {
      intent: "unknown",
      confidence: 0,
      params: {},
      riskLevel: "safe",
      explanation: "解析指令时出错，请换个说法试试",
    };
  }
}

// ============================================================
// 执行操作（查询类 - 安全）
// ============================================================

export interface StewardQueryContext {
  getCustomers: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getLeads: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getDeals: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getFollowups: (filters: Record<string, unknown>) => Promise<unknown[]>;
  getStats: () => Promise<Record<string, unknown>>;
}

export async function executeStewardQuery(
  parsed: StewardParsedIntent,
  ctx: StewardQueryContext
): Promise<{ summary: string; data: unknown }> {
  switch (parsed.intent) {
    case "query_customers": {
      const data = await ctx.getCustomers(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      return {
        summary: `找到 ${list.length} 个客户`,
        data: list.slice(0, 20), // 最多返回 20 条
      };
    }
    case "query_leads": {
      const data = await ctx.getLeads(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      return {
        summary: `找到 ${list.length} 个线索`,
        data: list.slice(0, 20),
      };
    }
    case "query_deals": {
      const data = await ctx.getDeals(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      return {
        summary: `找到 ${list.length} 个商机`,
        data: list.slice(0, 20),
      };
    }
    case "query_followups": {
      const data = await ctx.getFollowups(parsed.params);
      const list = data as Array<Record<string, unknown>>;
      return {
        summary: `找到 ${list.length} 条跟进记录`,
        data: list.slice(0, 20),
      };
    }
    case "query_stats": {
      const data = await ctx.getStats();
      return {
        summary: "统计数据如下",
        data,
      };
    }
    default:
      return { summary: "该操作需要确认后执行", data: null };
  }
}

// ============================================================
// 执行记录管理
// ============================================================

export function createStewardExecution(
  instruction: string,
  parsed: StewardParsedIntent,
  user: SessionUser
): StewardExecutionResult {
  const id = randomUUID();
  const now = new Date().toISOString();

  const needsConfirm = parsed.riskLevel !== "safe";
  let confirmToken: string | undefined;
  if (needsConfirm) {
    confirmToken = randomUUID();
    pendingConfirms.set(confirmToken, { ...parsed, instruction, user, executionId: id });
    // 10 分钟过期
    setTimeout(() => pendingConfirms.delete(confirmToken!), 10 * 60 * 1000);
  }

  const exec: StewardExecutionResult = {
    id,
    teamId: user.teamId,
    userId: user.id,
    instruction,
    intent: parsed.intent,
    needsConfirm,
    confirmToken,
    status: needsConfirm ? "pending_confirm" : "executed",
    createdAt: now,
  };

  // 生成确认文案
  if (parsed.riskLevel === "dangerous") {
    exec.resultSummary = `⚠️ 危险操作：${parsed.explanation}。请确认是否执行？`;
  } else if (parsed.riskLevel === "confirm") {
    exec.resultSummary = `请确认：${parsed.explanation}`;
  }

  executions.set(id, exec);
  persistExecution(exec);
  return exec;
}

export function getStewardExecution(id: string, teamId: string): StewardExecutionResult | undefined {
  const exec = executions.get(id);
  if (!exec || exec.teamId !== teamId) return undefined;
  return exec;
}

export function getPendingConfirm(token: string): (StewardParsedIntent & { instruction: string; user: SessionUser; executionId: string }) | undefined {
  return pendingConfirms.get(token);
}

/** 更新执行记录状态（确认执行后由 confirm 路由调用）。 */
export function updateStewardExecution(
  id: string,
  teamId: string,
  patch: Partial<Pick<StewardExecutionResult, "status" | "resultSummary" | "resultData" | "error" | "executedAt">>,
): StewardExecutionResult | undefined {
  const exec = executions.get(id);
  if (!exec || exec.teamId !== teamId) return undefined;
  Object.assign(exec, patch);
  persistExecution(exec);
  return exec;
}

// ============================================================
// 危险操作执行器（确认后执行）
// ============================================================

/**
 * P0-3 FIX (2026-12-06): Previously POST /api/ai-steward/confirm only
 * returned intent+params and expected the frontend to call business APIs —
 * no executor existed anywhere, so confirmed operations never executed and
 * execution records stayed "pending_confirm" forever. Worse, the confirm
 * token gated nothing: a caller could bypass the frontend and hit the
 * business APIs directly. This executor runs the mutation server-side,
 * inside the confirm call, after the token check.
 *
 * 安全：
 * - 所有写操作由 context 实现，context 必须按 teamId 隔离并校验归属。
 * - 参数只接受字符串/数字/布尔原始值，超长截断；字段白名单制。
 * - send_email 的收件人必须已是本团队客户/线索邮箱（context 校验）。
 */
export interface StewardMutationContext {
  createCustomer(input: {
    company: string;
    contact?: string;
    email?: string;
    phone?: string;
    country?: string;
    whatsapp?: string;
    website?: string;
    source?: string;
  }): Promise<{ summary: string; data: unknown }>;
  updateCustomer(
    customerId: string,
    fields: Record<string, string>,
  ): Promise<{ summary: string; data: unknown }>;
  deleteCustomer(customerId: string): Promise<{ summary: string; data: unknown }>;
  createFollowup(input: {
    customerId: string;
    content?: string;
    nextReminder?: string;
  }): Promise<{ summary: string; data: unknown }>;
  sendEmail(input: {
    to: string;
    subject: string;
    body: string;
  }): Promise<{ summary: string; data: unknown }>;
}

/** AI 参数只取原始值并截断，防止注入与超大输入。 */
function strParam(params: Record<string, unknown>, key: string, maxLen = 200): string {
  const v = params[key];
  if (typeof v === "string") return v.trim().slice(0, maxLen);
  if (typeof v === "number" || typeof v === "boolean") return String(v).slice(0, maxLen);
  return "";
}

const UPDATE_CUSTOMER_FIELDS = [
  "company", "contact", "email", "phone", "country",
  "whatsapp", "website", "stage", "nextReminder", "contactRemark",
] as const;

export async function executeStewardMutation(
  parsed: StewardParsedIntent,
  user: SessionUser,
  ctx: StewardMutationContext,
): Promise<{ summary: string; data: unknown }> {
  switch (parsed.intent) {
    case "create_customer": {
      const company = strParam(parsed.params, "company");
      if (!company) throw new Error("创建客户缺少公司名称");
      return ctx.createCustomer({
        company,
        contact: strParam(parsed.params, "contact") || undefined,
        email: strParam(parsed.params, "email") || undefined,
        phone: strParam(parsed.params, "phone") || undefined,
        country: strParam(parsed.params, "country") || undefined,
        whatsapp: strParam(parsed.params, "whatsapp") || undefined,
        website: strParam(parsed.params, "website") || undefined,
        source: "AI 管家",
      });
    }
    case "update_customer": {
      const customerId = strParam(parsed.params, "customerId", 100);
      if (!customerId) throw new Error("更新客户缺少客户 ID，请先说明是哪个客户");
      const fields: Record<string, string> = {};
      for (const key of UPDATE_CUSTOMER_FIELDS) {
        const v = strParam(parsed.params, key, key === "contactRemark" ? 500 : 200);
        if (v) fields[key] = v;
      }
      if (Object.keys(fields).length === 0) {
        throw new Error("没有可更新的字段，请说明要改什么");
      }
      return ctx.updateCustomer(customerId, fields);
    }
    case "delete_customer": {
      const customerId = strParam(parsed.params, "customerId", 100);
      if (!customerId) throw new Error("删除客户缺少客户 ID，请先说明是哪个客户");
      return ctx.deleteCustomer(customerId);
    }
    case "create_followup": {
      const customerId = strParam(parsed.params, "customerId", 100);
      if (!customerId) throw new Error("创建跟进缺少客户 ID，请先说明是哪个客户");
      return ctx.createFollowup({
        customerId,
        content: strParam(parsed.params, "content", 500) || undefined,
        nextReminder: strParam(parsed.params, "nextReminder") || undefined,
      });
    }
    case "send_email": {
      const to = strParam(parsed.params, "to");
      const subject = strParam(parsed.params, "subject", 200);
      const body = strParam(parsed.params, "body", 5000);
      if (!to || !subject || !body) throw new Error("发送邮件缺少收件人、主题或正文");
      return ctx.sendEmail({ to, subject, body });
    }
    default:
      throw new Error(`该操作（${parsed.intent}）不支持确认后执行`);
  }
}

export function consumePendingConfirm(token: string): boolean {
  return pendingConfirms.delete(token);
}

export function listStewardExecutions(teamId: string, limit = 50): StewardExecutionResult[] {
  return [...executions.values()]
    .filter((e) => e.teamId === teamId)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

// ============================================================
// 对话管理
// ============================================================

export function getOrCreateConversation(user: SessionUser): StewardConversation {
  const existing = [...conversations.values()].find(
    (c) => c.userId === user.id && c.teamId === user.teamId
  );
  if (existing) return existing;

  const now = new Date().toISOString();
  const conv: StewardConversation = {
    id: randomUUID(),
    teamId: user.teamId,
    userId: user.id,
    messages: [],
    createdAt: now,
    updatedAt: now,
  };
  conversations.set(conv.id, conv);
  persistConversation(conv);
  return conv;
}

export function addStewardMessage(
  conversationId: string,
  role: "user" | "assistant" | "system",
  content: string,
  executionId?: string
): void {
  const conv = conversations.get(conversationId);
  if (!conv) return;
  conv.messages.push({
    role,
    content: content.slice(0, 5000),
    timestamp: new Date().toISOString(),
    executionId,
  });
  // 最多保留 100 条消息
  if (conv.messages.length > 100) {
    conv.messages = conv.messages.slice(-100);
  }
  conv.updatedAt = new Date().toISOString();
  persistConversation(conv);
}

// ============================================================
// Validation schemas
// ============================================================

export const stewardChatSchema = z.object({
  // 前端曾传 text、后端只认 message，导致永远「指令无效」；两边都认。
  message: z.string().trim().min(1).max(2000).optional(),
  text: z.string().trim().min(1).max(2000).optional(),
  conversationId: z.string().uuid().optional(),
}).transform((v) => ({ message: v.message || v.text || "", conversationId: v.conversationId }))
  .refine((v) => v.message.length > 0, { message: "请先输入指令内容" });

export const stewardConfirmSchema = z.object({
  confirmToken: z.string().uuid(),
  confirmed: z.boolean(),
});
