/**
 * 全站跑通（2026-12-12）专项回归：商机阶段只传 stage 可推进、单据卖方回填、
 * 对接中心编辑保存/启停/入站免 URL/出站指字段、AI 管家 text 兼容、
 * 客户计数同源、文件分类统计、竞争公司编辑删除、考试管理员可答题。
 * 只用内存演示数据 + 本测试新建的测试记录。
 */
import assert from "node:assert/strict";
import { app } from "./server.js";
import { getStore } from "./store.js";
import { setExchangeRepository, type ExchangeEndpoint, type ExchangeEndpointInput } from "./exchange/exchange-repository.js";

const server = app.listen(0);
const address = server.address();
if (!address || typeof address === "string") throw new Error("Cannot start test server");
const baseUrl = `http://127.0.0.1:${address.port}`;
type Json = Record<string, any>;

async function login(email: string) {
  const response = await fetch(`${baseUrl}/api/auth/login`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: "goodjob123" })
  });
  const cookies = response.headers.getSetCookie();
  const pick = (name: string) => {
    const raw = cookies.find((v) => v.startsWith(`${name}=`)) ?? "";
    return raw ? decodeURIComponent(raw.split(";")[0].slice(name.length + 1)) : "";
  };
  const token = pick("gj_session"); const csrf = pick("gj_csrf");
  assert.ok(response.ok && token, `login failed ${email}`);
  return { cookie: `gj_session=${token}; gj_csrf=${csrf}`, csrf };
}
const admin = await login("admin@service-crm.com");
const superAdmin = await login("super@service-crm.com");
async function req(path: string, init: RequestInit = {}, as = admin): Promise<{ status: number; body: Json }> {
  const response = await fetch(`${baseUrl}${path}`, {
    ...init,
    headers: { "content-type": "application/json", cookie: as.cookie, "x-csrf-token": as.csrf, ...(init.headers || {}) }
  });
  const body = await response.json().catch(() => ({})) as Json;
  return { status: response.status, body };
}
const store = getStore();
// 对接中心生产走 MySQL；专项测试注入内存仓储，验证路由校验/partial 更新，不碰真实库。
const exchangeRows = new Map<string, ExchangeEndpoint>();
setExchangeRepository({
  async createEndpoint(input: ExchangeEndpointInput) {
    const endpoint: ExchangeEndpoint = {
      id: "exc_fullrun_test", teamId: input.teamId, ownerId: input.ownerId, name: input.name,
      direction: input.direction, baseUrl: input.baseUrl, authType: input.authType, authName: input.authName,
      authSecret: input.authSecret, inboundKey: "fullrun-test-key", extraHeadersJson: input.extraHeadersJson,
      description: input.description, onReceive: input.onReceive, enabled: input.enabled,
      createdAt: new Date().toISOString(), updatedAt: new Date().toISOString()
    };
    exchangeRows.set(endpoint.id, endpoint);
    return endpoint;
  },
  async getEndpoint(id: string, teamId: string) {
    const row = exchangeRows.get(id);
    return row && row.teamId === teamId ? row : null;
  },
  async updateEndpoint(id: string, teamId: string, patch: Partial<ExchangeEndpointInput>) {
    const row = exchangeRows.get(id);
    if (!row || row.teamId !== teamId) return null;
    const next = { ...row, ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)), updatedAt: new Date().toISOString() } as ExchangeEndpoint;
    exchangeRows.set(id, next);
    return next;
  },
  async deleteEndpoint(id: string, teamId: string) {
    const row = exchangeRows.get(id);
    if (!row || row.teamId !== teamId) return false;
    exchangeRows.delete(id);
    return true;
  }
} as any);
const reqSuper = (path: string, init: RequestInit = {}) => req(path, init, superAdmin);

