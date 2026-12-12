/**
 * 对接中心路由。
 *
 * 由 server.ts 拆分而来：代码逐字迁移，注册顺序与拆分前一致。
 * 共享逻辑与全局中间件在 ../server-core.ts。
 */
import type { Express } from "express";
import express from "express";
import rateLimit from "express-rate-limit";
import { z } from "zod";
import { hasIamPermission, requireAuth } from "../auth.js";
import { type SessionUser } from "../types.js";
import { getExchangeRepository, type ExchangeEndpoint, type ExchangeMessage } from "../exchange/exchange-repository.js";
import { getStore } from "../store.js";
import { type LeadIntake, asyncRoute, createLeadFromSource, findDuplicateLead } from "../server-core.js";
// P0-3 FIX (2026-12-06): Import SSRF protection to validate outbound URLs
import { assertPublicHttpUrl, fetchPublicPinned } from "../outbound-security.js";
import { auditOp } from "../audit-log.js";

// ---------------------------------------------------------------------------
// 系统对接模块：对接方管理 + 报文收发 + 报文日志
// ---------------------------------------------------------------------------
const exchangeInboundLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: process.env.NODE_ENV === "test" ? 10_000 : 120,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "对接接收请求过于频繁" }
});

function exchangeRepositoryOr500(res: express.Response) {
  const repository = getExchangeRepository();
  if (!repository) {
    res.status(503).json({ message: "对接模块未启用（当前存储不支持）" });
    return null;
  }
  return repository;
}

/** 对接中心全部接口（含读）都要 integration.manage：配置里有密钥、报文里有业务数据。 */
function canManageExchange(req: { user?: Parameters<typeof hasIamPermission>[0] | null }): boolean {
  return Boolean(req.user) && hasIamPermission(req.user!, "integration.manage");
}

function denyExchange(res: express.Response) {
  res.status(403).json({ message: "无权管理对接中心" });
}

/** 对外视图：authSecret 永不回显，只给 hasSecret；inboundKey 仅 integration.manage 可见（配置接收地址要用）。 */
function publicExchangeEndpoint(endpoint: ExchangeEndpoint) {
  const { authSecret, ...rest } = endpoint;
  return { ...rest, authSecret: "", hasSecret: Boolean(authSecret) };
}

const SENSITIVE_HEADER = /authorization|cookie|api[-_]?key|token|secret|password|passwd|credential/i;

/** 报文日志落库/回显前脱敏请求与响应头：敏感头名、鉴权头名、以及值恰为 authSecret 的头一律打码。 */
function redactHeaders(headers: Record<string, string>, secretValues: string[] = []): Record<string, string> {
  const secrets = secretValues.filter(Boolean);
  return Object.fromEntries(Object.entries(headers).map(([name, value]) => [
    name,
    SENSITIVE_HEADER.test(name) || secrets.includes(value) ? "[REDACTED]" : value
  ]));
}

function redactHeadersJson(raw: string): string {
  try {
    const parsed = JSON.parse(raw || "{}") as Record<string, unknown>;
    const headers = Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v ?? "")]));
    return JSON.stringify(redactHeaders(headers));
  } catch {
    return "{}";
  }
}

/** 历史报文里可能已落了明文头，回显时再脱敏一遍（库内旧数据需另行清理）。 */
function publicExchangeMessage(message: ExchangeMessage): ExchangeMessage {
  return {
    ...message,
    requestHeadersJson: redactHeadersJson(message.requestHeadersJson),
    responseHeadersJson: redactHeadersJson(message.responseHeadersJson)
  };
}

