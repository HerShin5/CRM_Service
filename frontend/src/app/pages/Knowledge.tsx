/**
 * 资料维护：知识库资料列表 + 新建/编辑 + 发布 + 删除。
 * 后端：GET/POST/PATCH/DELETE /api/knowledge/assets，PATCH /api/knowledge/assets/:id/publish
 * （backend/src/routes/knowledge-exams.ts）。
 * 注意：新建时类目必须已在受控词表内，否则后端 400 并给出近似建议；链接只接受 HTTPS。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";

interface KnowledgeAsset {
  id: string;
  title: string;
  category: string;
  status: string;
  version: string;
  sourceType?: string;
  sourceUrl?: string;
  shareCode?: string;
  fileType?: string;
  description?: string;
  tags?: string[];
  accessCount?: number;
  createdAt?: string;
  updatedAt?: string;
}

const FILE_TYPES = ["pdf", "word", "excel", "image", "video", "archive", "link", "other"] as const;

function statusBadge(status: string) {
  if (status === "published") return <Badge tone="green" dot>已发布</Badge>;
  if (status === "review") return <Badge tone="amber" dot>待审核</Badge>;
  if (status === "archived") return <Badge tone="muted" dot>已归档</Badge>;
  return <Badge tone="muted" dot>草稿</Badge>;
}
const FILE_TYPE_LABEL: Record<string, string> = { pdf: "PDF", word: "Word 文档", excel: "Excel 表格", image: "图片", video: "视频", archive: "压缩包", link: "链接", other: "其他" };

function fmt(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleDateString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", timeZone: "Asia/Shanghai" });
}

const emptyForm = { title: "", category: "产品知识", sourceUrl: "", shareCode: "", fileType: "link", description: "", tags: "" };

export function Knowledge() {
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<KnowledgeAsset | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  const q = useQuery("knowledge", () => apiClient<{ assets: KnowledgeAsset[] }>("/api/knowledge/assets"));
  const rows = useMemo(() => {
    const list = q.data?.assets ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((a) =>
      [a.title, a.category, a.description, (a.tags || []).join(" "), a.sourceUrl].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  async function refresh() {
    invalidateQueries("knowledge");
    await q.refetch();
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setFormError("");
  }

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(a: KnowledgeAsset) {
    setEditing(a);
    setForm({
      title: a.title,
      category: a.category || "产品知识",
      sourceUrl: a.sourceUrl || "",
      shareCode: a.shareCode || "",
      fileType: a.fileType || "link",
      description: a.description || "",
      tags: (a.tags || []).join("，"),
    });
    setFormError("");
    setShowCreate(false);
  }

  async function save() {
    const title = form.title.trim();
    const sourceUrl = form.sourceUrl.trim();
    if (!title) { setFormError("请填写「标题」。"); return; }
    if (!sourceUrl) { setFormError("请填写「资料链接（HTTPS）」：保存需要链接，没有链接的资料先存到网盘再贴链接。"); return; }
    if (!/^https:\/\//i.test(sourceUrl)) { setFormError("「资料链接」须以 https:// 开头。"); return; }
    setFormError("");
    setSaving(true);
    const payload = {
      title,
      category: form.category.trim() || "产品知识",
      sourceUrl,
      shareCode: form.shareCode.trim(),
      fileType: form.fileType,
      description: form.description.trim(),
      tags: form.tags.split(/[,，、\s]+/).map((t) => t.trim()).filter(Boolean),
    };
    try {
      if (editing) {
        await apiClient(`/api/knowledge/assets/${encodeURIComponent(editing.id)}`, { method: "PATCH", body: JSON.stringify(payload) });
      } else {
        await apiClient("/api/knowledge/assets", { method: "POST", body: JSON.stringify(payload) });
      }
      closeModal();
      setForm(emptyForm);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function publish(id: string) {
    setBusyId(id);
    try {
      await apiClient(`/api/knowledge/assets/${encodeURIComponent(id)}/publish`, { method: "PATCH", body: "{}" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发布失败");
    } finally {
      setBusyId("");
    }
  }

  async function archive(a: KnowledgeAsset) {
    if (!await confirmDialog(`归档资料「${a.title}」吗？归档后不再对外展示，可在列表里看到已归档状态。`)) return;
    setBusyId(a.id);
    try {
      await apiClient(`/api/knowledge/assets/${encodeURIComponent(a.id)}/archive`, { method: "PATCH", body: "{}" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "归档失败");
    } finally { setBusyId(""); }
  }

  async function remove(a: KnowledgeAsset) {
    if (!await confirmDialog(`确定删除资料「${a.title}」吗？删除后无法恢复。`, { danger: true })) return;
    setBusyId(a.id);
    try {
      await apiClient(`/api/knowledge/assets/${encodeURIComponent(a.id)}`, { method: "DELETE", body: "{}" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>资料维护</h1>
          <p>{q.data ? `${rows.length} 份资料` : "加载中"} · 知识库文章、产品资料与外部链接</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>刷新</Button>
          <Button magnetic onClick={openCreate}>新建资料</Button>
        </div>
      </div>

      <PageRelationNotice links={[{ label: "知识库训练", path: "/kb-training" }]}>
        本页管资料本身（文章/产品资料/链接的新建编辑发布）；把资料喂给 AI 训练去「知识库训练」。
        先在这里把资料维护好，再去训练。
      </PageRelationNotice>
      <div className="toolbar">
        <Input placeholder="搜索标题、类目、标签…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有资料" hint="点右上角“新建资料”，添加第一份知识库资料。" />
        ) : (
          <Table<KnowledgeAsset>
            columns={[
              { key: "title", label: "标题", render: (a) => <span className="cell-primary">{a.title}</span> },
              { key: "category", label: "类目", render: (a) => <Badge tone="muted">{a.category || "未分类"}</Badge> },
              { key: "fileType", label: "类型", render: (a) => FILE_TYPE_LABEL[a.fileType || ""] || a.fileType || "—" },
              { key: "status", label: "状态", render: (a) => statusBadge(a.status) },
              { key: "accessCount", label: "访问", render: (a) => `${a.accessCount || 0} 次` },
              { key: "updatedAt", label: "更新时间", render: (a) => fmt(a.updatedAt || a.createdAt) },
              {
                key: "action",
                label: "操作",
                render: (a) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" onClick={() => openEdit(a)}>编辑</Button>
                    {a.status !== "published" && a.status !== "archived" && (
                      <Button variant="subtle" disabled={busyId === a.id} onClick={() => publish(a.id)}>发布</Button>
                    )}
                    {a.status === "archived" ? (
                      <span style={{ color: "var(--muted)", fontSize: 12 }}>已归档，不能再发布/归档</span>
                    ) : (
                      <Button variant="subtle" disabled={busyId === a.id} onClick={() => archive(a)}>归档</Button>
                    )}
                    <Button variant="danger" disabled={busyId === a.id} onClick={() => remove(a)}>删除</Button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
      {formError && <ErrorState error={new Error(formError)} />}

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建资料" : `编辑资料：${editing?.title}`} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              标题 *
              <Input placeholder="资料标题…" value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                类目
                <Input placeholder="如：产品知识" value={form.category} onChange={(e) => setForm({ ...form, category: e.target.value })} style={{ width: 180 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                文件类型
                <Select value={form.fileType} onChange={(e) => setForm({ ...form, fileType: e.target.value })} style={{ width: 140 }}>
                  {FILE_TYPES.map((t) => (
                    <option key={t} value={t}>{FILE_TYPE_LABEL[t]}</option>
                  ))}
                </Select>
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                版本
                <Input value="v1" disabled style={{ width: 90 }} />
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              资料链接（HTTPS）*
              <Input placeholder="https://…" value={form.sourceUrl} onChange={(e) => setForm({ ...form, sourceUrl: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              百度网盘提取码（仅百度分享链接填写）
              <Input placeholder="提取码…" value={form.shareCode} onChange={(e) => setForm({ ...form, shareCode: e.target.value })} style={{ width: 200 }} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              标签（逗号分隔）
              <Input placeholder="标签1，标签2…" value={form.tags} onChange={(e) => setForm({ ...form, tags: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              简介
              <textarea className="input" rows={3} placeholder="资料简介…" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button variant="subtle" onClick={closeModal}>取消</Button>
              <Button onClick={save} disabled={saving}>
                {saving ? "保存中…" : "保存"}
              </Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
