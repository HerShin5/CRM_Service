/**
 * 平台运营（大修第2件 C批，最低优先）：租户管理、运营商、支持会话、平台审计。
 * 仅平台账号可见：先探 /api/iam/capabilities，source=platform 才渲染；
 * 普通账号（含公司管理员）侧边栏不出现入口，直接输地址也只看到无权说明，不暴露数据。
 * 后端 platformOperations 仅 MySQL 模式可用，未就绪时明确显示 503 原因。
 * 支持会话读租户数据是敏感动作：必须走申请→审批→开会话→读资源→终止，全程留审计。
 */
import { useState } from "react";
import { apiClient } from "../../api";
import { Button, Card, EmptyState, Input, Select, Spinner } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import { AccordionSection } from "../../components/Accordion";
import { roleLabel, statusLabel } from "../../labels";
import {
  DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge, Unavailable,
  asArr, asObj, errMsg, fmtTime, s, useLoader, type AnyObj,
} from "./DeepShared";

type Tab = "tenants" | "operators" | "support" | "audit";

export function PlatformDeep() {
  const capsQ = useLoader(() => apiClient<AnyObj>("/api/iam/capabilities", { timeoutMs: 8000 }), []);
  const [tab, setTab] = useState<Tab>("tenants");
  const source = s(asObj(capsQ.data?.snapshot).source);

  if (capsQ.loading) {
    return (
      <div className="page-grid">
        <div className="page-head"><div><h1>平台运营</h1><p>正在确认平台身份…</p></div></div>
        <Spinner />
      </div>
    );
  }
  if (capsQ.error) {
    return (
      <div className="page-grid">
        <div className="page-head"><div><h1>平台运营</h1><p>租户 · 运营商 · 支持会话 · 平台审计</p></div></div>
        <Unavailable title="平台运营加载失败" hint={`${capsQ.error}。服务可能正在重启，稍等几秒重试。`} />
        <RowActions><SmallButton onClick={() => void capsQ.reload()}>重试</SmallButton></RowActions>
      </div>
    );
  }
  if (source !== "platform") {
    return (
      <div className="page-grid">
        <div className="page-head">
          <div>
            <h1>平台运营</h1>
            <p>仅平台运营账号可见</p>
          </div>
        </div>
        <Unavailable
          title="当前账号不是平台运营账号"
          hint={capsQ.error
            ? `权限能力探活失败：${capsQ.error}。平台服务仅在 MySQL 持久化模式可用。`
            : "租户管理、运营商与支持会话只对平台身份开放；公司业务账号请用各自的业务页面，这里不展示任何租户数据。"}
        />
      </div>
    );
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>平台运营</h1>
          <p>租户 · 运营商 · 支持会话 · 平台审计（全部动作留审计）</p>
        </div>
      </div>
      <Card title="平台运营深水" sub="支持会话读租户数据必须先申请并获批，禁止绕过流程直接看客户数据">
        <div className="deep-grid">
          <DeepTabs
            tabs={[
              { key: "tenants", label: "租户管理" },
              { key: "operators", label: "运营商" },
              { key: "support", label: "支持会话" },
              { key: "audit", label: "概览与审计" },
            ]}
            value={tab}
            onChange={setTab}
          />
          {tab === "tenants" && <TenantsTab />}
          {tab === "operators" && <OperatorsTab />}
          {tab === "support" && <SupportTab />}
          {tab === "audit" && <AuditTab />}
        </div>
      </Card>
    </div>
  );
}

function usePlatform(path: string) {
  return useLoader(() => apiClient<AnyObj>(path), [path]);
}