function exchangeEndpointPayload(body: unknown, partial = false) {
  const fields = {
    name: z.string().trim().min(1).max(120),
    direction: z.enum(["outbound", "inbound", "both"]),
    baseUrl: z.string().trim().max(500),
    authType: z.enum(["none", "bearer", "header"]),
    authName: z.string().trim().max(120),
    authSecret: z.string().max(500),
    extraHeaders: z.record(z.string(), z.string().max(500)),
    description: z.string().trim().max(500),
    onReceive: z.enum(["log", "create_lead"]),
    enabled: z.boolean(),
    // PATCH 时 authSecret 留空 = 保留原密钥（列表不回显密钥，编辑保存不能把密钥清空）；
    // 确要清空密钥显式传 clearAuthSecret: true。
    clearAuthSecret: z.boolean(),
    clearExtraHeaders: z.boolean()
  };
  const schema = z.object({
    ...fields,
    direction: fields.direction.default("outbound"),
    baseUrl: fields.baseUrl.default(""),
    authType: fields.authType.default("none"),
    authName: fields.authName.default(""),
    authSecret: fields.authSecret.default(""),
    extraHeaders: fields.extraHeaders.default({}),
    description: fields.description.default(""),
    onReceive: fields.onReceive.default("log"),
    enabled: fields.enabled.default(true),
    clearAuthSecret: fields.clearAuthSecret.default(false),
    clearExtraHeaders: fields.clearExtraHeaders.default(false)
  });
  // partial 不能用 schema.partial()：zod 的 default 在 partial 下仍会填值，
  // 只传 enabled 时会把 direction 等冲成默认值。单独建无默认值的 partial schema。
  const parsed = (partial ? z.object(fields).partial() : schema).parse(body) as Partial<z.infer<typeof schema>>;
  let extraHeadersJson = "{}";
  if (parsed.extraHeaders && Object.keys(parsed.extraHeaders).length) {
    try {
      extraHeadersJson = JSON.stringify(parsed.extraHeaders);
    } catch {
      extraHeadersJson = "{}";
    }
  }
  return { ...parsed, extraHeadersJson };
}

/**
 * 对接入站报文 → 线索字段解析。容忍常见包装层（data/lead/payload/body）
 * 与中英文字段别名；公司名是唯一硬性要求，取不到则返回 null（仅记日志不建线索）。
 */
function exchangeInboundLeadFields(raw: unknown): LeadIntake | null {
  let payload = raw;
  if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    const record = payload as Record<string, unknown>;
    for (const wrapper of ["data", "lead", "payload", "body"]) {
      const inner = record[wrapper];
      if (inner && typeof inner === "object" && !Array.isArray(inner) && Object.keys(inner as object).length) {
        payload = inner;
        break;
      }
    }
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return null;
  const record = payload as Record<string, unknown>;
  const pick = (...keys: string[]): string => {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
      if (typeof value === "number" && Number.isFinite(value)) return String(value);
    }
    return "";
  };
  const company = pick("company", "companyName", "company_name", "customer", "customerName", "客户公司", "公司", "公司名称");
  if (!company) return null;
  const intentRaw = pick("intent", "intentLevel", "意图", "意向").toLowerCase();
  const intent = intentRaw === "high" || intentRaw === "高" ? "高"
    : intentRaw === "low" || intentRaw === "低" ? "低" : "中";
  return {
    company: company.slice(0, 200),
    contact: pick("contact", "contactName", "contactPerson", "contact_person", "联系人", "联系人姓名").slice(0, 120),
    country: pick("country", "countryName", "country_region", "国家", "地区").slice(0, 120),
    email: pick("email", "emailAddress", "email_address", "邮箱", "电子邮件").slice(0, 200),
    phone: pick("phone", "phoneNo", "telephone", "mobile", "tel", "whatsapp", "电话", "手机").slice(0, 60),
    wechat: pick("wechat", "weChat", "微信").slice(0, 60),
    source: "对接接收",
    intent,
    stage: "新线索",
    estimatedAmount: 0,
    nextFollowAt: "",
    remark: pick("remark", "notes", "note", "备注").slice(0, 2000),
    inquiryContent: pick("inquiry", "inquiryContent", "message", "content", "demand", "requirement", "询盘内容", "需求", "需求描述", "留言").slice(0, 20000),
    sourceType: "inbound",
    sourceChannel: "exchange",
    sourceCampaign: "",
    externalId: pick("externalId", "external_id", "leadId", "id").slice(0, 180),
    sourceUrl: pick("sourceUrl", "source_url", "url", "link").slice(0, 500)
  };
}

