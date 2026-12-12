/**
 * 线索：表格视图 + 新建 / 编辑 / 删除 + 分配。去重后的线索都在这里。
 * 后端：GET /api/leads、POST /api/leads、PATCH /api/leads/:id、DELETE /api/leads/:id、
 * POST /api/leads/:id/convert（转成客户，见 backend/src/routes/leads.ts）。
 * 删除是软删除：进垃圾箱，30 天后自动清除。
 * 注意：同一公司 + 国家重复新建会 409（后端去重），表单会原样显示后端提示。
 */
import { useEffect, useState } from "react";
import { apiClient } from "../api";
import type { Lead, SavedViewFilters } from "../api";
import { calcLeadScore } from "../modules/lead-score";
import { invalidateQueries, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table, useDebouncedValue } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { SavedViewsBar } from "../components/SavedViews";
import { useRoute } from "../router";

const STATUS_LABEL: Record<string, string> = {
  new: "新线索",
  following: "跟进中",
  converted: "已转化",
  invalid: "无效",
};

const INTENT_OPTIONS = ["高", "中", "低"] as const;

interface FormState {
  company: string;
  country: string;
  contact: string;
  email: string;
  phone: string;
  source: string;
  intent: "高" | "中" | "低";
  status: string;
}

const EMPTY_FORM: FormState = {
  company: "",
  country: "",
  contact: "",
  email: "",
  phone: "",
  source: "手动录入",
  intent: "中",
  status: "new",
};

