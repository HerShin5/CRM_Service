/**
 * 审批中心：审批实例一览；待我审批的事项可直接同意或驳回；
 * 自己发起的进行中审批可以撤回。
 * 数据来自审批实例与审批任务接口（旧前端 platform-approvals 模块同源）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery, safeRandomUUID} from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { navigate } from "../router";
import { TripleApprovalProgress, type TripleApprovalVote } from "../components/TripleApproval";

interface ApprovalInstance {
  id: string;
  workflowName?: string;
  businessType?: string;
  businessId?: string;
  title: string;
  summary?: string;
  status: string;
  applicantName?: string;
  submittedAt?: string;
  completedAt?: string;
  updatedAt?: string;
}

/** MySQL 模式返回 snake_case，内存模式返回 camelCase，两边都兼容。 */
interface ApprovalTask {
  id: string;
  instance_id?: string;
  instanceId?: string;
  status: string;
  node_name?: string;
  nodeName?: string;
}

const BUSINESS_LABEL: Record<string, string> = {
  quote: "报价审批",
  discount: "折扣审批",
  customer_transfer: "客户转移",
  export: "数据导出",
  custom: "通用审批",
};

const STATUS_LABEL: Record<string, string> = {
  draft: "草稿",
  running: "待审批",
  approved: "已通过",
  rejected: "已驳回",
  withdrawn: "已撤回",
  cancelled: "已取消",
  failed: "异常",
};

const STATUS_TONE: Record<string, "green" | "amber" | "muted" | "rose"> = {
  running: "amber",
  approved: "green",
  rejected: "rose",
  draft: "muted",
  withdrawn: "muted",
  cancelled: "muted",
  failed: "rose",
};

function formatTime(value?: string): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString("zh-CN");
}