export function registerExchangeRoutes(app: Express) {
  app.get("/api/exchange/endpoints", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageExchange(req)) { denyExchange(res); return; }
    const repository = exchangeRepositoryOr500(res);
    if (!repository) return;
    const endpoints = await repository.listEndpoints(req.user!.teamId);
    res.json({ endpoints: endpoints.map(publicExchangeEndpoint) });
  }));

  app.post("/api/exchange/endpoints", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageExchange(req)) { denyExchange(res); return; }
    const repository = exchangeRepositoryOr500(res);
    if (!repository) return;
    const input = exchangeEndpointPayload(req.body) as Required<ReturnType<typeof exchangeEndpointPayload>>;
    if (input.direction !== "inbound" && !input.baseUrl) {
      res.status(400).json({ message: "请填写「基础 URL（回调地址）」：出站/双向对接方必填；纯入站可不填，请把方向改成入站。", field: "baseUrl" });
      return;
    }
    // P0-3 FIX (2026-12-06): Validate baseUrl at creation time to prevent SSRF.
    // Blocks private IPs, localhost, and cloud metadata endpoints.
    if (input.baseUrl) {
      try {
        await assertPublicHttpUrl(input.baseUrl);
      } catch (error) {
        res.status(400).json({ message: `请检查「基础 URL（回调地址）」：${error instanceof Error ? error.message : "URL 不允许访问内网地址"}`, field: "baseUrl" });
        return;
      }
    }
    const endpoint = await repository.createEndpoint({
      teamId: req.user!.teamId,
      ownerId: req.user!.id,
      name: input.name,
      direction: input.direction,
      baseUrl: input.baseUrl,
      authType: input.authType,
      authName: input.authName,
      authSecret: input.authSecret,
      extraHeadersJson: input.extraHeadersJson,
      description: input.description,
      onReceive: input.onReceive,
      enabled: input.enabled
    });
    auditOp(getStore(), req.user!, "新建对接方", `新建对接方「${endpoint.name}」（${endpoint.direction}）`);
    res.json({ endpoint: publicExchangeEndpoint(endpoint) });
  }));

  app.patch("/api/exchange/endpoints/:id", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageExchange(req)) { denyExchange(res); return; }
    const repository = exchangeRepositoryOr500(res);
    if (!repository) return;
    // PATCH 允许只传部分字段（如启停只传 enabled），缺省字段保留原值。
    const input = exchangeEndpointPayload(req.body, true);
    const existing = await repository.getEndpoint(req.params.id, req.user!.teamId);
    if (!existing) {
      res.status(404).json({ message: "对接方不存在或无权访问" });
      return;
    }
    const direction = input.direction ?? existing.direction;
    const baseUrl = input.baseUrl ?? existing.baseUrl;
    if (direction !== "inbound" && !baseUrl) {
      res.status(400).json({ message: "请填写「基础 URL（回调地址）」：出站/双向对接方必填；纯入站可不填，请把方向改成入站。", field: "baseUrl" });
      return;
    }
    // P0-3 FIX (2026-12-06): Validate baseUrl at update time to prevent SSRF.
    if (baseUrl) {
      try {
        await assertPublicHttpUrl(baseUrl);
      } catch (error) {
        res.status(400).json({ message: `请检查「基础 URL（回调地址）」：${error instanceof Error ? error.message : "URL 不允许访问内网地址"}`, field: "baseUrl" });
        return;
      }
    }
    const endpoint = await repository.updateEndpoint(req.params.id, req.user!.teamId, {
      ...input,
      authSecret: input.clearAuthSecret ? "" : input.authSecret || undefined,
      // 同理：不传/传空 extraHeaders = 保留原附加头（React 编辑表单不带这个字段），清空需显式标记。
      extraHeadersJson: input.clearExtraHeaders ? "{}" : input.extraHeaders && Object.keys(input.extraHeaders).length ? input.extraHeadersJson : undefined
    });
    if (!endpoint) {
      res.status(404).json({ message: "对接方不存在或无权访问" });
      return;
    }
    auditOp(getStore(), req.user!, "更新对接方", `更新对接方「${endpoint.name}」（${endpoint.direction}，${endpoint.enabled ? "启用" : "停用"}）`);
    res.json({ endpoint: publicExchangeEndpoint(endpoint) });
  }));

  app.delete("/api/exchange/endpoints/:id", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageExchange(req)) { denyExchange(res); return; }
    const repository = exchangeRepositoryOr500(res);
    if (!repository) return;
    const existing = await repository.getEndpoint(req.params.id, req.user!.teamId);
    const deleted = await repository.deleteEndpoint(req.params.id, req.user!.teamId);
    if (!deleted) {
      res.status(404).json({ message: "对接方不存在或无权访问" });
      return;
    }
    auditOp(getStore(), req.user!, "删除对接方", `删除对接方「${existing?.name || req.params.id}」`);
    res.json({ deleted: req.params.id });
  }));

  /** 向对接方推送报文：真实发起 HTTP 请求，并把完整报文（请求/响应）落日志 */
  app.post("/api/exchange/endpoints/:id/send", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageExchange(req)) { denyExchange(res); return; }
    const repository = exchangeRepositoryOr500(res);
    if (!repository) return;
    const schema = z.object({
      topic: z.string().trim().max(120).default("message"),
      method: z.enum(["POST", "PUT", "PATCH"]).default("POST"),
      payload: z.unknown()
    });
    const input = schema.parse(req.body);
    const endpoint = await repository.getEndpoint(req.params.id, req.user!.teamId);
    if (!endpoint) {
      res.status(404).json({ message: "对接方不存在或无权访问" });
      return;
    }
    if (!endpoint.enabled) {
      res.status(400).json({ message: "对接方已停用，请先启用后再发送" });
      return;
    }
    if (!endpoint.baseUrl) {
      res.status(400).json({ message: "该对接方未配置基础 URL，无法推送报文" });
      return;
    }
    let extraHeaders: Record<string, string> = {};
    try {
      extraHeaders = JSON.parse(endpoint.extraHeadersJson || "{}") as Record<string, string>;
    } catch {
      extraHeaders = {};
    }
    const authHeaders: Record<string, string> = endpoint.authType === "bearer"
      ? { Authorization: `Bearer ${endpoint.authSecret}` }
      : endpoint.authType === "header" && endpoint.authName
        ? { [endpoint.authName]: endpoint.authSecret }
        : {};
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "User-Agent": "Service CRMCRM-Exchange/1.0",
      ...extraHeaders,
      ...authHeaders
    };
    const bodyText = JSON.stringify(input.payload ?? null);
    const started = Date.now();
    let status: "ok" | "failed" = "ok";
    let httpStatus: number | null = null;
    let responseHeaders = "{}";
    let responseBody = "";
    let errorMessage = "";
    try {
      // P0-3 FIX (2026-12-06): Validate URL before fetching to prevent SSRF.
      // Blocks private IPs, localhost, and cloud metadata endpoints (169.254.169.254).
      // Without this, any logged-in user could make the server fetch internal URLs
      // and read the response, potentially accessing internal services or cloud metadata.
      // DNS rebinding 防护：fetchPublicPinned 解析一次、校验公网、连接钉 IP，
      // 不跟随重定向（N3）。校验与连接之间无第二次解析可被切到内网。
      const response = await fetchPublicPinned(endpoint.baseUrl, {
        method: input.method,
        headers,
        body: bodyText,
        timeoutMs: 30_000
      });
      // If response is a redirect, treat it as failed - do not follow to avoid SSRF.
      if (response.status >= 300 && response.status < 400) {
        throw new Error(`不允许重定向 (HTTP ${response.status})，请使用最终 URL`);
      }
      httpStatus = response.status;
      responseHeaders = JSON.stringify(redactHeaders(Object.fromEntries(response.headers.entries())));
      responseBody = (await response.text()).slice(0, 200_000);
      if (!response.ok) status = "failed";
    } catch (error) {
      status = "failed";
      errorMessage = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
    const message = await repository.insertMessage({
      teamId: req.user!.teamId,
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      direction: "outbound",
      topic: input.topic,
      method: input.method,
      url: endpoint.baseUrl,
      // 落库的是脱敏后的头：Authorization / 自定义鉴权头 / extraHeaders 里的密钥都不进日志。
      requestHeadersJson: JSON.stringify(redactHeaders(
        headers,
        [endpoint.authSecret, `Bearer ${endpoint.authSecret}`, ...Object.values(extraHeaders)]
      )),
      requestBody: bodyText,
      status,
      httpStatus,
      responseHeadersJson: responseHeaders,
      responseBody,
      durationMs: Date.now() - started,
      errorMessage,
      leadId: ""
    });
    res.json({ message: publicExchangeMessage(message) });
  }));

  /** 对接方推送报文给我方：公开接收端点，按 inbound_key 识别对接方，完整留痕 */
  app.post("/api/exchange/in/:inboundKey", exchangeInboundLimiter, asyncRoute(async (req, res) => {
    const repository = exchangeRepositoryOr500(res);
    if (!repository) return;
    const endpoint = await repository.getEndpointByInboundKey(req.params.inboundKey);
    if (!endpoint) {
      res.status(404).json({ message: "对接接收地址无效" });
      return;
    }
    const topic = String(req.headers["x-exchange-topic"] || req.query.topic || "inbound").slice(0, 120);
    const requestBody = typeof req.body === "string" ? req.body.slice(0, 200_000) : JSON.stringify(req.body ?? null);

    // 线索接收闭环：对接方开启"自动建线索"后，解析报文并幂等建线索（含血缘事件）
    let leadId = "";
    let leadDuplicate = false;
    let leadNote = "";
    if (endpoint.onReceive === "create_lead") {
      const mapped = exchangeInboundLeadFields(req.body);
      if (!mapped) {
        leadNote = "报文中未识别到公司名（company 字段），已记录报文但未自动建线索";
      } else {
        const store = getStore();
        const duplicateLead = findDuplicateLead(store, endpoint.teamId, mapped.company, mapped.country);
        if (duplicateLead) {
          leadId = duplicateLead.id;
          leadDuplicate = true;
          leadNote = `线索已存在，本次报文已关联到现有线索 ${duplicateLead.id}`;
        } else {
          const owner = { id: endpoint.ownerId, teamId: endpoint.teamId } as SessionUser;
          const result = createLeadFromSource(owner, {
            ...mapped,
            source: `对接:${endpoint.name}`,
            occurredAt: new Date().toISOString(),
            rawPayload: req.body
          });
          leadId = result.lead.id;
          leadNote = `已自动创建线索 ${leadId}`;
          await store.persist();
        }
      }
    }

    const responsePayload = { ok: true, messageId: "", leadId, duplicate: leadDuplicate, note: leadNote };
    const message = await repository.insertMessage({
      teamId: endpoint.teamId,
      endpointId: endpoint.id,
      endpointName: endpoint.name,
      direction: "inbound",
      topic,
      method: req.method,
      url: req.originalUrl.split("?")[0] || "/api/exchange/in",
      requestHeadersJson: JSON.stringify(redactHeaders(
        Object.fromEntries(Object.entries(req.headers as Record<string, string>).slice(0, 40))
      )),
      requestBody,
      status: "received",
      httpStatus: 200,
      responseHeadersJson: "{}",
      responseBody: JSON.stringify(responsePayload),
      durationMs: null,
      errorMessage: "",
      leadId
    });
    res.json({ ...responsePayload, messageId: message.id });
  }));

  app.get("/api/exchange/messages", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageExchange(req)) { denyExchange(res); return; }
    const repository = exchangeRepositoryOr500(res);
    if (!repository) return;
    const limit = Number(req.query.limit) || 100;
    const messages = await repository.listMessages(req.user!.teamId, {
      endpointId: String(req.query.endpointId || "") || undefined,
      direction: ["outbound", "inbound"].includes(String(req.query.direction)) ? String(req.query.direction) : undefined,
      onlyFailed: req.query.onlyFailed === "1" || req.query.onlyFailed === "true",
      limit
    });
    res.json({ messages: messages.map(publicExchangeMessage) });
  }));

  app.get("/api/exchange/messages/:id", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageExchange(req)) { denyExchange(res); return; }
    const repository = exchangeRepositoryOr500(res);
    if (!repository) return;
    const message = await repository.getMessage(req.params.id, req.user!.teamId);
    if (!message) {
      res.status(404).json({ message: "报文记录不存在或无权访问" });
      return;
    }
    res.json({ message: publicExchangeMessage(message) });
  }));
}
