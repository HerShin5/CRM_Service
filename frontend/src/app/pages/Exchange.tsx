/**
 * 对接中心：与其他系统做消息交换的对接方 + 报文台账。
 * 原实现参考：frontend/src/modules/exchange.ts
 * 后端：GET/POST /api/exchange/endpoints、PATCH/DELETE /api/exchange/endpoints/:id、
 *       POST /api/exchange/endpoints/:id/send（推送一条测试报文）、
 *       GET /api/exchange/messages（报文台账）。
 * 安全：创建 / 更新时后端校验 URL，拦截内网地址与云元数据（P0-3 修复）。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { PageRelationNotice } from "../components/StatusNotice";

interface Endpoint {
  id: string;
  name: string;
  direction: "outbound" | "inbound" | "both";
  baseUrl: string;
  authType: "none" | "bearer" | "header";
  authName?: string;
  description?: string;
  onReceive: "log" | "create_lead";
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

interface ExchangeMessage {
  id: string;
  endpointId: string;
  endpointName: string;
  direction: "outbound" | "inbound";
  topic: string;
  method: string;
  url: string;
  status: "ok" | "failed" | "received";
  httpStatus: number | null;
  durationMs: number | null;
  errorMessage: string;
  leadId?: string;
  createdAt: string;
}

const DIRECTION_LABEL: Record<string, string> = {
  outbound: "出站",
  inbound: "入站",
  both: "双向",
};

const STATUS_TONE: Record<string, "muted" | "green" | "rose"> = {
  ok: "green",
  received: "green",
  failed: "rose",
};

const STATUS_LABEL: Record<string, string> = {
  ok: "成功",
  received: "已收到",
  failed: "失败",
};

function fmt(iso: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function Exchange() {
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Endpoint | null>(null);
  const [form, setForm] = useState({
    name: "",
    direction: "outbound",
    baseUrl: "",
    authType: "none",
    authName: "",
    authSecret: "",
    onReceive: "log",
    description: "",
  });
  const [msgDirection, setMsgDirection] = useState("all");
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [fieldError, setFieldError] = useState<{ field: string; message: string } | null>(null);
  const [notice, setNotice] = useState("");

  const endpointsQ = useQuery("exchange-endpoints", () =>
    apiClient<{ endpoints: Endpoint[] }>("/api/exchange/endpoints"),
  );
  const messagesQ = useQuery("exchange-messages", () =>
    apiClient<{ messages: ExchangeMessage[] }>("/api/exchange/messages?limit=100"),
  );
  const endpoints = endpointsQ.data?.endpoints ?? [];
  const messages = useMemo(() => {
    const list = messagesQ.data?.messages ?? [];
    return list.filter((m) => {
      if (msgDirection !== "all" && m.direction !== msgDirection) return false;
      if (onlyFailed && m.status !== "failed") return false;
      return true;
    });
  }, [messagesQ.data, msgDirection, onlyFailed]);

  async function refresh() {
    invalidateQueries("exchange-endpoints");
    invalidateQueries("exchange-messages");
    await Promise.all([endpointsQ.refetch(), messagesQ.refetch()]);
  }

  const EMPTY_FORM = {
    name: "",
    direction: "outbound",
    baseUrl: "",
    authType: "none",
    authName: "",
    authSecret: "",
    onReceive: "log",
    description: "",
  };

  function openCreate() {
    setForm(EMPTY_FORM);
    setFormError("");
    setNotice("");
    setShowCreate(true);
  }

  function openEdit(ep: Endpoint) {
    setForm({
      name: ep.name,
      direction: ep.direction,
      baseUrl: ep.baseUrl || "",
      authType: ep.authType,
      authName: ep.authName || "",
      // 密钥本页不回显、不预填：PATCH 经过 exchangeEndpointPayload 时缺失字段会被默认成空串，
      // 留空提交会把原密钥清空，需要保留鉴权请重新输入密钥。
      authSecret: "",
      onReceive: ep.onReceive,
      description: ep.description || "",
    });
    setFormError("");
    setNotice("");
    setEditing(ep);
  }

  function closeForm() {
    setShowCreate(false);
    setEditing(null);
    setForm(EMPTY_FORM);
  }

  async function save() {
    if (!form.name.trim()) {
      setFieldError({ field: "name", message: "请填写「名称」。" });
      setFormError("请填写「名称」。");
      return;
    }
    if (form.direction !== "inbound" && !form.baseUrl.trim()) {
      const msg = "请填写「基础 URL（回调地址）」：出站/双向必填；纯入站可不填，请把方向改成入站。";
      setFieldError({ field: "baseUrl", message: msg });
      setFormError(msg);
      return;
    }
    setFieldError(null);
    setFormError("");
    try {
      const body = {
        name: form.name.trim(),
        direction: form.direction,
        baseUrl: form.baseUrl.trim(),
        authType: form.authType,
        authName: form.authName.trim(),
        authSecret: form.authSecret.trim(),
        description: form.description.trim(),
        onReceive: form.onReceive,
        enabled: editing ? editing.enabled : true,
      };
      if (showCreate) {
        await apiClient("/api/exchange/endpoints", {
          method: "POST",
          body: JSON.stringify(body),
        });
        setNotice("对接方已创建。");
      } else if (editing) {
        await apiClient(`/api/exchange/endpoints/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        setNotice("对接方已更新。");
      }
      closeForm();
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    }
  }

  async function toggleEnabled(ep: Endpoint) {
    setBusyId(ep.id);
    setFormError("");
    try {
      await apiClient(`/api/exchange/endpoints/${encodeURIComponent(ep.id)}`, {
        method: "PATCH",
        body: JSON.stringify({ enabled: !ep.enabled }),
      });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  async function remove(id: string) {
    if (!await confirmDialog("删除这个对接方？报文台账不受影响。", { danger: true })) return;
    setBusyId(id);
    setFormError("");
    try {
      await apiClient(`/api/exchange/endpoints/${encodeURIComponent(id)}`, { method: "DELETE" });
      setNotice("对接方已删除。");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  async function sendTest(ep: Endpoint) {
    setBusyId(ep.id);
    setFormError("");
    setNotice("");
    try {
      const res = await apiClient<{ message: ExchangeMessage }>(
        `/api/exchange/endpoints/${encodeURIComponent(ep.id)}/send`,
        {
          method: "POST",
          body: JSON.stringify({ topic: "ping", method: "POST", payload: { ping: true, from: "service-crm" } }),
        },
      );
      setNotice(
        res.message.status === "ok"
          ? `测试报文已发出，HTTP ${res.message.httpStatus ?? "—"}，耗时 ${res.message.durationMs ?? "—"} ms。`
          : `测试报文发送失败：${res.message.errorMessage || `HTTP ${res.message.httpStatus ?? "—"}`}。`,
      );
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "发送失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>对接中心</h1>
          <p>
            {endpointsQ.data ? `${endpoints.length} 个对接方` : "加载中"} · 与其他系统交换消息，入站可自动建线索
          </p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => void refresh()}>
            刷新
          </Button>
          <Button magnetic onClick={openCreate}>新建对接方</Button>
        </div>
      </div>

      {notice && <p style={{ margin: 0 }}>{notice}</p>}
      {formError && <ErrorState error={new Error(formError)} />}

      <PageRelationNotice links={[{ label: "集成中心", path: "/integration-center" }]}>
        本页管和外部系统互发消息的对接方与报文台账；看集成连接状态、管接口密钥去「集成中心」。
      </PageRelationNotice>
      <Card title="对接方">
        {endpointsQ.loading ? (
          <Spinner />
        ) : endpointsQ.error ? (
          <ErrorState error={endpointsQ.error} onRetry={() => endpointsQ.refetch()} />
        ) : endpoints.length === 0 ? (
          <EmptyState title="没有对接方" hint="点右上角“新建对接方”，把 CRM 和其他系统连起来。" />
        ) : (
          <Table<Endpoint>
            columns={[
              { key: "name", label: "名称", render: (e) => <span className="cell-primary">{e.name}</span> },
              { key: "direction", label: "方向", render: (e) => DIRECTION_LABEL[e.direction] || e.direction },
              { key: "baseUrl", label: "基础 URL", render: (e) => e.baseUrl || "—（仅入站）" },
              {
                key: "authType",
                label: "鉴权",
                render: (e) => (e.authType === "bearer" ? "Bearer" : e.authType === "header" ? `请求头${e.authName ? `（${e.authName}）` : ""}` : "无"),
              },
              {
                key: "onReceive",
                label: "收到后处理",
                render: (e) => (e.onReceive === "create_lead" ? "自动建线索" : "仅记录"),
              },
              {
                key: "enabled",
                label: "状态",
                render: (e) => <Badge tone={e.enabled ? "green" : "muted"} dot>{e.enabled ? "启用" : "停用"}</Badge>,
              },
              {
                key: "action",
                label: "操作",
                render: (e) => (
                  <span style={{ display: "flex", gap: 6 }}>
                    <Button variant="subtle" disabled={busyId === e.id || !e.enabled} onClick={() => void sendTest(e)}>
                      发测试报文
                    </Button>
                    <Button variant="subtle" disabled={busyId === e.id} onClick={() => openEdit(e)}>
                      编辑
                    </Button>
                    <Button variant="subtle" disabled={busyId === e.id} onClick={() => void toggleEnabled(e)}>
                      {e.enabled ? "停用" : "启用"}
                    </Button>
                    <Button variant="danger" disabled={busyId === e.id} onClick={() => void remove(e.id)}>
                      删除
                    </Button>
                  </span>
                ),
              },
            ]}
            rows={endpoints}
          />
        )}
      </Card>

      <Card title={`报文台账（最近 ${messages.length} 条）`}>
        <div className="toolbar" style={{ display: "flex", gap: 8, marginBottom: 12 }}>
          <Select value={msgDirection} onChange={(e) => setMsgDirection(e.target.value)} style={{ width: 140 }}>
            <option value="all">全部方向</option>
            <option value="outbound">出站</option>
            <option value="inbound">入站</option>
          </Select>
          <label style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={onlyFailed} onChange={(e) => setOnlyFailed(e.target.checked)} />
            只看失败
          </label>
        </div>
        {messagesQ.loading ? (
          <Spinner />
        ) : messagesQ.error ? (
          <ErrorState error={messagesQ.error} onRetry={() => messagesQ.refetch()} />
        ) : messages.length === 0 ? (
          <EmptyState title="没有报文记录" hint="对接方收发报文后会在这里留痕。" />
        ) : (
          <Table<ExchangeMessage>
            columns={[
              { key: "endpointName", label: "对接方", render: (m) => <span className="cell-primary">{m.endpointName}</span> },
              { key: "direction", label: "方向", render: (m) => DIRECTION_LABEL[m.direction] || m.direction },
              { key: "topic", label: "主题", render: (m) => `${m.method} · ${m.topic}` },
              {
                key: "status",
                label: "结果",
                render: (m) => (
                  <Badge tone={STATUS_TONE[m.status] || "muted"} dot>
                    {STATUS_LABEL[m.status] || m.status}
                    {m.httpStatus ? `（${m.httpStatus}）` : ""}
                  </Badge>
                ),
              },
              { key: "durationMs", label: "耗时", render: (m) => (m.durationMs == null ? "—" : `${m.durationMs} ms`) },
              {
                key: "errorMessage",
                label: "错误 / 线索",
                render: (m) => m.errorMessage || (m.leadId ? `已建线索 ${m.leadId}` : "—"),
              },
              { key: "createdAt", label: "时间", render: (m) => fmt(m.createdAt) },
            ]}
            rows={messages}
          />
        )}
      </Card>

      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建对接方" : `编辑对接方：${editing?.name}`} onClose={closeForm}>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ flex: 1, minWidth: 180, display: "grid", gap: 4, fontSize: 13 }}>
                名称 *
                <Input
                  placeholder="例如：ERP 订单同步"
                  value={form.name}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  style={{ width: "100%" }}
                />
              </label>
              <label style={{ width: 160, display: "grid", gap: 4, fontSize: 13 }}>
                方向
                <Select value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })} style={{ width: "100%" }}>
                  <option value="outbound">出站（我方推送）</option>
                  <option value="inbound">入站（对方推送）</option>
                  <option value="both">双向</option>
                </Select>
              </label>
              <label style={{ width: 200, display: "grid", gap: 4, fontSize: 13 }}>
                收到报文后
                <Select value={form.onReceive} onChange={(e) => setForm({ ...form, onReceive: e.target.value })} style={{ width: "100%" }}>
                  <option value="log">仅记录</option>
                  <option value="create_lead">解析公司名自动建线索</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              基础 URL（回调地址）{form.direction === "inbound" ? "（入站可不填，对方推到本站接收地址）" : " *"}
              <Input
                placeholder="https://对方系统地址/回调路径"
                value={form.baseUrl}
                onChange={(e) => { setForm({ ...form, baseUrl: e.target.value }); if (fieldError?.field === "baseUrl") setFieldError(null); }}
                style={{ width: "100%", ...(fieldError?.field === "baseUrl" ? { borderColor: "var(--rose)", outline: "1px solid var(--rose)" } : {}) }}
                aria-invalid={fieldError?.field === "baseUrl"}
              />
              {fieldError?.field === "baseUrl" && <span style={{ color: "var(--rose)", fontSize: 12 }}>{fieldError.message}</span>}
              {form.direction === "inbound" && <span style={{ color: "var(--muted)", fontSize: 12 }}>入站不用填回调 URL：保存后用列表里的接收地址让对方推送即可。</span>}
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ width: 180, display: "grid", gap: 4, fontSize: 13 }}>
                鉴权方式
                <Select value={form.authType} onChange={(e) => setForm({ ...form, authType: e.target.value })} style={{ width: "100%" }}>
                  <option value="none">无鉴权</option>
                  <option value="bearer">Bearer Token</option>
                  <option value="header">自定义请求头</option>
                </Select>
              </label>
              {form.authType === "header" && (
                <label style={{ flex: 1, minWidth: 160, display: "grid", gap: 4, fontSize: 13 }}>
                  请求头名
                  <Input
                    placeholder="例如：X-Api-Key"
                    value={form.authName}
                    onChange={(e) => setForm({ ...form, authName: e.target.value })}
                    style={{ width: "100%" }}
                  />
                </label>
              )}
              {form.authType !== "none" && (
                <label style={{ flex: 1, minWidth: 200, display: "grid", gap: 4, fontSize: 13 }}>
                  密钥 {editing ? "（留空保留原密钥）" : "（只保存在服务端，不回显）"}
                  <Input
                    type="password"
                    autoComplete="new-password"
                    placeholder={editing ? "留空保留原密钥，输入则更换" : "输入密钥"}
                    value={form.authSecret}
                    onChange={(e) => setForm({ ...form, authSecret: e.target.value })}
                    style={{ width: "100%" }}
                  />
                </label>
              )}
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              说明
              <Input
                placeholder="这个对接方是干什么的…"
                value={form.description}
                onChange={(e) => setForm({ ...form, description: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <p style={{ margin: 0, color: "var(--muted)", fontSize: 12 }}>
              出于安全考虑，URL 只允许公网地址，内网地址与云元数据地址会被拒绝。
            </p>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={closeForm}>取消</Button>
              <Button onClick={() => void save()} disabled={!form.name.trim()}>保存</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
