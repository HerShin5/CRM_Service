/**
 * 竞争公司：竞品档案列表 + 新建 + 威胁等级调整。
 * 后端：GET/POST /api/competitors，PATCH /api/competitors/:id/threat
 * （backend/src/routes/workspace.ts）。后端没有竞品全量编辑/删除接口，
 * 档案详情只能新建时填全，威胁等级可随时调整。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useAuth, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { PageRelationNotice } from "../components/StatusNotice";
import { confirmDialog } from "../components/Confirm";
import { safeUrl } from "../../utils/safe-url";
import { AccordionSection } from "../components/Accordion";

interface Competitor {
  id: string;
  company: string;
  country: string;
  segment: string;
  threatLevel: "high" | "medium" | "low";
  website: string;
  strengths: string;
  weaknesses: string;
  competingProducts: string;
  ourStrategy: string;
  updatedAt: string;
}

const THREAT_LABEL: Record<string, string> = { high: "高", medium: "中", low: "低" };

function threatBadge(level: string) {
  if (level === "high") return <Badge tone="rose" dot>高威胁</Badge>;
  if (level === "low") return <Badge tone="green" dot>低威胁</Badge>;
  return <Badge tone="amber" dot>中威胁</Badge>;
}

const emptyForm = { company: "", country: "", segment: "", threatLevel: "medium", website: "", strengths: "", weaknesses: "", competingProducts: "", ourStrategy: "" };

export function Competitors() {
  const { user } = useAuth();
  const canWrite = user?.role === "super_admin";
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Competitor | null>(null);
  const [form, setForm] = useState(emptyForm);
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [saving, setSaving] = useState(false);
  // Agent-Reach 社交平台搜索（2026-12-07）：在 Twitter / Reddit / YouTube /
  // B站 / 小红书 / GitHub 上搜竞品动态，不用 API 费。
  const [arPlatform, setArPlatform] = useState("youtube");
  const [arQuery, setArQuery] = useState("");
  const [arChannels, setArChannels] = useState<{ id: string; label: string; note: string; available: boolean }[]>([]);
  const [arBusy, setArBusy] = useState(false);
  const [arError, setArError] = useState("");
  const [arResult, setArResult] = useState<import("../api").AgentReachResult | null>(null);
  const q = useQuery("competitors", () => apiClient<{ competitors: Competitor[] }>("/api/competitors"));
  const rows = useMemo(() => {
    const list = q.data?.competitors ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((c) => [c.company, c.country, c.segment, c.competingProducts].some((v) => (v || "").toLowerCase().includes(kw)));
  }, [q.data, keyword]);

  async function refresh() {
    invalidateQueries("competitors");
    await q.refetch();
  }

  async function loadChannels() {
    try {
      const res = await apiClient<{ channels: { id: string; label: string; note: string; available: boolean }[] }>("/api/agent-reach/channels");
      setArChannels(res.channels);
    } catch (err) {
      setArError(err instanceof Error ? err.message : "渠道列表加载失败");
    }
  }

  async function searchSocial() {
    if (!arQuery.trim()) {
      setArError("请先填搜索关键词（竞品公司名、产品名等）");
      return;
    }
    setArBusy(true);
    setArError("");
    try {
      const res = await apiClient<{ result: import("../api").AgentReachResult }>("/api/agent-reach/search", {
        method: "POST",
        body: JSON.stringify({ platform: arPlatform, query: arQuery.trim(), limit: 10 }),
      });
      setArResult(res.result);
    } catch (err) {
      setArError(err instanceof Error ? err.message : "搜索失败");
    } finally {
      setArBusy(false);
    }
  }

  function closeModal() {
    setShowCreate(false);
    setEditing(null);
    setFormError("");
  }

  function openCreate() {
    setForm(emptyForm);
    setFormError("");
    setShowCreate(true);
  }

  function openEdit(c: Competitor) {
    setEditing(c);
    setForm({ company: c.company, country: c.country || "", segment: c.segment || "", threatLevel: c.threatLevel, website: c.website || "", strengths: c.strengths || "", weaknesses: c.weaknesses || "", competingProducts: c.competingProducts || "", ourStrategy: c.ourStrategy || "" });
    setFormError("");
    setShowCreate(true);
  }

  async function removeCompetitor(c: Competitor) {
    if (!await confirmDialog(`确定删除竞争公司「${c.company}」吗？删除后无法恢复。`, { danger: true })) return;
    setBusyId(c.id);
    try {
      await apiClient(`/api/competitors/${encodeURIComponent(c.id)}`, { method: "DELETE" });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally { setBusyId(""); }
  }

  async function create() {
    if (!form.company.trim()) {
      setFormError("请填写公司名称");
      return;
    }
    setFormError("");
    setSaving(true);
    try {
      if (editing) {
        await apiClient(`/api/competitors/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify({ ...form, company: form.company.trim() }),
        });
      } else {
        await apiClient("/api/competitors", {
          method: "POST",
          body: JSON.stringify({ ...form, company: form.company.trim() }),
        });
      }
      setForm(emptyForm);
      closeModal();
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function setThreat(id: string, threatLevel: string) {
    setBusyId(id);
    try {
      await apiClient(`/api/competitors/${encodeURIComponent(id)}/threat`, {
        method: "PATCH",
        body: JSON.stringify({ threatLevel }),
      });
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "调整威胁等级失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>竞争公司</h1>
          <p>{q.data ? `${rows.length} 家竞争公司` : "加载中"} · 只记录有依据的竞品信息</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>刷新</Button>
          {canWrite && <Button magnetic onClick={openCreate}>新建竞争公司</Button>}
        </div>
      </div>

      <PageRelationNotice links={[{ label: "同行管理", path: "/peers" }]}>
        本页记「抢单的竞争对手」档案和威胁等级；友商/渠道商这类同行去「同行管理」（仅超级管理员）。
        侧边栏只留本页入口，同行管理从这里进。
      </PageRelationNotice>
      <div className="toolbar">
        <Input placeholder="搜索公司、国家、细分市场…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      {canWrite && (
      <AccordionSection title="社交平台搜索（Agent-Reach）" summary="社交平台搜索工具" hideCardHead><Card title="社交平台搜索（Agent-Reach）">
        <div style={{ display: "grid", gap: 12 }}>
          <p style={{ margin: 0, color: "var(--muted)", fontSize: 13 }}>
            在 Twitter / Reddit / YouTube / B站 / 小红书 / GitHub 上搜竞品公司与产品的最新动态，不用 API 费。
            {arChannels.length === 0 ? (
              <Button variant="subtle" onClick={loadChannels}>查看可用渠道</Button>
            ) : (
              <span>{arChannels.map((c) => `${c.label}${c.available ? "" : "（未开通）"}`).join(" · ")}</span>
            )}
          </p>
          <div style={{ display: "flex", gap: 12, flexWrap: "wrap", alignItems: "flex-end" }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              平台
              <Select value={arPlatform} onChange={(e) => setArPlatform(e.target.value)} style={{ width: 160 }}>
                <option value="twitter">Twitter / X</option>
                <option value="reddit">Reddit</option>
                <option value="youtube">YouTube</option>
                <option value="bilibili">哔哩哔哩</option>
                <option value="xiaohongshu">小红书</option>
                <option value="github">GitHub</option>
              </Select>
            </label>
            <label style={{ flex: 1, minWidth: 200, display: "grid", gap: 4, fontSize: 13 }}>
              关键词
              <Input
                placeholder="例如：竞品公司名、产品名…"
                value={arQuery}
                onChange={(e) => setArQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") searchSocial(); }}
              />
            </label>
            <Button magnetic onClick={searchSocial} disabled={arBusy}>{arBusy ? "搜索中…" : "搜索"}</Button>
          </div>
          {arError && <ErrorState error={new Error(arError)} />}
          {arResult && (
            <div style={{ display: "grid", gap: 8, fontSize: 13 }}>
              <p style={{ margin: 0, color: "var(--muted)" }}>
                {arResult.platform} · “{arResult.query}” · {arResult.items.length} 条 · 用时 {(arResult.durationMs / 1000).toFixed(1)} 秒
              </p>
              {arResult.items.length === 0 ? (
                <EmptyState title="没有搜到结果" hint="换个关键词或平台再试一次。" />
              ) : (
                <ul style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 8 }}>
                  {arResult.items.map((item, i) => (
                    <li key={i}>
                      {safeUrl(item.url, "") ? (
                        <a href={safeUrl(item.url)} target="_blank" rel="noreferrer">{item.title}</a>
                      ) : (
                        <strong>{item.title}</strong>
                      )}
                      {item.snippet ? <div style={{ color: "var(--muted)" }}>{item.snippet}</div> : null}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
      </Card></AccordionSection>
      )}

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有竞争公司" hint="点右上角“新建竞争公司”，记录第一家竞品。" />
        ) : (
          <Table<Competitor>
            columns={[
              { key: "company", label: "公司", render: (c) => <span className="cell-primary">{c.company}</span> },
              { key: "country", label: "国家", render: (c) => c.country || "—" },
              { key: "segment", label: "细分市场", render: (c) => c.segment || "—" },
              { key: "threatLevel", label: "威胁等级", render: (c) => threatBadge(c.threatLevel) },
              { key: "competingProducts", label: "竞争产品", render: (c) => c.competingProducts || "—" },
              { key: "ourStrategy", label: "我方策略", render: (c) => (c.ourStrategy || "").slice(0, 40) || "—" },
              {
                key: "action",
                label: "操作",
                render: (c) => (
                  <span style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
                  <Select
                    value={c.threatLevel}
                    disabled={!canWrite || busyId === c.id}
                    onChange={(e) => setThreat(c.id, e.target.value)}
                    style={{ width: 100 }}
                    aria-label={`调整 ${c.company} 威胁等级`}
                  >
                    {(["high", "medium", "low"] as const).map((v) => (
                      <option key={v} value={v}>{THREAT_LABEL[v]}</option>
                    ))}
                  </Select>
                  {canWrite && <button className="btn btn-ghost" onClick={() => openEdit(c)}>编辑</button>}
                  {canWrite && <button className="btn btn-ghost" disabled={busyId === c.id} onClick={() => removeCompetitor(c)}>删除</button>}
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>
      {formError && <ErrorState error={new Error(formError)} />}
      <p style={{ color: "var(--muted)", fontSize: 12 }}>
        档案可编辑、删除（仅超级管理员），威胁等级可随时调整。
      </p>

      {showCreate && (
        <Modal title={editing ? `编辑竞争公司：${editing.company}` : "新建竞争公司"} onClose={closeModal}>
          <div style={{ display: "grid", gap: 12 }}>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                公司名称 *
                <Input placeholder="公司名…" value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} style={{ width: 240 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                国家
                <Input placeholder="国家…" value={form.country} onChange={(e) => setForm({ ...form, country: e.target.value })} style={{ width: 140 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                细分市场
                <Input placeholder="如：越野改装件" value={form.segment} onChange={(e) => setForm({ ...form, segment: e.target.value })} style={{ width: 180 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                威胁等级
                <Select value={form.threatLevel} onChange={(e) => setForm({ ...form, threatLevel: e.target.value })} style={{ width: 120 }}>
                  <option value="high">高</option>
                  <option value="medium">中</option>
                  <option value="low">低</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              官网
              <Input placeholder="https://…" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              竞争产品
              <Input placeholder="对方主推产品…" value={form.competingProducts} onChange={(e) => setForm({ ...form, competingProducts: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              优势
              <textarea className="input" rows={2} value={form.strengths} onChange={(e) => setForm({ ...form, strengths: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              弱点
              <textarea className="input" rows={2} value={form.weaknesses} onChange={(e) => setForm({ ...form, weaknesses: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              我方策略
              <textarea className="input" rows={2} value={form.ourStrategy} onChange={(e) => setForm({ ...form, ourStrategy: e.target.value })} />
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button variant="subtle" onClick={closeModal}>取消</Button>
              <Button onClick={create} disabled={saving || !form.company.trim()}>{saving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