/* ① 商机：只传 stage 也能推进（下拉/拖拽最小 payload），且持久化 */
{
  const deal = store.deals.find((d) => d.stage !== "成交" && d.stage !== "丢单");
  assert.ok(deal, "演示数据应有可推进商机");
  const order = ["询盘", "已联系", "已报价", "样品", "谈判"];
  const before = deal.stage;
  const target = order[Math.min(order.indexOf(before) + 1, order.length - 1)] === before ? "已联系" : order[order.indexOf(before) + 1];
  const r = await req(`/api/deals/${deal.id}/stage`, { method: "PATCH", body: JSON.stringify({ stage: target }) });
  assert.equal(r.status, 200, `只传 stage 应成功，实际 ${r.status} ${JSON.stringify(r.body)}`);
  assert.equal(store.deals.find((d) => d.id === deal.id)?.stage, target, "阶段应持久化");
  // 校验错误中文指字段
  const bad = await req(`/api/deals/${deal.id}/stage`, { method: "PATCH", body: JSON.stringify({ stage: 123 }) });
  assert.equal(bad.status, 400);
  assert.match(String(bad.body.message), /请检查「阶段」/, "校验错误应中文指字段");
}

/* ② 单据默认配置卖方回填（保存值卖方为空时从抬头补） */
{
  const adminUser = store.users.find((u) => u.email === "admin@service-crm.com")!;
  const teamId = adminUser.teamId;
  const savedIdx = store.documentDefaultProfiles.findIndex((item) => item.teamId === teamId);
  const backup = savedIdx >= 0 ? JSON.parse(JSON.stringify(store.documentDefaultProfiles[savedIdx])) : null;
  const letterhead = { id: "lh_fullrun_test", teamId, name: "测试抬头", companyName: "【听澜测试】回填公司", address: "", contact: "", phone: "", email: "", website: "", taxNo: "", bankInfo: "", logoText: "", stampId: "", signatureId: "", enabled: true, isDefault: true, createdAt: "", updatedAt: "" } as any;
  store.documentLetterheads.push(letterhead);
  const emptyProfile = { teamId, seller: "", sellerAddress: "", sellerContact: "", sellerPhone: "", sellerEmail: "", sellerWebsite: "", sellerTaxNo: "", bankInfo: "", brandMarkText: "", letterheadId: "", stampId: "", signatureId: "", notes: "", updatedAt: "" } as any;
  if (savedIdx >= 0) store.documentDefaultProfiles[savedIdx] = emptyProfile;
  else store.documentDefaultProfiles.push(emptyProfile);
  const r = await req("/api/document-defaults");
  assert.equal(r.status, 200);
  assert.equal(r.body.profile?.seller, "【听澜测试】回填公司", "卖方空时应从抬头回填");
  store.documentLetterheads = store.documentLetterheads.filter((x) => x.id !== "lh_fullrun_test");
  if (backup) store.documentDefaultProfiles[savedIdx] = backup;
  else store.documentDefaultProfiles = store.documentDefaultProfiles.filter((x) => x.teamId !== teamId);
}

/* ⑤ 对接中心：新建入站（无 URL）→ 编辑保存 → 启停只传 enabled → 出站缺 URL 指字段 */
{
  const created = await reqSuper("/api/exchange/endpoints", {
    method: "POST",
    body: JSON.stringify({ name: "【听澜测试】入站", direction: "inbound", baseUrl: "", authType: "none", authSecret: "", extraHeaders: {}, enabled: true })
  });
  assert.equal(created.status, 200, `入站免 URL 应可建，实际 ${created.status} ${JSON.stringify(created.body)}`);
  const id = created.body.endpoint.id;
  const edited = await reqSuper(`/api/exchange/endpoints/${id}`, {
    method: "PATCH",
    body: JSON.stringify({ name: "【听澜测试】入站改", direction: "inbound", baseUrl: "", authType: "none", authSecret: "", extraHeaders: {}, enabled: true })
  });
  assert.equal(edited.status, 200, `编辑保存应成功（JSON 列对象 bug），实际 ${edited.status} ${JSON.stringify(edited.body)}`);
  const toggled = await reqSuper(`/api/exchange/endpoints/${id}`, { method: "PATCH", body: JSON.stringify({ enabled: false }) });
  assert.equal(toggled.status, 200, "启停只传 enabled 应成功");
  assert.equal(toggled.body.endpoint.direction, "inbound", "partial 更新不得冲掉方向");
  const outbound = await reqSuper("/api/exchange/endpoints", {
    method: "POST",
    body: JSON.stringify({ name: "【听澜测试】出站", direction: "outbound", baseUrl: "", authType: "none", authSecret: "", extraHeaders: {}, enabled: true })
  });
  assert.equal(outbound.status, 400);
  assert.equal(outbound.body.field, "baseUrl", "出站缺 URL 应指字段");
  assert.match(String(outbound.body.message), /基础 URL/);
  await reqSuper(`/api/exchange/endpoints/${id}`, { method: "DELETE" });
}