function TenantsTab() {
  const q = usePlatform("/api/platform/v1/tenants");
  const tenants = asArr(q.data?.tenants ?? q.data?.items);
  const [form, setForm] = useState<Record<string, string>>({});
  const [adminForm, setAdminForm] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await q.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || q.error} />
      {q.loading ? <Spinner /> : tenants.length === 0 ? (
        <EmptyState title="暂无租户" hint="在下方创建第一个租户公司，再给它初始化管理员。" />
      ) : tenants.map((t) => (
        <div key={s(t.id)} className="deep-item deep-grid platform-tenant">
          <Kv rows={[
            ["租户", `${s(t.name)} · ${s(t.code)}`],
            ["状态", <StatusBadge key="st" value={s(t.status)} />],
            ["套餐 / 席位", `${s(t.planCode) || "—"} · ${s(t.seatLimit) || "—"}`],
            ["创建时间（上海）", fmtTime(t.createdAt)],
          ]} />
          <RowActions>
            {(s(t.status) === "active" || s(t.status) === "trial") && (
              <SmallButton danger disabled={!!busy} onClick={() => void act(`suspend-${s(t.id)}`, async () => {
                const reason = form[`reason-${s(t.id)}`]?.trim() || "";
                if (reason.length < 4) throw new Error("暂停必须填写原因（至少 4 个字，留审计），在下方原因框填写。");
                if (!await confirmDialog(`暂停租户「${s(t.name)}」吗？该公司成员将无法正常使用。`, { danger: true })) return "已取消。";
                await apiClient(`/api/platform/v1/tenants/${encodeURIComponent(s(t.id))}/suspend`, {
                  method: "POST", body: JSON.stringify({ reason }),
                });
                return "租户已暂停。";
              })}>暂停租户</SmallButton>
            )}
            {s(t.status) === "suspended" && (
              <SmallButton disabled={!!busy} onClick={() => void act(`restore-${s(t.id)}`, async () => {
                const reason = form[`reason-${s(t.id)}`]?.trim() || "";
                if (reason.length < 4) throw new Error("恢复必须填写原因（至少 4 个字，留审计），在下方原因框填写。");
                if (!await confirmDialog(`恢复租户「${s(t.name)}」吗？该公司成员将恢复正常使用。`)) return "已取消。";
                await apiClient(`/api/platform/v1/tenants/${encodeURIComponent(s(t.id))}/restore`, {
                  method: "POST", body: JSON.stringify({ reason }),
                });
                return "租户已恢复。";
              })}>恢复租户</SmallButton>
            )}
            {s(t.status) !== "active" && s(t.status) !== "trial" && s(t.status) !== "suspended" && (
              <span>当前状态（{statusLabel(s(t.status), "未知")}）不能暂停/恢复</span>
            )}
            <Field label={s(t.status) === "suspended" ? "恢复原因" : "暂停原因"}>
              <Input
                value={form[`reason-${s(t.id)}`] || ""}
                onChange={(e) => setForm({ ...form, [`reason-${s(t.id)}`]: e.target.value })}
                placeholder="至少 4 个字"
              />
            </Field>
          </RowActions>
        </div>
      ))}
      {tenants.length === 0 && q.data && <JsonView title="租户列表返回（原文）" data={q.data} />}
      <AccordionSection title="创建租户" summary="新建租户公司">
      <div className="deep-item deep-grid">
        <div className="deep-cols">
          <Field label="公司名称 *"><Input value={form.name || ""} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          <Field label="租户代码 *（唯一标识）"><Input value={form.code || ""} onChange={(e) => setForm({ ...form, code: e.target.value })} /></Field>
          <Field label="套餐代码"><Input value={form.planCode || ""} onChange={(e) => setForm({ ...form, planCode: e.target.value })} /></Field>
          <Field label="席位上限"><Input type="number" value={form.seatLimit || ""} onChange={(e) => setForm({ ...form, seatLimit: e.target.value })} /></Field>
          <Field label="创建原因"><Input value={form.reason || ""} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
        </div>
        <RowActions>
          <Button className="deep-btn" disabled={!!busy} onClick={() => void act("create-tenant", async () => {
            if (!form.name?.trim() || !form.code?.trim()) throw new Error("公司名称和租户代码必填。");
            if (!await confirmDialog(`创建租户「${form.name.trim()}」（${form.code.trim()}）吗？`)) return "已取消。";
            const created = await apiClient<AnyObj>("/api/platform/v1/tenants", {
              method: "POST",
              body: JSON.stringify({
                name: form.name.trim(), code: form.code.trim(),
                ...(form.planCode ? { planCode: form.planCode } : {}),
                ...(form.seatLimit ? { seatLimit: Number(form.seatLimit) } : {}),
                ...(form.reason ? { reason: form.reason } : {}),
              }),
            });
            // 创建后立刻把新租户并入列表（再由 act reload 对齐服务端），不靠手动刷新。
            const tenant = asObj(created.tenant);
            if (s(tenant.id)) {
              q.setData({ ...(q.data || {}), tenants: [tenant, ...tenants.filter((t) => s(t.id) !== s(tenant.id))] });
            }
            setForm({});
            return "租户已创建，再在下方给它初始化管理员。";
          })}>创建租户</Button>
        </RowActions>
      </div>
      </AccordionSection>
      <AccordionSection title="初始化租户管理员" summary="给租户创建第一个管理员">
      <div className="deep-item deep-grid">
        <div className="deep-cols">
          <Field label="租户">
            <Select value={adminForm.tenantId || ""} onChange={(e) => setAdminForm({ ...adminForm, tenantId: e.target.value })}>
              <option value="">请选择租户</option>
              {tenants.map((t) => <option key={s(t.id)} value={s(t.id)}>{s(t.name)}（{s(t.code)}）</option>)}
            </Select>
          </Field>
          <Field label="管理员姓名 *"><Input value={adminForm.name || ""} onChange={(e) => setAdminForm({ ...adminForm, name: e.target.value })} /></Field>
          <Field label="管理员邮箱 *"><Input value={adminForm.email || ""} onChange={(e) => setAdminForm({ ...adminForm, email: e.target.value })} /></Field>
          <Field label="初始密码 *（至少 12 位强密码，页面不保存）">
            <Input type="password" value={adminForm.password || ""} onChange={(e) => setAdminForm({ ...adminForm, password: e.target.value })} autoComplete="new-password" />
          </Field>
        </div>
        <RowActions>
          <Button variant="subtle" className="deep-btn" disabled={!!busy} onClick={() => void act("bootstrap", async () => {
            if (!adminForm.tenantId || !adminForm.name?.trim() || !adminForm.email?.trim() || !adminForm.password) {
              throw new Error("租户、姓名、邮箱、初始密码都要填。");
            }
            if (!await confirmDialog(`给租户初始化管理员 ${adminForm.email.trim()} 吗？初始密码请通过安全渠道告知本人并要求首登修改。`)) return "已取消。";
            await apiClient(`/api/platform/v1/tenants/${encodeURIComponent(adminForm.tenantId)}/bootstrap-admin`, {
              method: "POST",
              body: JSON.stringify({
                name: adminForm.name.trim(), email: adminForm.email.trim(), password: adminForm.password,
              }),
            });
            setAdminForm({});
            return "租户管理员已初始化。";
          })}>初始化管理员</Button>
        </RowActions>
      </div>
      </AccordionSection>
    </div>
  );
}