export function Approvals() {
  const { user } = useAuth();
  const [keyword, setKeyword] = useState("");
  const [actingId, setActingId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const iq = useQuery("approvals", () =>
    apiClient<{ instances: ApprovalInstance[] }>("/api/v1/approval-instances"),
  );
  const tq = useQuery("approval-tasks", () =>
    apiClient<{ tasks: ApprovalTask[] }>("/api/v1/approval-tasks?status=pending"),
  );
  const instances = iq.data?.instances ?? [];
  // 单据三方审批是独立于通用审批流的另一套（财务/主管/老板各一票），
  // 此前审批中心只读通用实例，单据提交后这里永远 0 条。现合并展示待审单据。
  const dq = useQuery("approvals-documents", () =>
    apiClient<{ documents: Array<{ id: string; number: string; type: string; title?: string; status: string; submittedByName?: string; submittedAt?: string; approvalVotes?: TripleApprovalVote[] }> }>("/api/trade-documents"),
  );
  const pendingDocs = (dq.data?.documents ?? []).filter((d) => d.status === "pending_approval");
  const pendingByInstance = useMemo(() => {
    const map = new Map<string, ApprovalTask>();
    for (const t of tq.data?.tasks ?? []) {
      const instanceId = String(t.instance_id || t.instanceId || "");
      if (instanceId && t.status === "pending") map.set(instanceId, t);
    }
    return map;
  }, [tq.data]);

  const rows = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    if (!kw) return instances;
    return instances.filter((i) =>
      [i.title, i.applicantName, BUSINESS_LABEL[i.businessType || ""] || i.businessType, STATUS_LABEL[i.status]]
        .some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [instances, keyword]);

  const loading = iq.loading || tq.loading;
  const error = iq.error || tq.error;

  const refresh = () => {
    invalidateQueries("approvals");
    invalidateQueries("approval-tasks");
    invalidateQueries("approvals-documents");
    iq.refetch();
    tq.refetch();
  };

  const decide = async (task: ApprovalTask, decision: "approve" | "reject") => {
    if (decision === "reject" && !await confirmDialog("确定驳回这条审批吗？", { danger: true })) return;
    setActingId(task.id);
    setActionError(null);
    try {
      await apiClient(`/api/v1/approval-tasks/${task.id}/${decision}`, {
        method: "POST",
        body: JSON.stringify({
          comment: "",
          idempotencyKey: `approval:${Date.now()}:${safeRandomUUID()}`,
        }),
      });
      refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "审批操作失败");
    } finally {
      setActingId(null);
    }
  };

  // 撤回自己发起的进行中审批（POST /api/v1/approval-instances/:id/withdraw，
  // 后端 routes/iam.ts；非申请人调用会被后端拒绝）。
  const withdraw = async (instance: ApprovalInstance) => {
    if (!await confirmDialog(`确定撤回审批「${instance.title}」吗？撤回后需要重新发起。`, { danger: true })) return;
    setActingId(instance.id);
    setActionError(null);
    try {
      await apiClient(`/api/v1/approval-instances/${instance.id}/withdraw`, {
        method: "POST",
        body: JSON.stringify({
          comment: "",
          idempotencyKey: `withdraw:${Date.now()}:${safeRandomUUID()}`,
        }),
      });
      refresh();
    } catch (e) {
      setActionError(e instanceof Error ? e.message : "撤回失败");
    } finally {
      setActingId(null);
    }
  };

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>审批中心</h1>
          <p>
            {iq.data
              ? `${rows.length + pendingDocs.length} 条审批 · 待我审批 ${pendingByInstance.size} 条 · 单据待三方审批 ${pendingDocs.length} 张`
              : "加载中"}
            · 待我审批的事项可直接同意或驳回
          </p>
        </div>
        <Button variant="subtle" onClick={refresh}>
          刷新
        </Button>
      </div>

      <div className="toolbar">
        <Input placeholder="搜索审批事项、申请人、类型…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      {actionError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{actionError}</p>}

      {pendingDocs.length > 0 && (
        <Card title="单据三方审批（财务 / 销售主管 / 老板各一票）">
          <Table
            columns={[
              { key: "number", label: "单据", render: (r: typeof pendingDocs[number]) => <span className="cell-primary">{r.number} · {r.title || r.type}</span> },
              { key: "submittedByName", label: "提交人", render: (r: typeof pendingDocs[number]) => r.submittedByName || "—" },
              { key: "votes", label: "三方进度", render: (r: typeof pendingDocs[number]) => <TripleApprovalProgress votes={r.approvalVotes} /> },
              { key: "submittedAt", label: "提交时间", render: (r: typeof pendingDocs[number]) => formatTime(r.submittedAt) },
              { key: "go", label: "操作", render: () => <button className="btn btn-ghost" onClick={() => navigate("/documents")}>去单据页投票</button> },
            ]}
            rows={pendingDocs}
          />
        </Card>
      )}
      <Card>
        {loading ? (
          <Spinner />
        ) : error ? (
          <ErrorState error={error} onRetry={refresh} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有审批" hint={pendingDocs.length ? "通用审批暂无；上方有单据待三方审批。" : "有人发起审批（报价、折扣、客户转移、单据三方审批等）后，会出现在这里。"} />
        ) : (
          <Table<ApprovalInstance>
            columns={[
              { key: "title", label: "审批事项", render: (r) => <span className="cell-primary">{r.title}</span> },
              { key: "applicantName", label: "申请人", render: (r) => r.applicantName || "—" },
              {
                key: "businessType",
                label: "类型",
                render: (r) => BUSINESS_LABEL[r.businessType || ""] || r.businessType || "通用审批",
              },
              {
                key: "status",
                label: "状态",
                render: (r) => (
                  <Badge tone={STATUS_TONE[r.status] || "muted"} dot>{STATUS_LABEL[r.status] || r.status}</Badge>
                ),
              },
              { key: "submittedAt", label: "申请时间", render: (r) => formatTime(r.submittedAt) },
              {
                key: "actions",
                label: "操作",
                render: (r) => {
                  const task = pendingByInstance.get(r.id);
                  const isMine = r.status === "running" && !!user && r.applicantName === user.name;
                  if (!task && !isMine) return "—";
                  return (
                    <span style={{ display: "inline-flex", gap: 8 }}>
                      {task && r.status === "running" && (
                        <>
                          <button className="btn btn-ghost" disabled={actingId === task.id} onClick={() => decide(task, "approve")}>
                            同意
                          </button>
                          <button className="btn btn-ghost" disabled={actingId === task.id} onClick={() => decide(task, "reject")}>
                            驳回
                          </button>
                        </>
                      )}
                      {isMine && (
                        <button className="btn btn-ghost" disabled={actingId === r.id} onClick={() => withdraw(r)}>
                          撤回
                        </button>
                      )}
                    </span>
                  );
                },
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
    </div>
  );
}
