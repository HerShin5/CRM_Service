/**
 * 文件中心 API 路由
 *
 * 第三批功能 - CRM 完善 (Batch 3)
 * 参考 Kevin 视频 #8：文件中心上线，沉淀数字资产
 *
 * API：
 * - GET /api/file-center/categories - 分类列表
 * - POST /api/file-center/categories - 创建分类
 * - DELETE /api/file-center/categories/:id - 删除分类
 * - GET /api/file-center/files/:id/versions - 文件版本列表
 * - POST /api/file-center/files/:id/versions - 添加新版本
 * - GET /api/file-center/files/:id/links - 文件关联列表
 * - POST /api/file-center/files/:id/links - 关联到客户/商机
 * - DELETE /api/file-center/files/:id/links/:linkId - 取消关联
 * - GET /api/file-center/entities/:type/:id/files - 实体关联文件
 * - GET /api/file-center/stats - 文件统计
 *
 * 安全：
 * - 所有接口 requireAuth
 * - 所有查询按 teamId 隔离
 * - 文件访问经 evaluateFileAccess 校验（调用方）
 */

import type { Express } from "express";
import { z } from "zod";
import { requireAuth } from "../auth.js";
import { asyncRoute } from "../server-core.js";
import { getStore } from "../store.js";
import { getFileRepository } from "../file-storage.js";
import {
  fileCategorySchema,
  fileLinkSchema,
  createFileCategory,
  listFileCategories,
  deleteFileCategory,
  listFileVersions,
  addFileVersion,
  linkFileToEntity,
  listFileLinks,
  listEntityFiles,
  unlinkFile,
  computeFileCenterStats,
  FILE_CATEGORY_LABELS,
} from "../file-center-service.js";

export function registerFileCenterRoutes(app: Express): void {
  // 分类列表
  app.get("/api/file-center/categories", requireAuth, asyncRoute(async (req, res) => {
    const list = listFileCategories(req.user!.teamId);
    res.json({ ok: true, categories: list, labels: FILE_CATEGORY_LABELS });
  }));

  // 创建分类
  app.post("/api/file-center/categories", requireAuth, asyncRoute(async (req, res) => {
    const parsed = fileCategorySchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "分类无效", errors: parsed.error.issues });
      return;
    }
    const cat = createFileCategory(parsed.data, req.user!);
    res.status(201).json({ ok: true, category: cat });
  }));

  // 删除分类
  app.delete("/api/file-center/categories/:id", requireAuth, asyncRoute(async (req, res) => {
    const ok = deleteFileCategory(req.params["id"]!, req.user!.teamId);
    if (!ok) {
      res.status(404).json({ ok: false, message: "分类不存在" });
      return;
    }
    res.json({ ok: true });
  }));

  // 文件版本列表
  app.get("/api/file-center/files/:id/versions", requireAuth, asyncRoute(async (req, res) => {
    const list = listFileVersions(req.params["id"]!, req.user!.teamId);
    res.json({ ok: true, versions: list });
  }));

  // 添加新版本
  app.post("/api/file-center/files/:id/versions", requireAuth, asyncRoute(async (req, res) => {
    const schema = z.object({
      storageKey: z.string().min(1).max(500),
      size: z.number().int().min(0).max(1024 * 1024 * 1024),
      comment: z.string().max(500).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "参数无效", errors: parsed.error.issues });
      return;
    }
    const version = addFileVersion(req.params["id"]!, parsed.data, req.user!);
    res.status(201).json({ ok: true, version });
  }));

  // 文件关联列表
  app.get("/api/file-center/files/:id/links", requireAuth, asyncRoute(async (req, res) => {
    const list = listFileLinks(req.params["id"]!, req.user!.teamId);
    res.json({ ok: true, links: list });
  }));

  // 关联到客户/商机/线索/订单
  app.post("/api/file-center/files/:id/links", requireAuth, asyncRoute(async (req, res) => {
    const parsed = fileLinkSchema.safeParse({ ...req.body, fileId: req.params["id"]! });
    if (!parsed.success) {
      res.status(400).json({ ok: false, message: "参数无效", errors: parsed.error.issues });
      return;
    }
    const link = linkFileToEntity(parsed.data, req.user!);
    res.status(201).json({ ok: true, link });
  }));

  // 取消关联
  app.delete("/api/file-center/files/:id/links/:linkId", requireAuth, asyncRoute(async (req, res) => {
    const ok = unlinkFile(req.params["id"]!, req.params["linkId"]!, req.user!.teamId);
    if (!ok) {
      res.status(404).json({ ok: false, message: "关联不存在" });
      return;
    }
    res.json({ ok: true });
  }));

  // 实体关联文件（如某客户的所有文件）
  app.get("/api/file-center/entities/:type/:id/files", requireAuth, asyncRoute(async (req, res) => {
    const type = req.params["type"]!;
    if (!["customer", "lead", "deal", "order"].includes(type)) {
      res.status(400).json({ ok: false, message: "实体类型无效" });
      return;
    }
    const list = listEntityFiles(
      type as "customer" | "lead" | "deal" | "order",
      req.params["id"]!,
      req.user!.teamId
    );
    res.json({ ok: true, files: list });
  }));

  // 文件统计
  app.get("/api/file-center/stats", requireAuth, asyncRoute(async (req, res) => {
    const teamId = req.user!.teamId;
    // 真实文件在 file-storage 仓库里（store.files 不存在，此前分类计数永远 0）；
    // 按标签/文件名关键词归类，与文件列表同一数据源。响应同时平铺 stats 字段，
    // 前端不再因 {stats:{...}} 包一层而读不到。
    const repository = getFileRepository();
    let files: Array<{ category: string; visibility: string; size: number; createdAt: string }> = [];
    if (repository) {
      const page = await repository.queryFiles({
        scope: { userId: req.user!.id, teamId, isAdmin: ["admin", "super_admin", "manager"].includes(req.user!.role) },
        status: "active", limit: 200, offset: 0,
      });
      const all = [...page.items];
      for (let offset = 200; offset < page.total; offset += 200) {
        const next = await repository.queryFiles({
          scope: { userId: req.user!.id, teamId, isAdmin: ["admin", "super_admin", "manager"].includes(req.user!.role) },
          status: "active", limit: 200, offset,
        });
        all.push(...next.items);
      }
      const categorize = (name: string, tags: string[]): string => {
        const text = `${name} ${tags.join(" ")}`.toLowerCase();
        if (/合同|contract/.test(text)) return "contract";
        if (/报价|quotation|quote/.test(text)) return "quotation";
        if (/发票|invoice/.test(text)) return "invoice";
        if (/装箱|提单|物流|shipping|packing/.test(text)) return "shipping";
        if (/证书|资质|certificate|cert/.test(text)) return "certificate";
        if (/产品|product|catalog/.test(text)) return "product";
        if (/客户|customer/.test(text)) return "customer";
        return "other";
      };
      files = all.map((f) => ({
        category: categorize(f.originalName || "", f.tags || []),
        visibility: f.visibility, size: f.size, createdAt: f.createdAt,
      }));
    }
    const stats = computeFileCenterStats(files, teamId);
    res.json({ ok: true, ...stats, stats });
  }));
}
