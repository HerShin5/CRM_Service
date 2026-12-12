/**
 * 客户：表格视图 + 三栏详情（?id= 深链）+ 保存视图 + 新建。范围切换（我的 / 团队 / 公共池）。
 */
import { useEffect, useMemo, useState } from "react";
import { api, apiClient, CONTACT_METHODS, CUSTOMER_SOURCES } from "../api";
import type { Customer, CustomerContactMethod } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { useToast } from "../components/Toast";
import { navigate, useRoute } from "../router";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Table, TableSkeleton, useDebouncedValue } from "../components/ui";
import { SampleBadge } from "../components/SampleTag";
import { confirmDialog } from "../components/Confirm";
import { CustomerDetailView } from "../components/CustomerDetail";
import { SavedViewsBar } from "../components/SavedViews";
import type { SavedViewFilters } from "../api";
import { SystemDeep } from "./deep/SystemDeep";
import { AccordionSection } from "../components/Accordion";

const GRADE_OPTIONS = ["S", "A", "B", "C", "D"] as const;

/** 签页过滤口径（只按真实值，不硬编 stage 值）。
 * 后端 Customer.stage 是自由字符串（z.string，创建/导入默认 "询盘"，见 backend/src/routes/customers.ts；
 * 种子数据里出现的真实值还有 "已报价" / "样品" / "谈判" / "成交"）；lifecycleStatus 只有 "open" | "won"。
 * - 全部：不过滤。
 * - 已成交：lifecycleStatus === "won"（抽屉里「已成交 / 跟进中」同一口径）。
 * - 待联系：未成交且 stage === "询盘"——新建客户的默认值，即还没联系过；这是最接近「待联系」的真实口径，
 *   「待联系」本身没有对应的 stage 值。
 * - 跟进中：未成交且 stage 既不是 "询盘" 也不是 "丢单"——"已联系" / "已报价" / "样品" / "谈判"
 *   及以后新增的自由 stage 值都落在这里。
 * - "丢单" 只在「全部」里出现：丢了的单既不属于跟进中，也不属于待联系。 */
type CustomerTab = "all" | "following" | "won" | "pending";
const CUSTOMER_TABS: { key: CustomerTab; label: string }[] = [
  { key: "all", label: "全部" },
  { key: "following", label: "跟进中" },
  { key: "won", label: "已成交" },
  { key: "pending", label: "待联系" },
];
function tabMatches(tab: CustomerTab, c: Customer): boolean {
  if (tab === "all") return true;
  if (tab === "won") return c.lifecycleStatus === "won";
  if (c.lifecycleStatus === "won") return false;
  if (tab === "pending") return c.stage === "询盘";
  return c.stage !== "询盘" && c.stage !== "丢单";
}

/** 阶段列归一化成 4 种状态（方向 3 的淡底徽章 + 圆点）：已成交 / 报价中 / 待联系 / 跟进中。
 * 原始 stage 文本仍在抽屉里原样显示，这里只归一化表格列。 */
function stageBadge(c: Customer): { tone: "green" | "amber" | "muted" | "info"; label: string } {
  if (c.lifecycleStatus === "won") return { tone: "green", label: "已成交" };
  if (c.stage === "已报价") return { tone: "amber", label: "报价中" };
  if (c.stage === "询盘") return { tone: "muted", label: "待联系" };
  return { tone: "info", label: "跟进中" };
}


/** 先跟谁（学 Pipedrive）：按客户名下最近一条未关闭商机的下一步时间分档：
 * 0 逾期（红）→ 1 今天（绿）→ 2 无下一步（黄警告）→ 3 未来；同档按时间升序，
 * 无下一步的按闲置天数降序。闲置天数 = 距 updatedAt 的天数。 */