/* ⑥ AI 管家：text 字段兼容，不再「指令无效」 */
{
  const r = await req("/api/ai-steward/chat", { method: "POST", body: JSON.stringify({ text: "帮我看看今天待办" }) });
  assert.notEqual(r.body.message, "指令无效", "text 字段应被接受");
  assert.ok([200, 503].includes(r.status), `应成功或标未开通，实际 ${r.status}`);
  if (r.status === 503) assert.match(String(r.body.message), /未开通/);
}

/* ③ 客户计数同源：scopeCounts/tabCounts 与 mineCount 一致 */
{
  const r = await req("/api/customers?page=1&pageSize=5");
  assert.equal(r.status, 200);
  assert.equal(r.body.scopeCounts?.mine, r.body.mineCount, "scopeCounts.mine 应与 mineCount 同源");
  assert.equal(r.body.scopeCounts?.team, r.body.teamCount);
  assert.equal(r.body.tabCounts?.mine?.all, r.body.mineCount, "页签 all 应与范围计数同源");
}

/* 文件分类统计：平铺字段 + label 中文 */
{
  const r = await req("/api/file-center/stats");
  assert.equal(r.status, 200);
  assert.equal(typeof r.body.totalFiles, "number", "stats 应平铺 totalFiles");
  assert.ok(Array.isArray(r.body.byCategory));
  for (const c of r.body.byCategory) assert.ok(c.label, "分类应带中文 label");
}

/* 竞争公司编辑/删除入口 */
{
  const created = await reqSuper("/api/competitors", {
    method: "POST",
    body: JSON.stringify({ company: "【听澜测试】竞品", country: "美国", segment: "测试", threatLevel: "low", website: "", strengths: "", weaknesses: "", competingProducts: "", ourStrategy: "" })
  });
  assert.ok([200, 201].includes(created.status), `新建竞品 ${created.status}`);
  const id = created.body.competitor?.id || created.body.id;
  assert.ok(id);
  const edited = await reqSuper(`/api/competitors/${id}`, { method: "PATCH", body: JSON.stringify({ segment: "测试改" }) });
  assert.equal(edited.status, 200, "竞品编辑应成功");
  const removed = await reqSuper(`/api/competitors/${id}`, { method: "DELETE" });
  assert.equal(removed.status, 200, "竞品删除应成功");
}

/* 考试：管理员无 assignment 也可开始答题（自测） */
{
  const exams = await req("/api/exams");
  const published = (exams.body.exams || []).find((e: Json) => e.status === "published");
  if (published) {
    const started = await req(`/api/exams/${published.id}/start`, { method: "POST", body: "{}" });
    assert.ok([200, 201].includes(started.status), `管理员应可开始答题，实际 ${started.status} ${JSON.stringify(started.body)}`);
    assert.ok(Array.isArray(started.body.questions));
  }
}

setExchangeRepository(null);
server.close();
console.log(JSON.stringify({ ok: true, suite: "fullrun-20261212" }));
process.exit(0);
