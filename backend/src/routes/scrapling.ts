import type { Express } from "express";
import { z } from "zod";
import { hasIamPermission, requireAuth } from "../auth.js";
import { asyncRoute, createLeadFromSource } from "../server-core.js";
import {
  candidatesFromScrape,
  checkScraplingAvailable,
  getScraplingConfig,
  saveScraplingConfig,
  scrapeUrl,
  scraplingExternalId,
  validateSelectors,
  type ScraplingConfig
} from "../scrapling.js";

// ---------------------------------------------------------------------------
// Scrapling 路由（2026-12-07，大哥要求：Scrapling 装进 CRM，搜客页面直接抓网页，
// 抓回来的公司/联系方式自动进线索库去重）。
// - GET /api/scrapling/status：探活（python 里能否 import scrapling）。
// - PUT /api/scrapling/config：开关 / Python 路径 / 隐身模式 / 上限（integration.manage）。
// - POST /api/scrapling/scrape：抓一个公开网页，返回标题/邮箱/电话/链接/选择器命中。
// - POST /api/scrapling/scrape-and-sync：抓完按公司+国家去重同步为线索
//   （复用 createLeadFromSource：externalId 去重 + 公司名+国家去重，
//   与 Google Maps 搜索同步同一口径）。
// 安全：URL 过 SSRF 校验（只允许公网 HTTP/HTTPS）；选择器白名单校验；
// 执行走 execFile（不拼 shell 命令）；每团队每分钟最多 5 次抓取。
// 未安装 Scrapling 时明确报 501，附 pip 安装命令，不假装抓到数据。
// ---------------------------------------------------------------------------

const scraplingConfigSchema = z.object({
  enabled: z.boolean().default(true),
  pythonPath: z.string().trim().min(1).max(200).default("python3"),
  useStealth: z.boolean().default(false),
  maxItems: z.number().int().min(1).max(100).default(20)
});

const scrapeSchema = z.object({
  url: z.string().trim().min(1).max(2000),
  selectors: z.array(z.object({ name: z.string(), css: z.string() })).max(10).optional().default([]),
  country: z.string().trim().max(100).default(""),
  useStealth: z.boolean().optional(),
  limit: z.number().int().min(1).max(100).optional()
}).strict();

const scrapeRateLimit = new Map<string, number[]>();
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 5;

function checkRateLimit(teamId: string): boolean {
  const now = Date.now();
  const valid = (scrapeRateLimit.get(teamId) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (valid.length >= RATE_LIMIT_MAX) return false;
  valid.push(now);
  scrapeRateLimit.set(teamId, valid);
  return true;
}

function canManageScrapling(req: { user?: Parameters<typeof hasIamPermission>[0] | null }): boolean {
  return Boolean(req.user) && hasIamPermission(req.user!, "integration.manage");
}

export function registerScraplingRoutes(app: Express) {
  app.get("/api/scrapling/status", requireAuth, asyncRoute(async (req, res) => {
    const config = await getScraplingConfig(req.user!.teamId);
    const available = await checkScraplingAvailable(config.pythonPath);
    res.json({
      ok: true,
      available,
      enabled: config.enabled,
      useStealth: config.useStealth,
      maxItems: config.maxItems,
      message: available
        ? "Scrapling 可用，可以抓取网页"
        : "网页抓取未开通：服务器上还没装抓取工具（Scrapling），装好后才能抓取；其他搜客方式不受影响"
    });
  }));

  app.put("/api/scrapling/config", requireAuth, asyncRoute(async (req, res) => {
    if (!canManageScrapling(req)) {
      res.status(403).json({ message: "无权管理 Scrapling 对接" });
      return;
    }
    const body = scraplingConfigSchema.parse(req.body);
    const next: ScraplingConfig = {
      enabled: body.enabled,
      pythonPath: body.pythonPath,
      useStealth: body.useStealth,
      maxItems: body.maxItems
    };
    await saveScraplingConfig(req.user!.teamId, next);
    res.json({ ok: true });
  }));

  app.post("/api/scrapling/scrape", requireAuth, asyncRoute(async (req, res) => {
    if (!checkRateLimit(req.user!.teamId)) {
      res.status(429).json({ ok: false, message: "抓取过于频繁，请 1 分钟后再试（每分钟最多 5 次）" });
      return;
    }
    const parsed = scrapeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "抓取参数无效", errors: parsed.error.issues });
      return;
    }
    try {
      const selectors = validateSelectors(parsed.data.selectors);
      const result = await scrapeUrl(req.user!.teamId, {
        url: parsed.data.url,
        selectors,
        useStealth: parsed.data.useStealth,
        limit: parsed.data.limit
      });
      res.json({ ok: true, result });
    } catch (error) {
      const message = error instanceof Error ? error.message : "抓取失败";
      if (message.includes("未开通")) {
        res.status(501).json({ ok: false, message });
        return;
      }
      if (message.includes("未启用")) {
        res.status(403).json({ ok: false, message });
        return;
      }
      res.status(502).json({ ok: false, message });
    }
  }));

  app.post("/api/scrapling/scrape-and-sync", requireAuth, asyncRoute(async (req, res) => {
    if (!checkRateLimit(req.user!.teamId)) {
      res.status(429).json({ ok: false, message: "抓取过于频繁，请 1 分钟后再试（每分钟最多 5 次）" });
      return;
    }
    const parsed = scrapeSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "抓取参数无效", errors: parsed.error.issues });
      return;
    }
    try {
      const selectors = validateSelectors(parsed.data.selectors);
      const result = await scrapeUrl(req.user!.teamId, {
        url: parsed.data.url,
        selectors,
        useStealth: parsed.data.useStealth,
        limit: parsed.data.limit
      });
      const candidates = candidatesFromScrape(result, parsed.data.country);
      const synced: Array<{ id: string; company: string; duplicate: boolean }> = [];
      let created = 0;
      let duplicates = 0;
      for (const candidate of candidates) {
        const { lead, duplicate } = createLeadFromSource(req.user!, {
          company: candidate.company,
          contact: candidate.contact,
          country: parsed.data.country,
          email: candidate.email,
          phone: candidate.phone,
          wechat: "",
          source: "Scrapling 抓取",
          sourceType: "outbound",
          sourceChannel: "scrapling",
          sourceCampaign: "",
          externalId: scraplingExternalId(parsed.data.url, candidate.company),
          sourceUrl: parsed.data.url,
          intent: "中",
          stage: "新线索",
          estimatedAmount: 0,
          nextFollowAt: "",
          remark: "",
          inquiryContent: ""
        });
        if (duplicate) duplicates += 1;
        else created += 1;
        synced.push({ id: lead.id, company: lead.company, duplicate });
      }
      res.json({
        ok: true,
        result,
        created,
        duplicates,
        total: candidates.length,
        leads: synced
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : "抓取失败";
      if (message.includes("未开通")) {
        res.status(501).json({ ok: false, message });
        return;
      }
      if (message.includes("未启用")) {
        res.status(403).json({ ok: false, message });
        return;
      }
      res.status(502).json({ ok: false, message });
    }
  }));
}
