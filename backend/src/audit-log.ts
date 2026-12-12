/**
 * 系统日志（操作审计）统一写入入口。
 *
 * 背景（2026-12-11 全站巡检）：系统日志页长期 0 条——store.logs 只有
 * AI 背调、获客批次和 POST /api/tools/logs 三个写入方，登录、备份、
 * 权限变更这些关键操作从来没写过。以后关键操作一律走这里：
 * 登录成功/失败、备份创建/下载/删除、成员与权限变更。
 *
 * 铁律：日志不记密钥/密码/令牌。message 与 meta 入库前统一脱敏，
 * 调用方也不要把凭证传进来。
 */
import { randomIdSuffix } from "./ids.js";
import type { LogCategory, LogEntry, LogLevel } from "./types.js";

export interface AuditLogStore {
  logs: LogEntry[];
  persistLogs(): Promise<void>;
}

const MAX_LOG_ENTRIES = 10_000;

const SECRET_PATTERN = /((?:password|passwd|pwd|token|secret|api[-_]?key|authorization|cookie|credential)\s*[:=]\s*)\S+/giu;

export function redactAuditText(value: string): string {
  return value.replace(SECRET_PATTERN, "$1[已脱敏]").slice(0, 800);
}

function redactMeta(meta: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (/password|passwd|pwd|token|secret|api[-_]?key|authorization|cookie|credential/iu.test(key)) {
      out[key] = "[已脱敏]";
    } else if (typeof value === "string") {
      out[key] = redactAuditText(value);
    } else if (typeof value === "number" || typeof value === "boolean" || value === null) {
      out[key] = value;
    } else {
      // 复杂对象不进审计日志，避免把业务原文/凭证整包带进来。
      out[key] = "[略]";
    }
  }
  return out;
}

export interface AuditLogInput {
  level?: LogLevel;
  category: LogCategory;
  action: string;
  message: string;
  actorId: string;
  actorName: string;
  teamId: string;
  meta?: Record<string, unknown>;
}

/**
 * 写一条审计日志并落库。落库失败只记服务端日志、不抛给调用方：
 * 审计写失败不能把登录/备份等主操作打挂，但也不能假装写成功——
 * 返回是否落库成功，测试用它验证「落库可查」。
 */
export async function appendAuditLog(store: AuditLogStore, input: AuditLogInput): Promise<boolean> {
  const entry: LogEntry = {
    id: `log_${Date.now()}_${randomIdSuffix()}`,
    level: input.level || "info",
    category: input.category,
    action: input.action.slice(0, 60),
    message: redactAuditText(input.message),
    actorId: input.actorId,
    actorName: input.actorName,
    meta: redactMeta(input.meta || {}),
    createdAt: new Date().toISOString(),
    ownerId: input.actorId,
    teamId: input.teamId
  };
  store.logs.unshift(entry);
  if (store.logs.length > MAX_LOG_ENTRIES) store.logs.length = MAX_LOG_ENTRIES;
  try {
    await store.persistLogs();
    return true;
  } catch (error) {
    console.error("[audit-log] 日志落库失败:", error);
    return false;
  }
}

/** 主要业务操作留痕（商机阶段/单据审批/客户线索增删/对接配置等）。
 *  fire-and-forget：不阻塞主操作，脱敏由 appendAuditLog 统一做。 */
export function auditOp(
  store: AuditLogStore,
  user: { id: string; name: string; teamId: string },
  action: string,
  message: string,
): void {
  void appendAuditLog(store, {
    category: "system", action, message,
    actorId: user.id, actorName: user.name, teamId: user.teamId,
  }).catch(() => undefined);
}
