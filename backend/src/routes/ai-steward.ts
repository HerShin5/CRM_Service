/**
 * AI 管家 "大内总管" API 路由
 *
 * 第三批功能 - CRM 完善 (Batch 3)
 * 参考 Kevin 视频 #28、#27：大内总管上线、AI 管家自然语言操作
 *
 * API：
 * - POST /api/ai-steward/chat - 发送自然语言指令
 * - POST /api/ai-steward/confirm - 确认/取消危险操作
 * - GET /api/ai-steward/executions - 执行历史
 * - GET /api/ai-steward/executions/:id - 执行详情
 * - GET /api/ai-steward/conversation - 获取当前对话
 *
 * 安全：
 * - 所有接口 requireAuth
 * - 所有查询按 teamId 隔离
 * - 危险操作必须二次确认（confirmToken，10 分钟过期）
 * - AI 提示词注入防护（输入转义 + 长度上限）
 */

import type { Express } from "express";
import { randomIdSuffix } from "../ids.js";
import { requireAuth } from "../auth.js";
import { asyncRoute, sendOutboundEmail } from "../server-core.js";
import { entityDuplicateKey } from "../entity-duplicates.js";
import { getStore } from "../store.js";
import type { Customer } from "../types.js";
import {
  stewardChatSchema,
  stewardConfirmSchema,
  parseStewardIntent,
  executeStewardQuery,
  executeStewardMutation,
  createStewardExecution,
  getStewardExecution,
  getPendingConfirm,
  consumePendingConfirm,
  listStewardExecutions,
  getOrCreateConversation,
  addStewardMessage,
  updateStewardExecution,
  type StewardMutationContext,
} from "../ai-steward-service.js";

