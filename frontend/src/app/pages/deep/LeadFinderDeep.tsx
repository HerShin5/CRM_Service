/**
 * 搜客任务深水（大修第2件 A批）：挂在原「搜客」页内。
 * AI 解析目标、免费数据源搜索、正式搜客任务启动（标准/超级）、超级搜索预览与任务管理、
 * 搜客运行管理、待清洗候选导入、Agent 任务、数据源目录与请求日志、Lfind 深入查询。
 * 数据源未配置/Runner 未配置时后端明确报错，界面原样显示。
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "../../api";
import { safeRandomUUID } from "../../store";
import { Badge, Button, Card, EmptyState, Input, Select, Spinner } from "../../components/ui";
import { AccordionGroup, AccordionSection } from "../../components/Accordion";
import { confirmDialog } from "../../components/Confirm";
import {
  DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge,
  Unavailable, asArr, asObj, errMsg, fmtTime, s, splitList, type AnyObj,
} from "./DeepShared";

export interface FinderProvider { id: string; name: string; ready?: boolean; enabled?: boolean; requiresKey?: boolean }

function useLoader<T>(fn: () => Promise<T>, deps: unknown[], auto = true) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const fnRef = useRef(fn); fnRef.current = fn;
  const reload = useCallback(async () => {
    setLoading(true);
    try { setData(await fnRef.current()); setError(""); }
    catch (e) { setError(errMsg(e, "加载失败")); }
    finally { setLoading(false); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
  useEffect(() => { if (auto) void reload(); }, [reload, auto]);
  return { data, error, loading, reload };
}

type TabKey = "launch" | "super" | "runs" | "sources" | "lfind";

export function LeadFinderDeep({ providers, goal, onParsed }: {
  providers: FinderProvider[];
  goal: string;
  onParsed: (v: { productKeywords: string; countries: string; industry: string; customerType: string; excludeKeywords: string }) => void;
}) {
  const [tab, setTab] = useState<TabKey>("launch");
  return (
    <div className="deep-grid">
        <DeepTabs value={tab} onChange={setTab} tabs={[
          { key: "launch", label: "启动任务" },
          { key: "super", label: "超级搜索" },
          { key: "runs", label: "运行与 Agent 任务" },
          { key: "sources", label: "数据源目录/日志" },
          { key: "lfind", label: "Lfind 深入查询" },
        ]} />
        {tab === "launch" && <LaunchTab providers={providers} goal={goal} onParsed={onParsed} />}
        {tab === "super" && <SuperTab />}
        {tab === "runs" && <RunsTab />}
        {tab === "sources" && <SourcesTab />}
        {tab === "lfind" && <LfindTab goal={goal} />}
    </div>
  );
}

function LaunchTab({ providers, goal, onParsed }: {
  providers: FinderProvider[]; goal: string;
  onParsed: (v: { productKeywords: string; countries: string; industry: string; customerType: string; excludeKeywords: string }) => void;
}) {
  const [form, setForm] = useState({
    name: "", products: "", markets: "", customerTypes: "", industries: "", exclusions: "",
    mode: "standard", depth: "deep", target: "300", duration: "480",
  });
  const [providerIds, setProviderIds] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [preview, setPreview] = useState<AnyObj | null>(null);
  const [freeResult, setFreeResult] = useState<AnyObj | null>(null);
  const [launchResult, setLaunchResult] = useState<AnyObj | null>(null);

  async function parseGoal() {
    if (!goal.trim()) { setError("先在上方「目标描述」里写一句话目标，再点 AI 解析。"); return; }
    setBusy("parse"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/lead-finder/parse-goal", { method: "POST", body: JSON.stringify({ goal: goal.trim() }) });
      const join = (v: unknown) => Array.isArray(v) ? v.map(s).filter(Boolean).join(", ") : s(v);
      onParsed({
        productKeywords: join(r.products), countries: join(r.markets), industry: join(r.industries),
        customerType: s(r.customerType), excludeKeywords: join(r.exclusions),
      });
      setForm((f) => ({
        ...f, name: s(r.name) || f.name, products: join(r.products) || f.products,
        markets: join(r.markets) || f.markets, customerTypes: s(r.customerType) || f.customerTypes,
        industries: join(r.industries) || f.industries, exclusions: join(r.exclusions) || f.exclusions,
      }));
      setNotice("AI 已解析目标并填入上方搜索条件与下方任务表单，检查后启动。");
    } catch (e) {
      setError(`${errMsg(e, "AI 解析失败")}（未配置搜客 AI 模型时请先到「AI 配置」启用「搜客」用途）`);
    } finally { setBusy(""); }
  }

  async function freeSearch() {
    setBusy("free"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/lead-finder/free-search", {
        method: "POST",
        body: JSON.stringify({
          goal: goal.trim(), productKeywords: splitList(form.products)[0] || form.products,
          countries: form.markets, industry: splitList(form.industries)[0] || form.industries,
          customerType: splitList(form.customerTypes)[0] || form.customerTypes, limit: 12,
        }),
      });
      setFreeResult(r);
      const opps = asArr(r.opportunities);
      setNotice(opps.length ? `免费数据源找到 ${opps.length} 条候选（已沉淀，可去搜客清单深挖）。` : "免费数据源本次没有候选（各源状态见下方），可换关键词或用正式任务。");
    } catch (e) { setError(errMsg(e, "免费搜索失败")); } finally { setBusy(""); }
  }

  function launchBody() {
    const products = splitList(form.products);
    const markets = splitList(form.markets);
    const customerTypes = splitList(form.customerTypes);
    const industries = splitList(form.industries);
    const exclusions = splitList(form.exclusions);
    const name = form.name.trim() || `${products[0] || "搜客"} · ${markets[0] || "全球"}`;
    return {
      mode: form.mode,
      campaign: {
        name,
        snapshot: {
          goal: goal.trim() || `Find ${customerTypes[0] || "buyers"} for ${products.join(", ")} in ${markets.join(", ")}`,
          products, markets, customerTypes,
          applicationScenarios: industries, icpRules: [], exclusionRules: exclusions,
          sourceProviderIds: [...providerIds],
        },
      },
      strategy: {
        name: `${name} 策略`,
        query: {
          keywordMode: "campaign_products", positiveKeywords: [], synonyms: [],
          industryTerms: industries, purchaseScenarioTerms: industries,
          countryMode: "campaign_markets", countries: [], languages: [],
          customerTypeMode: "campaign_customer_types", customerTypes: [],
          exclusionKeywords: exclusions, exclusionDomains: [],
          timeWindow: { mode: "all", from: "", to: "" },
        },
        providerPlan: [...providerIds].map((providerId, i) => ({
          providerId, priority: 50 - i, pageLimit: 1, resultLimit: 30, budgetLimit: null, currency: "",
        })),
      },
      ...(form.mode === "super" ? {
        superSearch: {
          targetCandidateCount: Math.max(20, Number(form.target) || 300),
          maxDurationMinutes: Math.max(30, Number(form.duration) || 480),
          depth: form.depth, costLimit: 0, currency: "", aiMode: "auto",
          webSearchMode: "off", mapSearchMode: "off", aiDiscoveryMode: "off",
        },
      } : {}),
    };
  }

  async function previewSuper() {
    const products = splitList(form.products);
    const markets = splitList(form.markets);
    const customerTypes = splitList(form.customerTypes);
    if (!products.length || !markets.length || !customerTypes.length || !providerIds.size) {
      setError("预览需要：产品、市场、客户类型各至少一项，并勾选至少一个数据源。");
      return;
    }
    setBusy("preview"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/prospect-super-search/preview", {
        method: "POST",
        body: JSON.stringify({
          products, markets, customerTypes, industries: splitList(form.industries),
          providerIds: [...providerIds], depth: form.depth,
          targetCandidateCount: Math.max(20, Number(form.target) || 300),
          maxDurationMinutes: Math.max(30, Number(form.duration) || 480),
          costLimit: 0, currency: "", webSearchMode: "off", mapSearchMode: "off", aiDiscoveryMode: "off",
        }),
      });
      setPreview(asObj(r.preview));
      setNotice("超级搜索预览已生成（轮次/查询主题/上限见下方），确认后把模式切到「超级搜索」启动。");
    } catch (e) { setError(errMsg(e, "预览失败")); } finally { setBusy(""); }
  }

  async function launch() {
    const products = splitList(form.products);
    const markets = splitList(form.markets);
    if (!products.length || !markets.length) { setError("启动任务至少填产品和市场（逗号分隔多项）。"); return; }
    if (!providerIds.size) { setError("请勾选至少一个数据源（未配密钥的源后端会明确拦截/跳过）。"); return; }
    if (!await confirmDialog(form.mode === "super"
      ? "确定启动超级搜索吗？它会多轮后台深挖，候选沉淀到搜客清单，可在「超级搜索」页暂停/取消。"
      : "确定启动正式搜客任务吗？它会后台运行，候选沉淀到搜客清单。")) return;
    setBusy("launch"); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/lead-finder/launch", {
        method: "POST",
        headers: { "Idempotency-Key": safeRandomUUID() },
        body: JSON.stringify(launchBody()),
      });
      setLaunchResult(r);
      setNotice("搜客任务已启动。去「超级搜索」/「运行与 Agent 任务」看进度，候选在搜客清单。");
    } catch (e) { setError(errMsg(e, "启动失败")); } finally { setBusy(""); }
  }

  return (
    <div className="deep-grid">
      <RowActions>
        <SmallButton onClick={parseGoal} disabled={Boolean(busy)}>{busy === "parse" ? "解析中…" : "AI 解析上方目标"}</SmallButton>
        <SmallButton onClick={freeSearch} disabled={Boolean(busy)}>{busy === "free" ? "免费搜索中…" : "免费数据源探路"}</SmallButton>
        <span className="deep-muted">免费源：GLEIF / Wikidata / 欧盟招标等公开源，无需密钥</span>
      </RowActions>
      <div className="deep-cols">
        <Field label="任务名称"><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="留空自动命名" /></Field>
        <Field label="产品 *（逗号分隔）"><Input value={form.products} onChange={(e) => setForm({ ...form, products: e.target.value })} placeholder="off-road accessories" /></Field>
        <Field label="市场 *（逗号分隔）"><Input value={form.markets} onChange={(e) => setForm({ ...form, markets: e.target.value })} placeholder="Germany, United States" /></Field>
        <Field label="客户类型（逗号分隔）"><Input value={form.customerTypes} onChange={(e) => setForm({ ...form, customerTypes: e.target.value })} placeholder="Distributor, Dealer" /></Field>
        <Field label="行业/应用（逗号分隔）"><Input value={form.industries} onChange={(e) => setForm({ ...form, industries: e.target.value })} /></Field>
        <Field label="排除词（逗号分隔）"><Input value={form.exclusions} onChange={(e) => setForm({ ...form, exclusions: e.target.value })} /></Field>
        <Field label="模式"><Select value={form.mode} onChange={(e) => setForm({ ...form, mode: e.target.value })}><option value="standard">标准搜客（单轮）</option><option value="super">超级搜索（多轮深挖）</option></Select></Field>
        <Field label="深度（超级）"><Select value={form.depth} onChange={(e) => setForm({ ...form, depth: e.target.value })}><option value="balanced">均衡 4 轮</option><option value="deep">深挖 8 轮</option><option value="extreme">极限 16 轮</option></Select></Field>
        <Field label="目标候选数（超级）"><Input type="number" value={form.target} onChange={(e) => setForm({ ...form, target: e.target.value })} /></Field>
        <Field label="最长分钟（超级）"><Input type="number" value={form.duration} onChange={(e) => setForm({ ...form, duration: e.target.value })} /></Field>
      </div>
      <div>
        <div className="deep-muted" style={{ marginBottom: 6 }}>数据源（勾选参与本次任务；未配密钥的会标出）</div>
        {providers.length ? (
          <div className="deep-actions">
            {providers.map((p) => (
              <label key={p.id} className="deep-check">
                <input
                  type="checkbox"
                  checked={providerIds.has(p.id)}
                  onChange={(e) => setProviderIds((prev) => {
                    const next = new Set(prev);
                    if (e.target.checked) next.add(p.id); else next.delete(p.id);
                    return next;
                  })}
                />
                {p.name}{p.requiresKey && !p.ready ? "（未配密钥）" : ""}
              </label>
            ))}
          </div>
        ) : <Unavailable title="数据源列表还没加载" hint="刷新上方搜索源后再勾选。" />}
      </div>
      <RowActions>
        <Button className="deep-btn" onClick={launch} disabled={Boolean(busy)}>{busy === "launch" ? "启动中…" : form.mode === "super" ? "启动超级搜索" : "启动搜客任务"}</Button>
        <SmallButton onClick={previewSuper} disabled={Boolean(busy)}>{busy === "preview" ? "预览中…" : "预览超级搜索计划"}</SmallButton>
      </RowActions>
      <Notice text={notice} error={error} />
      {preview ? (
        <>
          <Kv rows={[
            ["计划轮次", s(preview.rounds ?? preview.maxRounds ?? preview.depthRounds)],
            ["查询单元", s(preview.queryCells ?? preview.cellCount ?? preview.totalQueries)],
            ["目标候选", s(preview.targetCandidateCount)],
            ["最长时长", s(preview.maxDurationMinutes) ? `${s(preview.maxDurationMinutes)} 分钟` : ""],
          ]} />
          <JsonView title="预览完整原文" data={preview} />
        </>
      ) : null}
      {freeResult ? (
        <>
          {asArr(freeResult.sourceStats).length ? (
            <div className="deep-actions">
              {asArr(freeResult.sourceStats).map((st) => (
                <Badge key={s(st.id)} tone={s(st.error) ? "rose" : Number(st.count) > 0 ? "green" : "muted"} dot>
                  {s(st.name)}：{s(st.count)} 条{s(st.error) ? `（${s(st.error)}）` : ""}
                </Badge>
              ))}
            </div>
          ) : null}
          {asArr(freeResult.opportunities).length ? (
            <div className="deep-list">
              {asArr(freeResult.opportunities).slice(0, 12).map((o, i) => (
                <div key={s(o.id) || i} className="deep-item">
                  <strong>{s(o.company)}</strong>
                  <div className="deep-muted">{s(o.country)} · {s(o.website)} · {s(o.contactInfo || o.contact)}</div>
                </div>
              ))}
            </div>
          ) : null}
          <JsonView title="免费搜索完整原文" data={freeResult} />
        </>
      ) : null}
      {launchResult ? <JsonView title="启动结果原文" data={launchResult} /> : null}
    </div>
  );
}

function PendingCandidates({ kind, id }: { kind: "super" | "run"; id: string }) {
  const [list, setList] = useState<AnyObj[] | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const base = kind === "super" ? `/api/prospect-super-search/${encodeURIComponent(id)}` : `/api/prospect-runs/${encodeURIComponent(id)}`;

  async function load() {
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`${base}/pending-candidates`);
      const candidates = asArr(r.candidates);
      setList(candidates);
      setNotice(candidates.length ? `有 ${candidates.length} 条待清洗候选，勾选后导入搜客清单。` : "暂无待清洗候选（任务还在跑或已全部导入）。");
    } catch (e) {
      setError(`${errMsg(e, "待清洗候选读取失败")}（候选处理服务未启动时后端会明确报 503）`);
    } finally { setBusy(false); }
  }
  async function importSelected() {
    if (!selected.size) { setError("先勾选要导入的候选。"); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`${base}/import-pending`, {
        method: "POST", body: JSON.stringify({ hitIds: [...selected] }),
      });
      setNotice("已导入搜客清单，可去清单深挖/建外联批次。");
      setSelected(new Set());
      await load();
      void r;
    } catch (e) { setError(errMsg(e, "导入失败")); } finally { setBusy(false); }
  }
  const hitId = (c: AnyObj) => s(c.hitId || c.id || c.sourceHitId);
  return (
    <div className="deep-grid">
      <RowActions>
        <SmallButton onClick={load} disabled={busy}>{busy ? "读取中…" : "查看待清洗候选"}</SmallButton>
        {list?.length ? <SmallButton onClick={importSelected} disabled={busy || !selected.size}>导入勾选的 {selected.size} 条</SmallButton> : null}
      </RowActions>
      <Notice text={notice} error={error} />
      {list?.length ? (
        <div className="deep-list" style={{ maxHeight: 260, overflow: "auto" }}>
          {list.map((c, i) => (
            <label key={hitId(c) || i} className="deep-item deep-check" style={{ justifyContent: "flex-start" }}>
              <input type="checkbox" checked={selected.has(hitId(c))} onChange={(e) => setSelected((prev) => {
                const next = new Set(prev);
                if (e.target.checked) next.add(hitId(c)); else next.delete(hitId(c));
                return next;
              })} />
              <span>{s(c.company || c.name || hitId(c))} <span className="deep-muted">{s(c.country)} · {s(c.website || c.sourceUrl)} · {s(c.contactInfo || c.email)}</span></span>
            </label>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function SuperTab() {
  const q = useLoader(() => apiClient<AnyObj>("/api/prospect-super-search?limit=30"), []);
  const [detail, setDetail] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const missions = asArr(q.data?.missions);

  async function loadDetail(missionId: string) {
    try {
      const r = await apiClient<AnyObj>(`/api/prospect-super-search/${encodeURIComponent(missionId)}`);
      setDetail(r);
    } catch (e) { setError(errMsg(e, "超级搜索详情加载失败")); }
  }
  async function act(mission: AnyObj, action: "pause" | "resume" | "cancel") {
    const label = { pause: "暂停", resume: "恢复", cancel: "取消" }[action];
    if (!await confirmDialog(`确定${label}这个超级搜索任务吗？`, { danger: action === "cancel" })) return;
    setBusy(s(mission.id) + action); setError(""); setNotice("");
    try {
      // 后端要求 If-Match 防并发覆盖，etag 口径就是 "id:revision"。
      await apiClient(`/api/prospect-super-search/${encodeURIComponent(s(mission.id))}/${action}`, {
        method: "POST",
        headers: { "If-Match": `"${s(mission.id)}:${s(mission.revision)}"` },
        body: JSON.stringify({ reason: `用户${label}超级搜索` }),
      });
      setNotice(`超级搜索已${label}。`);
      await q.reload();
      await loadDetail(s(mission.id));
    } catch (e) { setError(`${errMsg(e, "操作失败")}（若提示已更新，请刷新后重试）`); } finally { setBusy(""); }
  }

  if (q.loading && !q.data) return <Spinner />;
  const detailMission = asObj(detail?.mission);
  return (
    <div className="deep-grid">
      <RowActions><SmallButton onClick={() => q.reload()}>刷新任务</SmallButton></RowActions>
      <Notice text={notice} error={error || q.error} />
      {missions.length === 0 ? (
        <EmptyState title="还没有超级搜索任务" hint="在「启动任务」里切到超级搜索模式启动第一个。" />
      ) : (
        <div className="deep-list">
          {missions.map((m) => (
            <div key={s(m.id)} className="deep-item">
              <div className="deep-item-head">
                <span>{s(m.title || m.name || m.id)} · 候选 {s(m.candidateCount)}/{s(m.targetCandidateCount)}</span>
                <RowActions>
                  <StatusBadge value={m.status} />
                  <SmallButton onClick={() => loadDetail(s(m.id))}>详情</SmallButton>
                  <SmallButton disabled={Boolean(busy)} onClick={() => act(m, "pause")}>暂停</SmallButton>
                  <SmallButton disabled={Boolean(busy)} onClick={() => act(m, "resume")}>恢复</SmallButton>
                  <SmallButton danger disabled={Boolean(busy)} onClick={() => act(m, "cancel")}>取消</SmallButton>
                </RowActions>
              </div>
              <Kv rows={[
                ["轮次", s(m.currentRound ?? m.round) ? `${s(m.currentRound ?? m.round)}/${s(m.maxRounds)}` : ""],
                ["开始", fmtTime(m.createdAt)], ["更新", fmtTime(m.updatedAt)],
                ["验收", s(asObj(m.acceptance).outcome)], ["下一步", s(asObj(m.acceptance).recommendedNextAction)],
              ]} />
              <PendingCandidates kind="super" id={s(m.id)} />
            </div>
          ))}
        </div>
      )}
      {detail ? (
        <>
          <strong>详情：{s(detailMission.title || detailMission.id)}</strong>
          <Kv rows={[
            ["状态", <StatusBadge key="st" value={detailMission.status} />],
            ["候选", `${s(detailMission.candidateCount)}/${s(detailMission.targetCandidateCount)}`],
            ["当前运行", s(asObj(detail.currentRun).id)],
          ]} />
          {asArr(detail.events).length ? (
            <div className="deep-muted">
              {asArr(detail.events).slice(-8).map((ev) => `${fmtTime(ev.createdAt)} ${s(ev.label || ev.type || ev.message)}`).join("；")}
            </div>
          ) : null}
          <JsonView title="超级搜索详情原文" data={detail} />
        </>
      ) : null}
    </div>
  );
}

function RunsTab() {
  const runsQ = useLoader(() => apiClient<AnyObj>("/api/prospect-runs?limit=30"), []);
  const jobsQ = useLoader(() => apiClient<AnyObj>("/api/prospect-agent-jobs?limit=30"), []);
  const [detail, setDetail] = useState<AnyObj | null>(null);
  const [jobDetail, setJobDetail] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const runs = asArr(runsQ.data?.runs || runsQ.data?.items);
  const jobs = asArr(jobsQ.data?.jobs);

  async function loadRun(runId: string) {
    try { setDetail(await apiClient<AnyObj>(`/api/prospect-runs/${encodeURIComponent(runId)}`)); }
    catch (e) { setError(errMsg(e, "运行详情加载失败")); }
  }
  async function runAct(run: AnyObj, action: "pause" | "resume" | "cancel") {
    const label = { pause: "暂停", resume: "恢复", cancel: "取消" }[action];
    if (!await confirmDialog(`确定${label}这个搜客运行吗？`, { danger: action === "cancel" })) return;
    setBusy(s(run.id) + action); setError(""); setNotice("");
    try {
      await apiClient(`/api/prospect-runs/${encodeURIComponent(s(run.id))}/${action}`, {
        method: "POST",
        headers: { "If-Match": `"${s(run.id)}:${s(run.revision)}"` },
        body: JSON.stringify({ reason: `用户${label}` }),
      });
      setNotice(`运行已${label}。`);
      await runsQ.reload();
      await loadRun(s(run.id));
    } catch (e) { setError(`${errMsg(e, "操作失败")}（若提示已更新，请刷新后重试）`); } finally { setBusy(""); }
  }
  async function jobAct(job: AnyObj, action: "retry" | "cancel") {
    setBusy(s(job.id) + action); setError(""); setNotice("");
    try {
      await apiClient(`/api/prospect-agent-jobs/${encodeURIComponent(s(job.id))}/${action}`, { method: "POST", body: JSON.stringify({}) });
      setNotice(action === "retry" ? "Agent 任务已重试。" : "Agent 任务已取消。");
      await jobsQ.reload();
    } catch (e) { setError(errMsg(e, "Agent 任务操作失败")); } finally { setBusy(""); }
  }
  async function loadJob(jobId: string) {
    try { setJobDetail(await apiClient<AnyObj>(`/api/prospect-agent-jobs/${encodeURIComponent(jobId)}`)); }
    catch (e) { setError(errMsg(e, "Agent 任务详情加载失败")); }
  }

  return (
    <div className="deep-grid">
      <RowActions>
        <SmallButton onClick={() => { void runsQ.reload(); void jobsQ.reload(); }}>刷新运行与任务</SmallButton>
      </RowActions>
      <Notice text={notice} error={error || runsQ.error || jobsQ.error} />
      <strong>搜客运行（{runs.length}）</strong>
      {runsQ.loading && !runsQ.data ? <Spinner /> : runs.length === 0 ? (
        <EmptyState title="还没有搜客运行" hint="启动搜客任务后，每轮运行会出现在这里。" />
      ) : (
        <div className="deep-list">
          {runs.map((r) => (
            <div key={s(r.id)} className="deep-item">
              <div className="deep-item-head">
                <span>{s(r.id)} · 候选 {s(r.candidateCount ?? r.resultCount)}</span>
                <RowActions>
                  <StatusBadge value={r.status} />
                  <SmallButton onClick={() => loadRun(s(r.id))}>详情</SmallButton>
                  <SmallButton disabled={Boolean(busy)} onClick={() => runAct(r, "pause")}>暂停</SmallButton>
                  <SmallButton disabled={Boolean(busy)} onClick={() => runAct(r, "resume")}>恢复</SmallButton>
                  <SmallButton danger disabled={Boolean(busy)} onClick={() => runAct(r, "cancel")}>取消</SmallButton>
                </RowActions>
              </div>
              <Kv rows={[["开始", fmtTime(r.createdAt)], ["更新", fmtTime(r.updatedAt)], ["错误", s(r.errorMessage || r.error)]]} />
              <PendingCandidates kind="run" id={s(r.id)} />
            </div>
          ))}
        </div>
      )}
      {detail ? <JsonView title="运行详情原文" data={detail} /> : null}
      <strong>Agent 任务（{jobs.length}）</strong>
      {jobsQ.loading && !jobsQ.data ? <Spinner /> : jobs.length === 0 ? (
        <EmptyState title="还没有 Agent 任务" hint="联系人补全、身份核验等后台任务会出现在这里。" />
      ) : (
        <div className="deep-list">
          {jobs.map((j) => (
            <div key={s(j.id)} className="deep-item">
              <div className="deep-item-head">
                <span>{s(j.jobType || j.type || "任务")} · {s(j.title || j.id)}</span>
                <RowActions>
                  <StatusBadge value={j.status} />
                  <SmallButton onClick={() => loadJob(s(j.id))}>详情</SmallButton>
                  <SmallButton disabled={Boolean(busy)} onClick={() => jobAct(j, "retry")}>重试</SmallButton>
                  <SmallButton danger disabled={Boolean(busy)} onClick={() => jobAct(j, "cancel")}>取消</SmallButton>
                </RowActions>
              </div>
              <Kv rows={[["开始", fmtTime(j.createdAt)], ["更新", fmtTime(j.updatedAt)], ["错误", s(j.errorMessage || j.error)]]} />
            </div>
          ))}
        </div>
      )}
      {jobDetail ? <JsonView title="Agent 任务详情原文" data={jobDetail} /> : null}
    </div>
  );
}

function SourcesTab() {
  const catalogQ = useLoader(() => apiClient<AnyObj>("/api/lead-finder/provider-catalog"), []);
  const logsQ = useLoader(() => apiClient<AnyObj>("/api/lead-finder/provider-request-logs?limit=50"), []);
  const providers = asArr(catalogQ.data?.providers);
  const logs = asArr(logsQ.data?.logs);
  return (
    <div className="deep-grid">
      <RowActions><SmallButton onClick={() => { void catalogQ.reload(); void logsQ.reload(); }}>刷新目录与日志</SmallButton></RowActions>
      <Notice error={catalogQ.error || logsQ.error} />
      <strong>数据源目录（{providers.length}）</strong>
      {catalogQ.loading && !catalogQ.data ? <Spinner /> : providers.length === 0 ? (
        <Unavailable title="数据源目录为空" hint="后端目录未就绪时这里为空，搜客任务会明确报错，不会假装有源。" />
      ) : (
        <AccordionGroup label="数据源按分类">
          {[...new Set(providers.map((p) => s(p.category) || "未分类"))].map((cat) => (
          <AccordionSection key={cat} title={cat} count={`${providers.filter((p) => (s(p.category) || "未分类") === cat).length} 个源`}>
          <div className="deep-list">
          {providers.filter((p) => (s(p.category) || "未分类") === cat).map((p) => (
            <div key={s(p.id || p.code)} className="deep-item">
              <div className="deep-item-head">
                <strong>{s(p.name || p.code)}</strong>
                <RowActions>
                  <Badge tone="muted">{s(p.category)}</Badge>
                  <Badge tone="muted">{s(p.accessMode)}</Badge>
                  <StatusBadge value={p.status} />
                </RowActions>
              </div>
              <Kv rows={[
                ["代码", s(p.code)], ["来源等级", s(p.sourceLevel)],
                ["能力", Array.isArray(p.capabilities) ? p.capabilities.map(s).join("、") : s(p.capabilities)],
                ["授权策略", s(p.licensePolicy)],
              ]} />
              {s(p.officialDocsUrl) ? <a href={s(p.officialDocsUrl)} target="_blank" rel="noreferrer" style={{ fontSize: 12 }}>官方文档</a> : null}
            </div>
          ))}
          </div>
          </AccordionSection>
          ))}
        </AccordionGroup>
      )}
      <strong>数据源请求日志（最近 {logs.length} 条）</strong>
      {logsQ.loading && !logsQ.data ? <Spinner /> : logs.length === 0 ? (
        <EmptyState title="暂无请求日志" hint="跑过搜客任务后，每次调用数据源的记录会出现在这里。" />
      ) : (
        <div className="deep-list" style={{ maxHeight: 360, overflow: "auto" }}>
          {logs.map((l, i) => (
            <div key={s(l.id) || i} className="deep-item">
              <div className="deep-item-head">
                <span>{s(l.providerId)} · {s(l.operation || l.endpointCode)}</span>
                <RowActions>
                  {s(l.httpStatus) ? <Badge tone={Number(l.httpStatus) >= 400 ? "rose" : "green"}>HTTP {s(l.httpStatus)}</Badge> : null}
                  {s(l.errorCode) ? <Badge tone="rose">{s(l.errorCode)}</Badge> : null}
                </RowActions>
              </div>
              <Kv rows={[
                ["时间", fmtTime(l.requestedAt || l.createdAt)],
                ["耗时", s(l.durationMs) ? `${s(l.durationMs)} ms` : ""],
                ["结果数", s(l.resultCount ?? l.responseSize)],
                ["费用", s(l.costAmount) ? `${s(l.costAmount)} ${s(l.currency)}` : ""],
              ]} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function LfindTab({ goal }: { goal: string }) {
  const [form, setForm] = useState({ productKeywords: "", countries: "", industry: "", customerType: "", excludeKeywords: "", limit: "12" });
  const [taskId, setTaskId] = useState("");
  const [result, setResult] = useState<AnyObj | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function create() {
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>("/api/lead-finder/lfind-tasks", {
        method: "POST",
        body: JSON.stringify({
          goal: goal.trim(), productKeywords: form.productKeywords, countries: form.countries,
          industry: form.industry, customerType: form.customerType, excludeKeywords: form.excludeKeywords,
          sources: [], useAi: true, limit: Math.max(1, Math.min(30, Number(form.limit) || 12)),
        }),
      });
      const task = asObj(r.task);
      setTaskId(s(task.id));
      setResult(r);
      setNotice(`${s(r.message) || "Lfind 任务已创建"}。${s(r.suggestion)}`);
    } catch (e) {
      setError(/未配置|未开通|Runner|runner/.test(errMsg(e, "")) ? "Lfind 深入查询未开通：本地 Runner 还没配好，配好后才能用；其他搜客方式不受影响。" : errMsg(e, "创建 Lfind 任务失败"));
    } finally { setBusy(false); }
  }
  async function sync() {
    if (!taskId.trim()) { setError("先填任务 ID，或创建任务后自动填入。"); return; }
    setBusy(true); setError(""); setNotice("");
    try {
      const r = await apiClient<AnyObj>(`/api/lead-finder/lfind-tasks/${encodeURIComponent(taskId.trim())}`);
      setResult(r);
      setNotice("任务结果已同步，候选见下方（已沉淀的去搜客清单看）。");
    } catch (e) { setError(errMsg(e, "同步结果失败（任务可能还在跑，稍后再同步）")); } finally { setBusy(false); }
  }

  return (
    <div className="deep-grid">
      <p className="deep-muted" style={{ margin: 0 }}>
        Lfind 是本地 Runner 上的 AI 深入查询：按目标自己查公开来源并回结构化候选。Runner 没配好时这里会标「未开通」。
      </p>
      <div className="deep-cols">
        <Field label="产品关键词"><Input value={form.productKeywords} onChange={(e) => setForm({ ...form, productKeywords: e.target.value })} /></Field>
        <Field label="国家/地区"><Input value={form.countries} onChange={(e) => setForm({ ...form, countries: e.target.value })} /></Field>
        <Field label="行业"><Input value={form.industry} onChange={(e) => setForm({ ...form, industry: e.target.value })} /></Field>
        <Field label="客户类型"><Input value={form.customerType} onChange={(e) => setForm({ ...form, customerType: e.target.value })} /></Field>
        <Field label="排除词"><Input value={form.excludeKeywords} onChange={(e) => setForm({ ...form, excludeKeywords: e.target.value })} /></Field>
        <Field label="数量上限"><Input type="number" value={form.limit} onChange={(e) => setForm({ ...form, limit: e.target.value })} /></Field>
        <Field label="任务 ID（同步结果用）"><Input value={taskId} onChange={(e) => setTaskId(e.target.value)} /></Field>
      </div>
      <RowActions>
        <Button className="deep-btn" onClick={create} disabled={busy}>{busy ? "提交中…" : "创建 Lfind 深入查询"}</Button>
        <SmallButton onClick={sync} disabled={busy}>同步任务结果</SmallButton>
      </RowActions>
      <Notice text={notice} error={error} />
      {result ? <JsonView title="Lfind 任务/结果原文" data={result} /> : null}
    </div>
  );
}