export function Leads() {
  const toast = useToast();
  const route = useRoute();
  const [keyword, setKeyword] = useState("");
  const [status, setStatus] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Lead | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [convertingId, setConvertingId] = useState("");
  const [page, setPage] = useState(1);
  const debouncedKeyword = useDebouncedValue(keyword.trim());
  useEffect(() => { setPage(1); }, [debouncedKeyword, status]);
  const q = useQuery(`leads-${debouncedKeyword}-${status}-${page}`, () =>
    apiClient<{ leads: Lead[]; total: number }>(
      `/api/leads?page=${page}&pageSize=20${debouncedKeyword ? `&q=${encodeURIComponent(debouncedKeyword)}` : ""}${status ? `&status=${encodeURIComponent(status)}` : ""}`,
    ),
  );
  // 保存视图：线索页现有筛选只有关键词+状态（均在后端白名单内），应用时恢复这两项。
  const applySavedView = (filters: SavedViewFilters) => {
    setKeyword(typeof filters.keyword === "string" ? filters.keyword : "");
    setStatus(typeof filters.status === "string" && STATUS_LABEL[filters.status] ? filters.status : "");
  };
  const rows = q.data?.leads ?? [];
  const total = q.data?.total ?? 0;

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (l: Lead) => {
    setForm({
      company: l.company,
      country: l.country || "",
      contact: l.contact || "",
      email: l.email || "",
      phone: l.phone || "",
      source: l.source || "手动录入",
      intent: (["高", "中", "低"].includes((l.intent || "").replace(/意向$/, "")) ? (l.intent || "").replace(/意向$/, "") : "中") as FormState["intent"],
      status: l.status || "new",
    });
    setSaveError(null);
    setEditing(l);
  };

  const save = async () => {
    if (!form.company.trim()) {
      setSaveError("公司必填。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const payload = {
        company: form.company.trim(),
        country: form.country.trim(),
        contact: form.contact.trim(),
        email: form.email.trim(),
        phone: form.phone.trim(),
        source: form.source.trim() || "手动录入",
        intent: form.intent,
        status: form.status,
      };
      if (showCreate) {
        await apiClient("/api/leads", { method: "POST", body: JSON.stringify(payload) });
      } else if (editing) {
        await apiClient(`/api/leads/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(payload),
        });
      }
      invalidateQueries("leads");
      await q.refetch();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  const remove = async (l: Lead) => {
    if (!await confirmDialog(`确定删除线索「${l.company}」吗？删除后会移入垃圾箱，30 天后自动清除。`, { danger: true })) return;
    try {
      await apiClient(`/api/leads/${encodeURIComponent(l.id)}`, {
        method: "DELETE",
        body: JSON.stringify({ reason: "手动删除" }),
      });
      invalidateQueries("leads");
      await q.refetch();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  // 线索转客户（2026-12-07）：后端已有 POST /api/leads/:id/convert，之前前端没接按钮，
  // 只能去「客户」页手动新建再回头处理线索。现一键转换：按线索信息建客户（阶段 询盘、
  // C 级），线索状态变「已转化」并关联新建的客户。
  const convert = async (l: Lead) => {
    if (!await confirmDialog(`把线索「${l.company}」转成客户吗？将在「客户」页新建一条客户记录，线索状态变为「已转化」。`)) return;
    setConvertingId(l.id);
    try {
      await apiClient(`/api/leads/${encodeURIComponent(l.id)}/convert`, {
        method: "POST",
        body: JSON.stringify({ customerMode: "create", createDeal: false }),
      });
      invalidateQueries("leads");
      // 转线索会新建一条客户记录，客户页的缓存也要清掉，否则去客户页看不到新客户。
      invalidateQueries("customers-");
      await q.refetch();
      toast.success(`「${l.company}」已转成客户，可在「客户」页查看。`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "转化失败");
    } finally {
      setConvertingId("");
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>线索</h1>
          <p>{q.data ? `${total} 条线索` : "加载中"} · 自动搜客与 Google Maps 同步的线索先到这里</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="subtle"
            onClick={() => {
              invalidateQueries("leads");
              q.refetch();
            }}
          >
            刷新
          </Button>
          <Button magnetic onClick={openCreate}>新建线索</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索公司、联系人、邮箱…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
        <Select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="线索状态" style={{ width: 140 }}>
          <option value="">全部状态</option>
          {Object.entries(STATUS_LABEL).map(([v, label]) => (
            <option key={v} value={v}>{label}</option>
          ))}
        </Select>
      </div>
      <SavedViewsBar
        scope="leads"
        currentFilters={{ keyword: keyword.trim(), status }}
        onApply={applySavedView}
      />

      <Card title={<>线索 <span className="count-pill">{total}</span></>}>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有线索" hint="自动搜客跑起来后，线索会自动出现在这里；也可以点右上角「新建线索」手工录入。" />
        ) : (
          <Table<Lead>
            columns={[
              { key: "company", label: "公司", render: (r) => <span className="cell-primary">{r.company}</span> },
              { key: "country", label: "国家" },
              { key: "contact", label: "联系人" },
              { key: "email", label: "邮箱" },
              { key: "source", label: "来源", render: (r) => <Badge tone="muted">{r.source}</Badge> },
              {
                key: "score",
                label: "智能评分",
                sortable: true,
                numeric: true,
                sortValue: (r) => calcLeadScore(r).total,
                render: (r) => {
                  const s = calcLeadScore(r);
                  const tone = s.total >= 80 ? "var(--green)" : s.total >= 60 ? "var(--amber)" : "var(--muted)";
                  return (
                    <span style={{ display: "inline-flex", alignItems: "center", gap: 8 }}>
                      <span className="num" style={{ fontWeight: 600, color: tone }}>{s.total}</span>
                      <span style={{ width: 56, height: 6, borderRadius: 3, background: "var(--surface-muted)", overflow: "hidden", display: "inline-block" }}>
                        <span style={{ display: "block", width: `${s.total}%`, height: "100%", background: tone }} />
                      </span>
                    </span>
                  );
                },
              },
              { key: "status", label: "状态", render: (r) => <span>{STATUS_LABEL[r.status || ""] || r.status || "待跟进"}</span> },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    {r.status !== "converted" && (
                      <button
                        className="btn btn-ghost"
                        disabled={convertingId === r.id}
                        onClick={() => convert(r)}
                      >
                        {convertingId === r.id ? "转化中…" : "转成客户"}
                      </button>
                    )}
                    <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>
                    <button className="btn btn-ghost" onClick={() => remove(r)}>删除</button>
                  </span>
                ),
              },
            ]}
            rows={rows}
            serverPagination={{ total, page, pageSize: 20, onPageChange: setPage }}
            stagger
            selectedRowId={route.query.get("id") || undefined}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建线索" : `编辑线索：${editing?.company}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              公司 *
              <Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} placeholder="公司名" />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                国家
                <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} placeholder="例如：阿联酋" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                联系人
                <Input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} placeholder="联系人姓名" />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                邮箱
                <Input value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="name@company.com" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                电话
                <Input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} placeholder="电话号码" />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                来源
                <Input value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })} placeholder="例如：手动录入" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                意向
                <Select value={form.intent} onChange={(e) => setForm({ ...form, intent: e.target.value as FormState["intent"] })}>
                  {INTENT_OPTIONS.map((v) => (
                    <option key={v} value={v}>{v}意向</option>
                  ))}
                </Select>
              </label>
            </div>
            {editing && (
              <div style={{ border: "1px solid var(--line)", borderRadius: "var(--r-card)", padding: 12 }}>
                <div style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                  智能评分：{calcLeadScore(editing).total} / 100（只做展示，不改意向分级）
                </div>
                {calcLeadScore(editing).details.map((d) => (
                  <div key={d.label} style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, color: "var(--muted)", marginTop: 4 }}>
                    <span style={{ width: 72, flex: "none" }}>{d.label}</span>
                    <span className="num" style={{ width: 28, textAlign: "right", color: "var(--ink)", fontWeight: 600 }}>{d.score}</span>
                    <span style={{ width: 80, height: 6, borderRadius: 3, background: "var(--surface-muted)", overflow: "hidden", display: "inline-block" }}>
                      <span style={{ display: "block", width: `${(d.score / d.max) * 100}%`, height: "100%", background: "var(--brand)" }} />
                    </span>
                    <span>{d.reason}</span>
                  </div>
                ))}
              </div>
            )}
            {editing && (
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                状态
                <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                  <option value="new">新线索</option>
                  <option value="following">跟进中</option>
                  <option value="converted">已转化</option>
                  <option value="invalid">无效</option>
                </Select>
              </label>
            )}
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