export function registerAiStewardRoutes(app: Express): void {
  // 发送自然语言指令
  app.post("/api/ai-steward/chat", requireAuth, asyncRoute(async (req, res) => {
    const parsed = stewardChatSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "请检查「指令内容」：不能为空，最长 2000 字。", field: "message", errors: parsed.error.issues });
      return;
    }

    const user = req.user!;
    const { message } = parsed.data;

    // 获取或创建对话
    const conv = getOrCreateConversation(user);
    addStewardMessage(conv.id, "user", message);

    // 解析意图
    let intent;
    try {
      intent = await parseStewardIntent(message, user);
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "AI 解析失败";
      addStewardMessage(conv.id, "assistant", errMsg);
      res.status(/未开通|未配置/.test(errMsg) ? 503 : 500).json({ ok: false, message: errMsg });
      return;
    }

    // 创建执行记录
    const exec = createStewardExecution(message, intent, user);

    // 安全操作（纯查询）直接执行
    if (intent.riskLevel === "safe") {
      const store = getStore();
      const teamId = user.teamId;

      try {
        const result = await executeStewardQuery(intent, {
          getCustomers: async (filters) => {
            let list = store.customers.filter((c) => c.teamId === teamId);
            // 简单过滤：按公司/联系人模糊匹配
            const name = filters["name"] as string | undefined;
            const company = filters["company"] as string | undefined;
            const keyword = name ?? company;
            if (keyword) {
              list = list.filter((c) =>
                c.company?.includes(keyword) || c.contact?.includes(keyword)
              );
            }
            return list.slice(0, 20);
          },
          getLeads: async (filters) => {
            let list = store.leads.filter((l) => l.teamId === teamId);
            const name = filters["name"] as string | undefined;
            const company = filters["company"] as string | undefined;
            const keyword = name ?? company;
            if (keyword) {
              list = list.filter((l) =>
                l.company?.includes(keyword) || l.contact?.includes(keyword)
              );
            }
            return list.slice(0, 20);
          },
          getDeals: async (filters) => {
            const list = store.deals.filter((d) => d.teamId === teamId);
            return list.slice(0, 20);
          },
          getFollowups: async () => {
            // 跟进记录：暂用客户的 nextReminder 汇总代替
            // 完整的跟进记录在 activities 表中，后续接入
            return store.customers
              .filter((c) => c.teamId === teamId && c.nextReminder)
              .slice(0, 20)
              .map((c) => ({ customerId: c.id, company: c.company, nextReminder: c.nextReminder }));
          },
          getStats: async () => ({
            totalCustomers: store.customers.filter((c) => c.teamId === teamId).length,
            totalLeads: store.leads.filter((l) => l.teamId === teamId).length,
            totalDeals: store.deals.filter((d) => d.teamId === teamId).length,
            totalDealAmount: store.deals
              .filter((d) => d.teamId === teamId)
              .reduce((sum, d) => sum + (d.amount ?? 0), 0),
          }),
        });

        exec.status = "executed";
        exec.resultSummary = result.summary;
        exec.resultData = result.data;
        exec.executedAt = new Date().toISOString();

        addStewardMessage(conv.id, "assistant", result.summary, exec.id);
        res.json({ ok: true, execution: exec, conversationId: conv.id });
        return;
      } catch (err) {
        exec.status = "failed";
        exec.error = err instanceof Error ? err.message : "执行失败";
        addStewardMessage(conv.id, "assistant", `执行失败：${exec.error}`, exec.id);
        res.status(500).json({ ok: false, message: exec.error, execution: exec });
        return;
      }
    }

    // 需要确认的操作
    addStewardMessage(conv.id, "assistant", exec.resultSummary ?? "请确认操作", exec.id);
    res.json({ ok: true, execution: exec, conversationId: conv.id, needsConfirm: true });
  }));

  // 确认/取消危险操作
  // P0-3 FIX (2026-12-06): Previously this only returned intent+params and
  // expected the frontend to call business APIs — no executor existed, so
  // confirmed operations never executed and the confirm token gated nothing
  // (a caller could bypass the frontend and hit business APIs directly).
  // Now the mutation executes server-side, inside this call, after the
  // token check, and the execution record is updated to executed/failed.
  app.post("/api/ai-steward/confirm", requireAuth, asyncRoute(async (req, res) => {
    const parsed = stewardConfirmSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "参数无效", errors: parsed.error.issues });
      return;
    }

    const { confirmToken, confirmed } = parsed.data;
    const pending = getPendingConfirm(confirmToken);
    if (!pending) {
      res.status(404).json({ ok: false, message: "确认令牌已过期或不存在" });
      return;
    }

    // 校验归属
    if (pending.user.id !== req.user!.id || pending.user.teamId !== req.user!.teamId) {
      res.status(403).json({ ok: false, message: "无权确认此操作" });
      return;
    }

    consumePendingConfirm(confirmToken);
    const user = req.user!;
    const store = getStore();

    if (!confirmed) {
      updateStewardExecution(pending.executionId, user.teamId, {
        status: "cancelled",
        resultSummary: "操作已取消",
        executedAt: new Date().toISOString(),
      });
      res.json({ ok: true, message: "操作已取消", cancelled: true });
      return;
    }

    // 写操作上下文：所有操作按 teamId 隔离，跨租户一律拒绝。
    const ctx: StewardMutationContext = {
      createCustomer: async (input) => {
        const country = input.country || "未知";
        // 与 POST /api/customers 同一去重口径（公司+国家），findDuplicateCustomer
        // 是 customers 路由的局部函数，此处用同一 entityDuplicateKey 实现。
        const dupKey = entityDuplicateKey(input.company, country);
        const duplicate = store.customers.find((item) =>
          item.teamId === user.teamId
          && entityDuplicateKey(item.company, item.country) === dupKey
        );
        if (duplicate) {
          throw new Error(`客户已存在：「${duplicate.company}」（${duplicate.country || "国家未知"}），不能重复添加`);
        }
        // 默认值与手动创建客户（POST /api/customers）同一口径。
        const now = new Date().toISOString();
        const companyFullName = input.company;
        const customer: Customer = {
          id: `c_${Date.now()}_${randomIdSuffix()}`,
          company: input.company,
          country,
          contact: input.contact || "待维护",
          whatsapp: input.whatsapp || "",
          ownerId: user.id,
          teamId: user.teamId,
          stage: "询盘",
          amount: 0,
          health: 72,
          source: input.source || "AI 管家",
          grade: "C",
          lifecycleStatus: "open",
          nextReminder: "明天 10:00",
          wecomBound: false,
          billingName: companyFullName,
          companyFullName,
          billingAddress: "",
          documentContact: input.contact || "待维护",
          contactRemark: "",
          phone: input.phone || "",
          email: input.email || "",
          website: input.website || "",
          defaultPortDischarge: "",
          defaultIncoterm: "",
          defaultPaymentTerm: "",
        };
        store.customers.unshift(customer);
        await store.persist();
        return { summary: `已创建客户「${customer.company}」`, data: customer };
      },
      updateCustomer: async (customerId, fields) => {
        const customer = store.customers.find((c) => c.id === customerId && c.teamId === user.teamId);
        if (!customer) throw new Error("客户不存在或不属于本团队");
        Object.assign(customer, fields);
        await store.persist();
        return { summary: `已更新客户「${customer.company}」`, data: customer };
      },
      deleteCustomer: async (customerId) => {
        const idx = store.customers.findIndex((c) => c.id === customerId && c.teamId === user.teamId);
        if (idx < 0) throw new Error("客户不存在或不属于本团队");
        const customer = store.customers[idx]!;
        // 有未丢单商机关联时拒绝删除，防止误删业务数据。
        const blockingDeal = store.deals.find((d) => d.customerId === customerId && d.stage !== "丢单");
        if (blockingDeal) {
          throw new Error(`客户「${customer.company}」仍有关联商机「${blockingDeal.title}」，请先处理商机再删除`);
        }
        store.customers.splice(idx, 1);
        await store.persist();
        return { summary: `已删除客户「${customer.company}」`, data: { id: customerId } };
      },
      createFollowup: async (input) => {
        const customer = store.customers.find((c) => c.id === input.customerId && c.teamId === user.teamId);
        if (!customer) throw new Error("客户不存在或不属于本团队");
        customer.nextReminder = input.nextReminder || input.content?.slice(0, 100) || "待跟进";
        await store.persist();
        return { summary: `已为客户「${customer.company}」创建跟进提醒：${customer.nextReminder}`, data: customer };
      },
      sendEmail: async (input) => {
        // 收件人必须是本团队客户/线索的邮箱，防止 AI 被诱导向任意邮箱发信。
        const toLower = input.to.trim().toLowerCase();
        const known = store.customers.some((c) => c.teamId === user.teamId && c.email?.toLowerCase() === toLower)
          || store.leads.some((l) => l.teamId === user.teamId && l.email?.toLowerCase() === toLower);
        if (!known) throw new Error("收件人不是本团队客户/线索的邮箱，拒绝发送");
        // sendOutboundEmail 需要 store 用户（含发件邮箱配置），与 mail 路由同一口径。
        const storeUser = store.users.find((item) => item.id === user.id);
        if (!storeUser) throw new Error("账号不存在");
        await sendOutboundEmail(storeUser, { to: input.to, subject: input.subject, body: input.body });
        return { summary: `邮件已发送至 ${input.to}`, data: { to: input.to, subject: input.subject } };
      },
    };

    try {
      const result = await executeStewardMutation(pending, user, ctx);
      const exec = updateStewardExecution(pending.executionId, user.teamId, {
        status: "executed",
        resultSummary: result.summary,
        resultData: result.data,
        executedAt: new Date().toISOString(),
      });
      const conv = getOrCreateConversation(user);
      addStewardMessage(conv.id, "assistant", result.summary, exec?.id);
      res.json({ ok: true, message: result.summary, execution: exec, resultData: result.data });
    } catch (err) {
      const errMsg = err instanceof Error ? err.message : "执行失败";
      const exec = updateStewardExecution(pending.executionId, user.teamId, {
        status: "failed",
        error: errMsg,
        executedAt: new Date().toISOString(),
      });
      res.status(500).json({ ok: false, message: errMsg, execution: exec });
    }
  }));

  // 执行历史
  app.get("/api/ai-steward/executions", requireAuth, asyncRoute(async (req, res) => {
    const limit = Math.min(100, Math.max(1, Number(req.query["limit"] ?? 50)));
    const list = listStewardExecutions(req.user!.teamId, limit);
    res.json({ ok: true, executions: list });
  }));

  // 执行详情
  app.get("/api/ai-steward/executions/:id", requireAuth, asyncRoute(async (req, res) => {
    const exec = getStewardExecution(req.params["id"]!, req.user!.teamId);
    if (!exec) {
      res.status(404).json({ ok: false, message: "执行记录不存在" });
      return;
    }
    res.json({ ok: true, execution: exec });
  }));

  // 获取当前对话
  app.get("/api/ai-steward/conversation", requireAuth, asyncRoute(async (req, res) => {
    const conv = getOrCreateConversation(req.user!);
    res.json({ ok: true, conversation: conv });
  }));
}