function OperatorsTab() {
  const q = usePlatform("/api/platform/v1/operators");
  const operators = asArr(q.data?.operators ?? q.data?.items);
  return (
    <div className="deep-grid">
      <Notice error={q.error} />
      {q.loading ? <Spinner /> : operators.length === 0 ? (
        <EmptyState title="暂无运营商记录" hint="平台运营人员由平台身份体系管理，这里只读展示。" />
      ) : operators.map((o, i) => (
        <div key={s(o.id) || i} className="deep-item deep-grid">
          <Kv rows={[
            ["运营商/人员", s(o.name) || s(o.displayName)],
            ["邮箱", s(o.email)],
            ["角色 / 状态", `${roleLabel(s(o.role) || s(o.roleCode), s(o.roleName))} · ${statusLabel(s(o.status))}`],
            ["最近活跃（上海）", fmtTime(o.lastActiveAt || o.updatedAt)],
          ]} />
        </div>
      ))}
      {q.data && <JsonView title="运营商返回（原文）" data={q.data} />}
    </div>
  );
}

const SUPPORT_PERMISSIONS: Array<[string, string]> = [
  ["customer.read", "读客户"], ["lead.read", "读线索"], ["deal.read", "读商机"], ["daily_report.read", "读日报"],
];

function SupportTab() {
  const tenantsQ = usePlatform("/api/platform/v1/tenants");
  const requestsQ = usePlatform("/api/platform/v1/support-requests");
  const tenants = asArr(tenantsQ.data?.tenants ?? tenantsQ.data?.items);
  const requests = asArr(requestsQ.data?.requests ?? requestsQ.data?.supportRequests ?? requestsQ.data?.items);
  const [form, setForm] = useState<Record<string, string>>({ requestedMinutes: "15" });
  const [perms, setPerms] = useState<Set<string>>(new Set(["customer.read"]));
  const [sessionId, setSessionId] = useState("");
  const [resource, setResource] = useState("customers");
  const [resourceData, setResourceData] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await requestsQ.reload(); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <Unavailable
        title="支持会话纪律"
        hint="读租户数据必须：提交申请（工单号+原因+最小权限+时长）→ 审批通过 → 开会话 → 按批准范围读 → 用完立即终止。全部动作进平台审计。"
      />
      <Notice text={notice} error={error || requestsQ.error} />
      <div className="deep-item deep-grid">
        <strong>新建支持访问申请</strong>
        <div className="deep-cols">
          <Field label="租户 *">
            <Select value={form.tenantId || ""} onChange={(e) => setForm({ ...form, tenantId: e.target.value })}>
              <option value="">请选择租户</option>
              {tenants.map((t) => <option key={s(t.id)} value={s(t.id)}>{s(t.name)}（{s(t.code)}）</option>)}
            </Select>
          </Field>
          <Field label="工单号 *"><Input value={form.ticketNo || ""} onChange={(e) => setForm({ ...form, ticketNo: e.target.value })} /></Field>
          <Field label="申请原因 *（至少 6 个字）"><Input value={form.reason || ""} onChange={(e) => setForm({ ...form, reason: e.target.value })} /></Field>
          <Field label="申请时长（分钟，1–60）">
            <Input type="number" value={form.requestedMinutes} onChange={(e) => setForm({ ...form, requestedMinutes: e.target.value })} />
          </Field>
        </div>
        <RowActions>
          {SUPPORT_PERMISSIONS.map(([v, label]) => (
            <label key={v} className="deep-check">
              <input
                type="checkbox" checked={perms.has(v)}
                onChange={(e) => {
                  const next = new Set(perms);
                  if (e.target.checked) next.add(v); else next.delete(v);
                  setPerms(next);
                }}
              />
              {label}
            </label>
          ))}
        </RowActions>
        <RowActions>
          <Button className="deep-btn" disabled={!!busy} onClick={() => void act("create-request", async () => {
            if (!form.tenantId || !form.ticketNo?.trim() || (form.reason?.trim().length || 0) < 6) {
              throw new Error("租户、工单号、申请原因（至少 6 字）都要填。");
            }
            if (!perms.size) throw new Error("至少勾选一项最小必要权限。");
            await apiClient("/api/platform/v1/support-requests", {
              method: "POST",
              body: JSON.stringify({
                tenantId: form.tenantId, ticketNo: form.ticketNo.trim(), reason: form.reason.trim(),
                permissionCodes: [...perms], requestedMinutes: Number(form.requestedMinutes || 15),
              }),
            });
            setForm({ requestedMinutes: "15" });
            return "支持访问申请已提交，等审批。";
          })}>提交申请</Button>
        </RowActions>
      </div>
      <strong>支持申请列表</strong>
      {requestsQ.loading ? <Spinner /> : requests.length === 0 ? <EmptyState title="暂无支持申请" /> : requests.map((r) => (
        <div key={s(r.id)} className="deep-item deep-grid">
          <Kv rows={[
            ["工单 / 租户", `${s(r.ticketNo)} · ${s(r.tenantName) || s(r.tenantId)}`],
            ["原因", s(r.reason)],
            ["权限 / 时长", `${Array.isArray(r.permissionCodes) ? r.permissionCodes.join(", ") : s(r.permissionCodes)} · ${s(r.requestedMinutes)} 分钟`],
            ["状态", <StatusBadge key="st" value={s(r.status)} />],
          ]} />
          <div className="deep-cols">
            <Field label="审批意见（批准/拒绝必填，至少 3 字）">
              <Input
                value={form[`review-${s(r.id)}`] || ""}
                onChange={(e) => setForm({ ...form, [`review-${s(r.id)}`]: e.target.value })}
              />
            </Field>
          </div>
          <RowActions>
            <SmallButton disabled={!!busy} onClick={() => void act(`approve-${s(r.id)}`, async () => {
              const reviewNote = form[`review-${s(r.id)}`]?.trim() || "";
              if (reviewNote.length < 3) throw new Error("审批意见至少 3 个字。");
              await apiClient(`/api/platform/v1/support-requests/${encodeURIComponent(s(r.id))}/approve`, {
                method: "POST", body: JSON.stringify({ reviewNote }),
              });
              return "申请已批准，可开支持会话。";
            })}>批准</SmallButton>
            <SmallButton danger disabled={!!busy} onClick={() => void act(`reject-${s(r.id)}`, async () => {
              const reviewNote = form[`review-${s(r.id)}`]?.trim() || "";
              if (reviewNote.length < 3) throw new Error("审批意见至少 3 个字。");
              await apiClient(`/api/platform/v1/support-requests/${encodeURIComponent(s(r.id))}/reject`, {
                method: "POST", body: JSON.stringify({ reviewNote }),
              });
              return "申请已拒绝。";
            })}>拒绝</SmallButton>
            <SmallButton disabled={!!busy} onClick={() => void act(`start-${s(r.id)}`, async () => {
              if (!await confirmDialog("开启支持会话吗？会话期间读取租户数据会全程留审计，用完立即终止。", { danger: true })) return "已取消。";
              const res = await apiClient<AnyObj>(`/api/platform/v1/support-requests/${encodeURIComponent(s(r.id))}/start-session`, {
                method: "POST", body: "{}",
              });
              const id = s(asObj(res.session).id) || s(res.sessionId) || s(res.id);
              const status = s(res.status) || s(asObj(res.session).status);
              if (status && status !== "active") throw new Error(`支持会话未开启：当前状态 ${status}（已终止/过期的会话不能复用，请重新申请批准）。`);
              if (id) setSessionId(id);
              return id ? `支持会话已开启（${id}），在下方按批准范围读取。` : "支持会话已开启，会话 ID 见申请列表刷新后状态。";
            })}>开支持会话</SmallButton>
          </RowActions>
        </div>
      ))}
      {requests.length === 0 && requestsQ.data && <JsonView title="支持申请返回（原文）" data={requestsQ.data} />}
      <div className="deep-item deep-grid">
        <strong>支持会话读取与终止</strong>
        <div className="deep-cols">
          <Field label="会话 ID"><Input value={sessionId} onChange={(e) => setSessionId(e.target.value)} /></Field>
          <Field label="读取资源（须在批准范围内）">
            <Select value={resource} onChange={(e) => setResource(e.target.value)}>
              <option value="customers">客户</option><option value="leads">线索</option>
              <option value="deals">商机</option><option value="daily-reports">日报</option>
            </Select>
          </Field>
        </div>
        <RowActions>
          <SmallButton disabled={!!busy} onClick={() => void act("read-resource", async () => {
            if (!sessionId.trim()) throw new Error("请填写会话 ID。");
            const r = await apiClient<AnyObj>(`/api/platform/v1/support-sessions/${encodeURIComponent(sessionId.trim())}/resources/${resource}`);
            setResourceData(r);
            return "已按批准范围读取（见下方原文），本次读取已留审计。";
          })}>读取资源</SmallButton>
          <SmallButton danger disabled={!!busy} onClick={() => void act("terminate", async () => {
            if (!sessionId.trim()) throw new Error("请填写会话 ID。");
            if (!await confirmDialog("终止支持会话吗？终止后不能再读租户数据。", { danger: true })) return "已取消。";
            await apiClient(`/api/platform/v1/support-sessions/${encodeURIComponent(sessionId.trim())}/terminate`, {
              method: "POST", body: JSON.stringify({ reason: "支持结束，主动终止" }),
            });
            setResourceData(null);
            return "支持会话已终止。";
          })}>终止会话</SmallButton>
        </RowActions>
        {resourceData && <JsonView title="支持会话读取结果（原文）" data={resourceData} />}
      </div>
    </div>
  );
}