function startOfDay(d: Date): number { const x = new Date(d); x.setHours(0,0,0,0); return x.getTime(); }
function idleDays(c: Customer): number | null {
  if (!c.updatedAt) return null;
  const t = new Date(c.updatedAt).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((startOfDay(new Date()) - startOfDay(new Date(t))) / 86400000));
}
function followRank(nextAt: string | undefined): number {
  if (!nextAt) return 2;
  const t = new Date(nextAt).getTime();
  if (Number.isNaN(t)) return 2;
  const today = startOfDay(new Date());
  if (t < today) return 0;
  if (t < today + 86400000) return 1;
  return 3;
}

export function Customers() {
  const route = useRoute();
  const toast = useToast();
  const { user } = useAuth();
  const canDeleteCustomer = ["manager", "admin", "super_admin"].includes(user?.role || "");
  const [scope, setScope] = useState<"mine" | "team" | "public">("mine");
  const [keyword, setKeyword] = useState("");
  const [tab, setTab] = useState<CustomerTab>("all");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Customer | null>(null);
  // 放回公池：用页面里的对话框输原因，不再用浏览器 prompt。
  const [showRelease, setShowRelease] = useState(false);
  const [releaseTarget, setReleaseTarget] = useState<Customer | null>(null);
  const [releaseReason, setReleaseReason] = useState("释放回公池");
  const [releasing, setReleasing] = useState(false);
  const [form, setForm] = useState({
    company: "",
    country: "",
    contact: "",
    contactMethod: "whatsapp" as CustomerContactMethod,
    contactValue: "",
    source: "",
    sourceCustom: "",
    customerNumber: "",
    grade: "C" as "S" | "A" | "B" | "C" | "D",
    tags: [] as string[],
    tagInput: "",
  });
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const [page, setPage] = useState(1);
  const debouncedKeyword = useDebouncedValue(keyword.trim());
  // 治理第3批：服务端分页+搜索+签页过滤（后端先权限范围、再过滤、后分页，
  // 「先跟谁」排序也在后端分页前做）；换范围/签页/关键词回到第 1 页。
  useEffect(() => { setPage(1); }, [scope, tab, debouncedKeyword]);
  const q = useQuery(
    `customers-${scope}-${tab}-${debouncedKeyword}-${page}`,
    () => apiClient<{ customers: Customer[]; total: number; scopeCounts?: Record<string, number>; tabCounts?: Record<string, Record<string, number>> }>(
      `/api/customers?scope=${scope}&tab=${tab}&page=${page}&pageSize=20${debouncedKeyword ? `&q=${encodeURIComponent(debouncedKeyword)}` : ""}`,
    ),
  );
  const total = q.data?.total ?? 0;
  const scopeCounts = q.data?.scopeCounts;
  const tabCounts = q.data?.tabCounts?.[scope === "public" ? "team" : scope];
  const dealsQ = useQuery("deals", () => api.deals.list());
  const nextAtByCustomer = useMemo(() => {
    const map = new Map<string, string>();
    for (const d of dealsQ.data?.deals ?? []) {
      if (d.stage === "成交" || d.stage === "丢单" || !d.nextActionAt) continue;
      const prev = map.get(d.customerId);
      if (!prev || d.nextActionAt < prev) map.set(d.customerId, d.nextActionAt);
    }
    return map;
  }, [dealsQ.data]);
  const selectedId = route.query.get("id") || null;
  const rows = q.data?.customers ?? [];
  const selected = rows.find((c) => c.id === selectedId) || null;
  // 签页/关键词/「先跟谁」排序都已在后端分页前完成，本页直接展示服务端顺序。
  const filtered = rows;

  const claim = async (c: Customer) => {
    try {
      await api.customers.claim(c.id);
      invalidateQueries("customers-");
      invalidateQueries("pool");
      invalidateQueries("customer-detail-");
      toast.success(`「${c.company}」已认领到你名下。`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "认领失败");
    }
  };
  const openRelease = (c: Customer) => {
    setReleaseReason("释放回公池");
    setReleaseTarget(c);
    setShowRelease(true);
  };
  // 保存视图：只存白名单内的现有筛选（scope/tab/keyword），应用时恢复这三项，缺省回默认值。
  const applySavedView = (filters: SavedViewFilters) => {
    const nextScope = filters.scope;
    setScope(nextScope === "team" || nextScope === "public" ? nextScope : "mine");
    const nextTab = filters.tab;
    setTab(nextTab === "following" || nextTab === "won" || nextTab === "pending" ? nextTab : "all");
    setKeyword(typeof filters.keyword === "string" ? filters.keyword : "");
  };

  const resetForm = () => setForm({ company: "", country: "", contact: "", contactMethod: "whatsapp", contactValue: "", source: "", sourceCustom: "", customerNumber: "", grade: "C", tags: [], tagInput: "" });

  const openCreate = () => {
    resetForm();
    setEditing(null);
    setSaveError(null);
    setShowCreate(true);
  };

  const contactValueOf = (c: Customer): string => {
    const method = c.contactMethod || "whatsapp";
    return method === "telegram" ? c.telegram || ""
      : method === "wecom" ? c.wechat || ""
      : method === "phone" ? c.phone || ""
      : method === "email" ? c.email || ""
      : c.whatsapp || "";
  };

  const openEdit = (c: Customer) => {
    // 来源回显：存的是「其他：说明」或不在选项里的自定义值时，
    // 还原成「其他 + 说明」，不再回显空/串列。
    const rawSource = (c.source || "").trim();
    const isPreset = (CUSTOMER_SOURCES as readonly string[]).includes(rawSource);
    const customNote = rawSource.startsWith("其他：") ? rawSource.slice(3) : rawSource.startsWith("其他:") ? rawSource.slice(3) : !isPreset && rawSource ? rawSource : "";
    setForm({
      company: c.company,
      country: c.country,
      contact: c.contact,
      contactMethod: c.contactMethod || "whatsapp",
      contactValue: contactValueOf(c),
      source: customNote ? "其他" : rawSource,
      sourceCustom: customNote,
      customerNumber: c.customerNumber || "",
      grade: (c.grade || "C") as "S" | "A" | "B" | "C" | "D",
      tags: [...(c.tags || [])],
      tagInput: "",
    });
    setSaveError(null);
    setEditing(c);
  };

  const save = async () => {
    setSaveError(null);
    if (!form.company.trim() || !form.country.trim() || !form.contact.trim()) {
      setSaveError("公司、国家、联系人必填。");
      return;
    }
    if (form.source === "其他" && !form.sourceCustom.trim()) {
      setSaveError("来源选了「其他」，请填写具体来源说明。");
      return;
    }
    const source = form.source === "其他" ? `其他：${form.sourceCustom.trim()}` : form.source;
    const contactValue = form.contactValue.trim();
    const contactFields: Partial<Customer> =
      form.contactMethod === "whatsapp" ? { whatsapp: contactValue }
      : form.contactMethod === "telegram" ? { telegram: contactValue }
      : form.contactMethod === "wecom" ? { wechat: contactValue }
      : form.contactMethod === "phone" ? { phone: contactValue }
      : { email: contactValue };
    setSaving(true);
    try {
      const payload = {
        company: form.company.trim(),
        country: form.country.trim(),
        contact: form.contact.trim(),
        contactMethod: form.contactMethod,
        source,
        customerNumber: form.customerNumber.trim(),
        grade: form.grade,
        tags: form.tags,
        ...contactFields,
      };
      if (editing) {
        await api.customers.update(editing.id, payload);
      } else {
        await api.customers.create(payload);
      }
      invalidateQueries("customers-");
      invalidateQueries("customer-detail-");
      invalidateQueries("dashboard-");
      setShowCreate(false);
      setEditing(null);
      resetForm();
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  };

  // 后端没有 DELETE /api/customers/:id，删除走 POST /api/customers/bulk-delete。
  // 注意：公池客户 bulk-delete 会跳过（404），想删公池客户须先领取到自己名下。
  const remove = async (c: Customer) => {
    if (!await confirmDialog(`确定删除客户「${c.company}」吗？删除后会连同它的商机、跟进一起删掉。`, { danger: true })) return;
    try {
      await apiClient("/api/customers/bulk-delete", {
        method: "POST",
        body: JSON.stringify({ ids: [c.id] }),
      });
      invalidateQueries("customers-");
      invalidateQueries("dashboard-");
      // 删客户会连同它的商机一起删掉，商机页的缓存也要清掉。
      invalidateQueries("deals");
      if (selectedId === c.id) navigate("/customers");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const create = save;

  return (
    <div className="page-grid">
      {selectedId ? (
        <CustomerDetailView
          id={selectedId}
          fallback={selected}
          canDelete={canDeleteCustomer}
          currentUserId={user?.id}
          currentRole={user?.role}
          onEdit={openEdit}
          onClaim={claim}
          onRelease={openRelease}
          onDelete={remove}
        />
      ) : (
        <>
      <div className="page-head">
        <div>
          <h1>客户</h1>
          <p>{q.data ? `当前筛选 ${total} 个 · 本范围共 ${scopeCounts?.[scope] ?? total} 个` : "加载中"} · 范围决定你能看到谁的客户</p>
        </div>
        <Button magnetic onClick={openCreate}>新建客户</Button>
      </div>

      <div className="toolbar">
        <Select value={scope} onChange={(e) => setScope(e.target.value as typeof scope)} aria-label="范围" style={{ width: 160 }}>
          <option value="mine">我的客户{scopeCounts ? `（${scopeCounts.mine ?? 0}）` : ""}</option>
          <option value="team">团队客户{scopeCounts ? `（${scopeCounts.team ?? 0}）` : ""}</option>
          <option value="public">公共池{scopeCounts ? `（${scopeCounts.public ?? 0}）` : ""}</option>
        </Select>
        <Input placeholder="搜索公司、联系人、国家…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>
      <SavedViewsBar
        scope="customers"
        currentFilters={{ scope, tab, keyword: keyword.trim() }}
        onApply={applySavedView}
      />

      <Card spotlight title={<>客户 <span className="count-pill">{total}</span></>}>
        {q.loading ? (
          <TableSkeleton rows={8} />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : (
          <>
            <div className="seg-row">
              <div className="seg" role="tablist" aria-label="按状态筛选客户">
                {CUSTOMER_TABS.map((t) => (
                  <button
                    key={t.key}
                    type="button"
                    role="tab"
                    aria-selected={tab === t.key}
                    className={tab === t.key ? "on" : undefined}
                    onClick={() => setTab(t.key)}
                  >
                    {t.label}{tabCounts ? ` ${tabCounts[t.key] ?? 0}` : ""}
                  </button>
                ))}
              </div>
            </div>
            {filtered.length === 0 ? (
              <EmptyState compact title="当前筛选下没有客户" hint={tabCounts ? `本范围共 ${tabCounts.all ?? 0} 个（跟进中 ${tabCounts.following ?? 0} · 已成交 ${tabCounts.won ?? 0} · 待联系 ${tabCounts.pending ?? 0}），换个签页看看。` : "换个签页、范围或关键词试试，也可以新建一个客户。"} />
            ) : (
          <Table<Customer>
            columns={[
              { key: "company", label: "公司", render: (r) => <span className="cell-primary">{r.company}<SampleBadge name={r.company} /></span> },
              { key: "country", label: "国家" },
              { key: "contact", label: "联系人" },
              {
                key: "stage",
                label: "阶段",
                render: (r) => {
                  const s = stageBadge(r);
                  return (
                    <Badge tone={s.tone} dot>
                      {s.label}
                    </Badge>
                  );
                },
              },
              {
                key: "follow",
                label: "下一步 / 闲置",
                render: (r) => {
                  const nextAt = nextAtByCustomer.get(r.id);
                  const rank = followRank(nextAt);
                  const idle = idleDays(r);
                  const color = rank === 0 ? "var(--rose)" : rank === 1 ? "var(--green, #16a34a)" : rank === 2 ? "#B45309" : "var(--muted)";
                  const idleColor = idle === null ? "var(--muted)" : idle >= 14 ? "var(--rose)" : idle >= 7 ? "#B45309" : "var(--muted)";
                  return (
                    <span style={{ display: "grid", gap: 2, fontSize: 12 }}>
                      <span style={{ color, fontWeight: rank <= 1 ? 600 : 400 }}>
                        {rank === 0 ? `逾期 ${nextAt?.slice(0, 10)}` : rank === 1 ? "今天跟进" : rank === 2 ? "无下一步" : nextAt?.slice(0, 10)}
                      </span>
                      <span style={{ color: idleColor }}>{idle === null ? "闲置 —" : idle === 0 ? "今天有更新" : `闲置 ${idle} 天`}</span>
                    </span>
                  );
                },
              },
              { key: "grade", label: "分级", render: (r) => <span className={`grade grade-${r.grade.toLowerCase()}`}>{r.grade}</span> },
              {
                key: "tags",
                label: "标签",
                render: (r) =>
                  (r.tags || []).length === 0 ? (
                    "—"
                  ) : (
                    <span style={{ display: "inline-flex", gap: 4, flexWrap: "wrap" }}>
                      {(r.tags || []).map((t) => (
                        <span key={t} className="tag">{t}</span>
                      ))}
                    </span>
                  ),
              },
              { key: "amount", label: "金额", sortable: true, numeric: true, render: (r) => <span className="num">¥{r.amount.toLocaleString()}</span> },
              { key: "source", label: "来源" },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <span style={{ display: "inline-flex", gap: 8 }}>
                    {!r.ownerId && (
                      <button
                        className="btn btn-ghost"
                        onClick={(e) => { e.stopPropagation(); claim(r); }}
                      >
                        认领
                      </button>
                    )}
                    <button
                      className="btn btn-ghost"
                      onClick={(e) => { e.stopPropagation(); openEdit(r); }}
                    >
                      编辑
                    </button>
                    {canDeleteCustomer && (
                      <button
                        className="btn btn-ghost"
                        onClick={(e) => { e.stopPropagation(); remove(r); }}
                      >
                        删除
                      </button>
                    )}
                  </span>
                ),
              },
            ]}
            rows={filtered}
            serverPagination={{ total, page, pageSize: 20, onPageChange: setPage }}
            stagger
            selectedRowId={selectedId || undefined}
            tintedHead
            onRowClick={(r) => navigate(`/customers?id=${r.id}`)}
          />
            )}
          </>
        )}
      </Card>

        </>
      )}

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建客户" : `编辑客户：${editing?.company}`} onClose={() => { setShowCreate(false); setEditing(null); }}>
          <div className="field">
            <label>公司 *</label>
            <Input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} placeholder="公司名" />
          </div>
          <div className="field">
            <label>国家 *</label>
            <Input value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} placeholder="如：阿联酋" />
          </div>
          <div className="field">
            <label>联系人 *</label>
            <Input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} placeholder="联系人姓名" />
          </div>
          <div className="field">
            <label>联系方式</label>
            <Select value={form.contactMethod} onChange={(e) => setForm({ ...form, contactMethod: e.target.value as CustomerContactMethod })}>
              {CONTACT_METHODS.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </Select>
          </div>
          <div className="field">
            <label>{CONTACT_METHODS.find((m) => m.value === form.contactMethod)?.label} 账号</label>
            <Input
              value={form.contactValue}
              onChange={(e) => setForm({ ...form, contactValue: e.target.value })}
              placeholder={CONTACT_METHODS.find((m) => m.value === form.contactMethod)?.placeholder}
            />
          </div>
          <div className="field">
            <label>客户来源（可留空）</label>
            <Select value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value, sourceCustom: "" })}>
              <option value="">— 留空 —</option>
              {CUSTOMER_SOURCES.map((s) => (
                <option key={s} value={s}>{s}</option>
              ))}
            </Select>
          </div>
          {form.source === "其他" && (
            <div className="field">
              <label>来源说明</label>
              <Input value={form.sourceCustom} onChange={(e) => setForm({ ...form, sourceCustom: e.target.value })} placeholder="请填写具体来源" />
            </div>
          )}
          <div className="field">
            <label>客户号码（可留空）</label>
            <Input value={form.customerNumber} onChange={(e) => setForm({ ...form, customerNumber: e.target.value })} placeholder="客户编号" />
          </div>
          <div className="field">
            <label>分级</label>
            <Select value={form.grade} onChange={(e) => setForm({ ...form, grade: e.target.value as "S" | "A" | "B" | "C" | "D" })}>
              {GRADE_OPTIONS.map((g) => (
                <option key={g} value={g}>{g} 级{g === "S" ? "（最高）" : ""}</option>
              ))}
            </Select>
          </div>
          <div className="field">
            <label>标签（回车添加，点 × 删除）</label>
            <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginBottom: 6 }}>
              {form.tags.map((t) => (
                <Badge key={t} tone="muted">
                  {t}{" "}
                  <button
                    type="button"
                    aria-label={`删除标签 ${t}`}
                    onClick={() => setForm({ ...form, tags: form.tags.filter((x) => x !== t) })}
                    style={{ border: 0, background: "none", cursor: "pointer", color: "var(--muted)", padding: 0, fontSize: 12 }}
                  >
                    ×
                  </button>
                </Badge>
              ))}
            </div>
            <Input
              value={form.tagInput}
              onChange={(e) => setForm({ ...form, tagInput: e.target.value })}
              onKeyDown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                const v = form.tagInput.trim();
                if (!v || form.tags.includes(v) || form.tags.length >= 20) return;
                setForm({ ...form, tags: [...form.tags, v], tagInput: "" });
              }}
              placeholder="输入标签后按回车，例如：VIP 客户"
            />
          </div>
          {saveError && <p style={{ color: "var(--rose)", fontSize: 12 }}>{saveError}</p>}
          <div style={{ display: "flex", justifyContent: "flex-end", gap: 8 }}>
            <Button variant="subtle" onClick={() => { setShowCreate(false); setEditing(null); }}>
              取消
            </Button>
            <Button onClick={create} disabled={saving}>
              {saving ? "保存中…" : "保存"}
            </Button>
          </div>
        </Modal>
      )}

      {showRelease && releaseTarget && (
        <Modal title={`把「${releaseTarget.company}」放入公池`} onClose={() => setShowRelease(false)}>
          <div className="field">
            <label>原因（会记录在案）</label>
            <Input
              value={releaseReason}
              onChange={(e) => setReleaseReason(e.target.value)}
              placeholder="比如：客户暂无意向，释放回公池"
            />
          </div>
          <div style={{ display: "flex", gap: 8, justifyContent: "flex-end", marginTop: 16 }}>
            <Button variant="subtle" onClick={() => setShowRelease(false)}>
              取消
            </Button>
            <Button
              disabled={releasing}
              onClick={async () => {
                const text = releaseReason.trim() || "释放回公池";
                setReleasing(true);
                try {
                  await api.customers.release(releaseTarget.id, text);
                  invalidateQueries("customers-");
                  invalidateQueries("customer-detail-");
                  invalidateQueries("pool");
                  setShowRelease(false);
                  navigate("/customers");
                  toast.success(`「${releaseTarget.company}」已放入公池，其他人可以认领。`);
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "放入公池失败");
                } finally {
                  setReleasing(false);
                }
              }}
            >
              {releasing ? "放入中…" : "确认放入公池"}
            </Button>
          </div>
        </Modal>
      )}
      {!selectedId && (<AccordionSection title="客户导入导出" summary="CSV 粘贴/选文件导入，一键导出客户清单" hideCardHead><SystemDeep section="customer-io" /></AccordionSection>)}
    </div>
  );
}
