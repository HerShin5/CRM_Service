/**
 * 权限审计：权限变更审计事件列表 + 角色权限矩阵总览。
 * 审计事件来自 GET /api/v1/access-audit-events（routes/iam.ts）；
 * 矩阵来自 GET /api/access-control/overview（roles / permissions）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Spinner, Table } from "../components/ui";
import { roleLabel, roleScopeLabel, statusLabel } from "../labels";

interface AuditEvent {
  id: string;
  actorName?: string;
  actorId?: string;
  action?: string;
  targetType?: string;
  targetName?: string;
  targetId?: string;
  reason?: string;
  createdAt?: string;
  [key: string]: unknown;
}

interface OverviewRole {
  id: string;
  name: string;
  code?: string;
  summary?: string;
  description?: string;
  memberCount?: number;
  permissionCount?: number;
  moduleCount?: number;
}

interface OverviewPermission {
  code: string;
  name: string;
  module: string;
  grants: Record<string, string>;
}

function fmt(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  // 统一上海时间、只换算一次（后端已给真实时刻，这里只做时区展示）。
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false, timeZone: "Asia/Shanghai" });
}
const ACTION_LABEL: Record<string, string> = {
  "member.create": "新建成员", "member.update": "修改成员", "member.delete": "删除成员",
  "organization.create": "新建组织", "organization.update": "修改组织", "organization.assign": "调整组织归属",
  "role.create": "新建角色", "role.clone": "复制角色", "role.update": "修改角色", "role.disable": "停用角色",
  "role.permissions.replace": "变更角色权限", "member.roles.replace": "变更成员角色",
  "member.grants.create": "新增成员授权", "member.grants.revoke": "撤销成员授权",
};

export function PermissionAudit() {
  const [keyword, setKeyword] = useState("");
  const auditQ = useQuery("permission-audit-events", () =>
    apiClient<{ events: AuditEvent[] }>("/api/v1/access-audit-events?limit=100"),
  );
  const overviewQ = useQuery("permission-audit-overview", () =>
    apiClient<{ roles: OverviewRole[]; permissions: OverviewPermission[] }>("/api/access-control/overview"),
  );
  const events = useMemo(() => {
    const list = auditQ.data?.events ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((e) =>
      [e.actorName, e.action, e.targetType, e.targetName, e.reason]
        .some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [auditQ.data, keyword]);
  const roles = overviewQ.data?.roles ?? [];
  const permissions = overviewQ.data?.permissions ?? [];

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>权限审计</h1>
          <p>
            {auditQ.data ? `${events.length} 条审计事件` : "加载中"} · 权限变更留痕与角色权限矩阵
            {overviewQ.data ? ` · 共 ${permissions.length} 项权限（已授权与覆盖同源统计）` : ""}
          </p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            auditQ.refetch();
            overviewQ.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <Card title="角色权限矩阵">
        {overviewQ.loading ? (
          <Spinner />
        ) : overviewQ.error ? (
          <ErrorState error={overviewQ.error} onRetry={() => overviewQ.refetch()} />
        ) : roles.length === 0 ? (
          <EmptyState title="没有角色数据" hint="权限总览接口暂无返回。" />
        ) : (
          <Table<OverviewRole>
            columns={[
              // 已授权与覆盖必须同源：都从同一份权限目录的授权标记数，
              // 不再一边用后端绑定行数、一边前端数目录（56 vs 55 就是这么来的）。
              { key: "name", label: "角色", render: (r) => <span className="cell-primary">{roleLabel(r.code || r.id, r.name)}</span> },
              { key: "scope", label: "权限范围", render: (r) => r.summary || r.description || roleScopeLabel(r.code || r.id) },
              { key: "memberCount", label: "成员", render: (r) => String(r.memberCount ?? 0) },
              {
                key: "granted",
                label: "已授权 / 全部",
                render: (r) => {
                  const total = permissions.length;
                  const granted = permissions.filter((p) => (p.grants?.[r.id] || "none") !== "none").length;
                  return (
                    <Badge tone={granted === 0 ? "muted" : granted === total && total > 0 ? "green" : "amber"}>
                      {granted}/{total} 项
                    </Badge>
                  );
                },
              },
              {
                key: "moduleCount",
                label: "涉及模块",
                render: (r) =>
                  `${new Set(permissions.filter((p) => (p.grants?.[r.id] || "none") !== "none").map((p) => p.module)).size} 个`,
              },
            ]}
            rows={roles}
          />
        )}
      </Card>

      <div className="toolbar">
        <Input placeholder="搜索操作人、动作、对象…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card title="审计事件">
        {auditQ.loading ? (
          <Spinner />
        ) : auditQ.error ? (
          <ErrorState error={auditQ.error} onRetry={() => auditQ.refetch()} />
        ) : events.length === 0 ? (
          <EmptyState title="没有审计事件" hint="暂无权限变更记录。" />
        ) : (
          <Table<AuditEvent>
            columns={[
              { key: "actorName", label: "操作人", render: (e) => e.actorName || e.actorId || "—" },
              { key: "action", label: "动作", render: (e) => ACTION_LABEL[e.action || ""] || statusLabel(e.action, "权限变更") },
              { key: "targetType", label: "对象类型", render: (e) => statusLabel(e.targetType, "其他对象") },
              { key: "targetName", label: "对象", render: (e) => e.targetName || e.targetId || "—" },
              { key: "reason", label: "原因", render: (e) => e.reason || "—" },
              { key: "createdAt", label: "时间（上海）", render: (e) => fmt(e.createdAt) },
            ]}
            rows={events}
          />
        )}
      </Card>
    </div>
  );
}
