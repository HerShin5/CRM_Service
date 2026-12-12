/**
 * 单据平台：PI / CI / 报价单等外贸单据列表 + 新建 / 编辑。
 * 数据来自 GET /api/trade-documents（后端 trade-documents.ts）。
 * 注意：该接口不传 orderId 时只返回最近 9 条单据。
 * 单据金额由明细行 quantity × unitPrice 汇总（后端不直接返回总金额）。
 * 编辑走 PATCH /api/trade-documents/:id（须发完整单据体；已审批/已导出的单据后端会 409 拒绝，
 * 请另存新版本）。新建走 POST /api/trade-documents（标题、单据号、出单日期、至少一行明细必填；
 * 卖方公司由单据默认配置补齐，未配置时后端会 400 提示）。
 * BACKEND GAP：后端没有 DELETE /api/trade-documents/:id，单据删不掉——页内「删除」按钮会明说这一点，
 * 等后端补了删除接口再接线，不要静默失败。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { Badge, Button, Card, CurrencyInput, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { SampleBadge } from "../components/SampleTag";
import { confirmDialog } from "../components/Confirm";
import { DatePicker } from "../components/DatePicker";
import { shanghaiToday } from "../local-date";
import { DocumentDeep } from "./deep/DocumentDeep";
import { TripleApprovalProgress, type TripleApprovalVote } from "../components/TripleApproval";

type DocumentType = "PI" | "CI" | "PO" | "CUSTOMS" | "PL" | "CONTRACT" | "QUOTATION" | "COO" | "SHIPPING";
type DocumentStatus = "draft" | "ready" | "pending_approval" | "approved" | "rejected" | "exported";

interface TradeDocumentItem {
  product?: string;
  quantity: number;
  unitPrice: number;
}

interface TradeDocument {
  id: string;
  number: string;
  type: DocumentType;
  title?: string;
  buyer: string;
  seller?: string;
  currency: string;
  status: DocumentStatus;
  approvalVotes?: TripleApprovalVote[];
  submittedByName?: string;
  issueDate: string;
  updatedAt: string;
  items: TradeDocumentItem[];
}

const TYPE_LABEL: Record<DocumentType, string> = {
  PI: "PI 形式发票",
  CI: "CI 商业发票",
  PO: "PO 采购订单",
  CUSTOMS: "报关单",
  PL: "装箱单",
  CONTRACT: "合同",
  QUOTATION: "报价单",
  COO: "原产地证",
  SHIPPING: "运输单据",
};

const STATUS_LABEL: Record<DocumentStatus, string> = {
  draft: "草稿",
  ready: "待提交",
  pending_approval: "待审批",
  approved: "已通过",
  rejected: "已驳回",
  exported: "已导出",
};

const STATUS_TONE: Record<DocumentStatus, "muted" | "amber" | "green" | "rose"> = {
  draft: "muted",
  ready: "amber",
  pending_approval: "amber",
  approved: "green",
  rejected: "rose",
  exported: "green",
};

function totalAmount(doc: TradeDocument): number {
  return (doc.items ?? []).reduce((sum, item) => sum + Number(item.quantity || 0) * Number(item.unitPrice || 0), 0);
}


interface FormState {
  type: DocumentType;
  title: string;
  number: string;
  issueDate: string;
  buyer: string;
  seller: string;
  currency: string;
  itemProduct: string;
  itemQty: string;
  itemUnitPrice: string;
}

const EMPTY_FORM: FormState = {
  type: "PI",
  title: "",
  number: "",
  issueDate: shanghaiToday(),
  buyer: "",
  seller: "",
  currency: "USD",
  itemProduct: "",
  itemQty: "1",
  itemUnitPrice: "",
};

export function Documents() {
  const toast = useToast();
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<TradeDocument | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const q = useQuery("trade-documents", () => apiClient<{ documents: TradeDocument[] }>("/api/trade-documents"));

  const rows = useMemo(() => {
    const list = q.data?.documents ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((d) =>
      [d.number, d.buyer, TYPE_LABEL[d.type], d.type].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setSaveError(null);
    setShowCreate(true);
  };

  const openEdit = (d: TradeDocument) => {
    const firstItem = d.items?.[0];
    setForm({
      type: d.type,
      title: d.title || `${TYPE_LABEL[d.type]} ${d.number}`,
      number: d.number,
      issueDate: (d.issueDate || "").slice(0, 10) || shanghaiToday(),
      buyer: d.buyer || "",
      seller: d.seller || "",
      currency: d.currency || "USD",
      itemProduct: firstItem?.product || "",
      itemQty: String(firstItem?.quantity ?? 1),
      itemUnitPrice: String(firstItem?.unitPrice ?? ""),
    });
    setSaveError(null);
    setEditing(d);
  };

  const refresh = async () => {
    invalidateQueries("trade-documents");
    await q.refetch();
  };

  const save = async () => {
    if (!form.title.trim()) {
      setSaveError("请填写单据标题。");
      return;
    }
    if (!form.number.trim()) {
      setSaveError("请填写单据号。");
      return;
    }
    if (!form.issueDate.trim()) {
      setSaveError("请填写出单日期。");
      return;
    }
    if (!form.itemProduct.trim()) {
      setSaveError("至少填一项明细产品（产品名必填）。");
      return;
    }
    setSaving(true);
    setSaveError(null);
    try {
      const items = [
        {
          product: form.itemProduct.trim(),
          quantity: Number(form.itemQty) || 0,
          unitPrice: Number(form.itemUnitPrice) || 0,
        },
      ];
      if (showCreate) {
        await apiClient("/api/trade-documents", {
          method: "POST",
          body: JSON.stringify({
            type: form.type,
            title: form.title.trim(),
            number: form.number.trim(),
            issueDate: form.issueDate.trim(),
            buyer: form.buyer.trim(),
            seller: form.seller.trim(),
            currency: form.currency,
            items,
          }),
        });
      } else if (editing) {
        // PATCH 须发完整单据体；其余明细行后端没有返回的只保留第一行，改明细请去单据详情里改。
        await apiClient(`/api/trade-documents/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({
            type: form.type,
            title: form.title.trim(),
            number: form.number.trim(),
            issueDate: form.issueDate.trim(),
            buyer: form.buyer.trim(),
            seller: form.seller.trim(),
            currency: form.currency,
            items,
            status: editing.status,
          }),
        });
      }
      await refresh();
      setShowCreate(false);
      setEditing(null);
      setForm(EMPTY_FORM);
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  // BACKEND GAP：后端没有 DELETE /api/trade-documents/:id。按钮保留、但点开就明说缺接口，
  // 而不是假装删了或静默失败。
  const remove = async (d: TradeDocument) => {
    if (!await confirmDialog(`要删除单据「${d.number}」吗？`, { danger: true })) return;
    toast.error("删不了：后端暂无删除单据接口。如需删除，请联系后端补齐接口。");
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>单据平台</h1>
          <p>{q.data ? `${rows.length} 张单据 · PI / CI / 报价单等外贸单据` : "加载中"}</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button
            variant="subtle"
            onClick={() => {
              invalidateQueries("trade-documents");
              q.refetch();
            }}
          >
            刷新
          </Button>
          <Button magnetic onClick={openCreate}>新建单据</Button>
        </div>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索单据号、客户…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState compact title="暂无单据" hint="从商机或订单一键生成 PI / CI 后，单据会出现在这里；也可以点右上角「新建单据」手工建。" />
        ) : (
          <Table<TradeDocument>
            columns={[
              { key: "number", label: "单据号", render: (r) => <span className="cell-primary">{r.number}</span> },
              { key: "type", label: "类型", render: (r) => <Badge tone="muted">{TYPE_LABEL[r.type]}</Badge> },
              { key: "buyer", label: "客户", render: (r) => <span>{r.buyer || "—"}<SampleBadge name={r.buyer} /></span> },
              { key: "seller", label: "卖方", render: (r) => r.seller || "未填（去设置填公司资料）" },
              {
                key: "amount",
                label: "金额",
                render: (r) => (
                  <span className="num">
                    {r.currency} {totalAmount(r).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                  </span>
                ),
              },
              {
                key: "status",
                label: "状态",
                render: (r) => <Badge tone={STATUS_TONE[r.status]} dot>{STATUS_LABEL[r.status]}</Badge>,
              },
              {
                key: "approval",
                label: "三方审批",
                render: (r) => <TripleApprovalProgress votes={r.approvalVotes} />,
              },
              { key: "issueDate", label: "创建时间", render: (r) => (r.issueDate || r.updatedAt || "").slice(0, 10) },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    <button className="btn btn-ghost" onClick={() => openEdit(r)}>编辑</button>
                    <button className="btn btn-ghost" onClick={() => remove(r)}>删除</button>
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建单据" : `编辑单据：${editing?.number}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div style={{ display: "grid", gap: 12 }}>
            {editing && (editing.status === "approved" || editing.status === "exported") && (
              <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>
                这张单据已{STATUS_LABEL[editing.status]}，后端不允许直接覆盖，保存会失败——请另存新版本。
              </p>
            )}
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              类型 *
              <Select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as DocumentType })}>
                {(Object.keys(TYPE_LABEL) as DocumentType[]).map((t) => (
                  <option key={t} value={t}>{TYPE_LABEL[t]}</option>
                ))}
              </Select>
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              标题 *
              <Input value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="例如：PI-2026-001 越野车顶行李架" />
            </label>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                单据号 *
                <Input value={form.number} onChange={(e) => setForm({ ...form, number: e.target.value })} placeholder="例如：PI-2026-001" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                出单日期 *
                <DatePicker value={form.issueDate} onChange={(v) => setForm({ ...form, issueDate: v })} />
              </label>
            </div>
            <div style={{ display: "flex", gap: 12 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                买方（客户）
                <Input value={form.buyer} onChange={(e) => setForm({ ...form, buyer: e.target.value })} placeholder="客户公司名" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 1 }}>
                卖方（我方公司，留空用默认配置回填）
                <Input value={form.seller} onChange={(e) => setForm({ ...form, seller: e.target.value })} placeholder="留空自动带默认卖方" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 110 }}>
                币种
                <CurrencyInput value={form.currency} onChange={(e) => setForm({ ...form, currency: e.target.value })} />
              </label>
            </div>
            <div style={{ fontSize: 13, fontWeight: 600 }}>明细（第一行；更多明细行请在单据详情里维护）</div>
            <div style={{ display: "flex", gap: 8 }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13, flex: 2, minWidth: 0 }}>
                产品 *
                <Input value={form.itemProduct} onChange={(e) => setForm({ ...form, itemProduct: e.target.value })} placeholder="产品名" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 80, minWidth: 0 }}>
                数量
                <Input value={form.itemQty} onChange={(e) => setForm({ ...form, itemQty: e.target.value })} inputMode="decimal" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13, width: 110, minWidth: 0 }}>
                单价
                <Input value={form.itemUnitPrice} onChange={(e) => setForm({ ...form, itemUnitPrice: e.target.value })} inputMode="decimal" />
              </label>
            </div>
            {saveError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{saveError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={() => { setShowCreate(false); setEditing(null); }}>取消</Button>
              <Button onClick={save} disabled={saving}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
      <DocumentDeep />
    </div>
  );
}