const AUDIT_ACTION_LABEL: Record<string, string> = {
  "platform.tenant.create": "创建租户",
  "platform.tenant.suspend": "暂停租户",
  "platform.tenant.restore": "恢复租户",
  "platform.tenant.bootstrap_admin": "初始化租户管理员",
  "platform.support.request.create": "提交支持申请",
  "platform.support.request.approve": "批准支持申请",
  "platform.support.request.reject": "拒绝支持申请",
  "platform.support.session.start": "开启支持会话",
  "platform.support.session.terminate": "终止支持会话",
};

function AuditTab() {
  const overviewQ = useLoader(() => apiClient<AnyObj>("/api/platform/v1/overview"), [], false);
  const healthQ = useLoader(() => apiClient<AnyObj>("/api/platform/v1/health"), [], false);
  const auditQ = useLoader(() => apiClient<AnyObj>("/api/platform/v1/audit?limit=100"), [], false);
  const metrics = asObj(overviewQ.data?.metrics);
  const services = asArr(healthQ.data?.services);
  const events = asArr(auditQ.data?.events);
  return (
    <div className="deep-grid">
      <RowActions>
        <SmallButton onClick={() => void overviewQ.reload()}>加载平台概览</SmallButton>
        <SmallButton onClick={() => void healthQ.reload()}>加载平台健康</SmallButton>
        <SmallButton onClick={() => void auditQ.reload()}>加载平台审计（100 条）</SmallButton>
      </RowActions>
      {overviewQ.loading && <Spinner />}
      {overviewQ.error && <Notice error={`概览加载失败：${overviewQ.error}（可点上方按钮重试）`} />}
      {overviewQ.data && (
        <div className="deep-item deep-grid">
          <strong>平台概览</strong>
          <Kv rows={[
            ["租户总数", s(metrics.tenantCount) || "0"],
            ["正常使用中（含试用）", s(metrics.activeTenantCount) || "0"],
            ["已暂停", s(metrics.suspendedTenantCount) || "0"],
            ["活跃成员", s(metrics.activeMemberCount) || "0"],
            ["待审批支持申请", s(metrics.pendingSupportCount) || "0"],
            ["已批准支持申请", s(metrics.activeSupportCount) || "0"],
            ["今日审计事件", s(metrics.todayAuditCount) || "0"],
            ["统计时间（上海）", fmtTime(overviewQ.data.generatedAt)],
          ]} />
        </div>
      )}
      {healthQ.loading && <Spinner />}
      {healthQ.error && <Notice error={`健康检查失败：${healthQ.error}（可点上方按钮重试）`} />}
      {healthQ.data && (
        <div className="deep-item deep-grid">
          <strong>服务健康</strong>
          {services.length === 0 ? <EmptyState title="暂无服务状态" /> : services.map((svc, i) => (
            <Kv key={s(svc.code) || i} rows={[
              ["服务", s(svc.name) || s(svc.code)],
              ["状态", s(svc.status) === "healthy" ? "正常" : statusLabel(s(svc.status), "未知")],
              ["响应耗时", `${s(svc.latencyMs) || "0"} 毫秒`],
            ]} />
          ))}
          <p className="deep-notice">检查时间（上海）：{fmtTime(healthQ.data.generatedAt)}</p>
        </div>
      )}
      {auditQ.loading && <Spinner />}
      {auditQ.error && <Notice error={`审计加载失败：${auditQ.error}（可点上方按钮重试）`} />}
      {auditQ.data && (
        <div className="deep-item deep-grid">
          <strong>平台审计（最近 {events.length} 条，上海时间）</strong>
          {events.length === 0 ? <EmptyState title="暂无审计事件" hint="平台动作（建租户、暂停/恢复、支持会话）会自动记录。" /> : events.map((ev, i) => (
            <Kv key={s(ev.id) || i} rows={[
              ["时间（上海）", fmtTime(ev.createdAt)],
              ["操作人", s(ev.actorName) || "—"],
              ["动作", AUDIT_ACTION_LABEL[s(ev.actionCode)] || (s(ev.actionCode).startsWith("platform.support.read.") ? "支持会话读取数据" : s(ev.actionCode) || "—")],
              ["结果", s(ev.resultStatus) === "success" ? "成功" : s(ev.resultStatus) || "—"],
              ["原因", s(ev.reason) || "—"],
            ]} />
          ))}
        </div>
      )}
    </div>
  );
}
