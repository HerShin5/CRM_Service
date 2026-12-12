/**
 * 单据深水（大修第2件 C批）：挂在「单据」页内，上方原表管新建/编辑。
 * 这里补：提交审批/审批/驳回、转换类型、另存新版本（修订）、记录发送、
 * 正式 PDF 导出任务、Excel 模板导出与预览、抬头/印章/签名素材与默认配置、
 * 文件导入分析与 OCR 图片识别导入、识别模板、单据历史与报价历史、报关资料导出、
 * 从商机/订单一键生成 PI/CI。全部照后端 trade-documents.ts 真实接口；
 * OCR 未配置、预览服务不可用时后端明确报错，界面原样显示，不假装成功。
 * 注意「发送」后端只记录发送（渠道/收件人/留言），不真正发邮件/WhatsApp，界面明说。
 */
import { useRef, useState } from "react";
import { apiClient } from "../../api";
import { Button, Card, EmptyState, Input, Select, Spinner } from "../../components/ui";
import { confirmDialog } from "../../components/Confirm";
import {
  DeepTabs, Field, JsonView, Kv, Notice, RowActions, SmallButton, StatusBadge, Unavailable,
  asArr, asObj, downloadViaApi, errMsg, fileToDataUrl, fmtTime, s, splitList, uploadRaw, useLoader, type AnyObj,
} from "./DeepShared";
import { invalidateQueries, useAuth } from "../../store";
import { statusLabel } from "../../labels";
import { canCastTripleVote, tripleRoleLabel, TripleApprovalProgress, type TripleApprovalVote } from "../../components/TripleApproval";

type Tab = "ops" | "import" | "assets" | "history";
const DOC_TYPES: Array<[string, string]> = [
  ["PI", "形式发票 PI"], ["CI", "商业发票 CI"], ["PO", "采购订单 PO"], ["PL", "装箱单 PL"],
  ["CONTRACT", "合同"], ["QUOTATION", "报价单"], ["CUSTOMS", "报关资料"], ["COO", "原产地证"], ["SHIPPING", "船运单据"],
];

export function DocumentDeep() {
  const [tab, setTab] = useState<Tab>("ops");
  return (
    <Card title="单据深水：审批 · 转换 · 导出 · 导入识别 · 素材" sub="新建/编辑在上方表格；审批流、Excel、OCR 导入和印章签名素材在这里">
      <div className="deep-grid">
        <DeepTabs
          tabs={[
            { key: "ops", label: "审批/转换/发送/导出" },
            { key: "import", label: "导入与 OCR 识别" },
            { key: "assets", label: "抬头/印章/签名/默认" },
            { key: "history", label: "历史与报价" },
          ]}
          value={tab}
          onChange={setTab}
        />
        {tab === "ops" && <OpsTab />}
        {tab === "import" && <ImportTab />}
        {tab === "assets" && <AssetsTab />}
        {tab === "history" && <HistoryTab />}
      </div>
    </Card>
  );
}

function useDocs() {
  return useLoader(() => apiClient<AnyObj>("/api/trade-documents"), []);
}

function OpsTab() {
  const { user } = useAuth();
  const docsQ = useDocs();
  const templatesQ = useLoader(() => apiClient<AnyObj>("/api/trade-document-templates"), []);
  const dealsQ = useLoader(() => apiClient<AnyObj>("/api/deals"), []);
  const ordersQ = useLoader(() => apiClient<AnyObj>("/api/orders?page=1&pageSize=100"), []);
  const dealOptions = asArr(dealsQ.data?.deals);
  const orderOptions = asArr(ordersQ.data?.orders);
  const assetsQ = useLoader(() => apiClient<AnyObj>("/api/document-assets"), []);
  const docs = asArr(docsQ.data?.documents);
  const templates = asArr(templatesQ.data?.templates);
  const [docId, setDocId] = useState("");
  const doc = docs.find((d) => s(d.id) === docId) || docs[0];
  const [templateId, setTemplateId] = useState("");
  const [targetType, setTargetType] = useState("CI");
  const [note, setNote] = useState("");
  const [channel, setChannel] = useState("manual");
  const [recipient, setRecipient] = useState("");
  const [message, setMessage] = useState("");
  const [genSource, setGenSource] = useState<"deal" | "order">("deal");
  const [genId, setGenId] = useState("");
  const [genType, setGenType] = useState("PI");
  const [customsDealId, setCustomsDealId] = useState("");
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [excelOpts, setExcelOpts] = useState<Record<string, string>>({});

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await docsQ.reload(); invalidateQueries("trade-documents"); invalidateQueries("approvals"); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }
  const needDoc = () => { if (!doc) throw new Error("请先在上方新建一张单据，或等单据列表加载完。"); return doc; };
  const post = (suffix: string, body: AnyObj = {}) =>
    apiClient<AnyObj>(`/api/trade-documents/${encodeURIComponent(s(needDoc().id))}/${suffix}`, {
      method: "POST", body: JSON.stringify(body),
    });

  if (docsQ.loading) return <Spinner />;
  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || docsQ.error} />
      {docs.length === 0 ? (
        <div className="empty-inline">还没有单据可审批/导出——先在上方新建，或到「导入与 OCR 识别」导入一份；下方仍可从商机/订单一键生成。</div>
      ) : (
        <>
          <Field label="选择单据">
            <Select value={s(doc?.id)} onChange={(e) => setDocId(e.target.value)}>
              {docs.map((d) => (
                <option key={s(d.id)} value={s(d.id)}>
                  {s(d.number)} · {s(d.type)} · {s(d.title)} · {statusLabel(s(d.status))}
                </option>
              ))}
            </Select>
          </Field>
          {doc && (
            <Kv rows={[
              ["状态", <StatusBadge key="st" value={s(doc.status)} />],
              ["买方 / 卖方", `${s(doc.buyer) || "—"} / ${s(doc.seller) || "未填（去设置填公司资料，或在单据默认配置维护卖方）"}`],
              ["币种 / 条款", `${s(doc.currency)} · ${s(doc.incoterm)} · ${s(doc.paymentTerm)}`],
              ["审批备注", s(doc.approvalNote)],
              ["三方审批", <TripleApprovalProgress key="triple" votes={(doc.approvalVotes as TripleApprovalVote[] | undefined) || []} />],
              ["提交人", s(doc.submittedByName) || "—"],
              ["发送记录", `${asArr(doc.sendRecords).length} 条`],
            ]} />
          )}
          <div className="deep-item deep-grid">
            <strong>审批流</strong>
            <Field label="审批备注 / 驳回原因（驳回必填）">
              <Input value={note} onChange={(e) => setNote(e.target.value)} placeholder="例如：金额与商机一致 / 单价与报价不符请修正" />
            </Field>
            <p className="deep-notice">三方审批：财务、销售主管、老板各投一票（三个不同账号），集齐才通过；提交人不能自批，管理员不顶票。任一票驳回即驳回。</p>
            <RowActions>
              {doc && ["draft", "ready", "rejected"].includes(s(doc.status)) && (
                <SmallButton disabled={!!busy} onClick={() => void act("submit", async () => { await post("submit-approval", { note }); return "已提交审批，等财务、销售主管、老板三方投票。"; })}>提交审批</SmallButton>
              )}
              {doc && s(doc.status) === "pending_approval" && canCastTripleVote(user, (doc.approvalVotes as TripleApprovalVote[] | undefined) || [], [s(doc.submittedBy), s(doc.ownerId)]) && (
                <>
                  <SmallButton disabled={!!busy} onClick={() => void act("approve", async () => {
                    const r = await post("approve", { note });
                    return s(asObj(r.document).status) === "approved"
                      ? "三票集齐，审批通过，可以导出正式单据并记录发送。"
                      : `已投${tripleRoleLabel(user?.role || "")}票，还差其他两方批准。`;
                  })}>批准（{tripleRoleLabel(user?.role || "")}票）</SmallButton>
                  <SmallButton danger disabled={!!busy} onClick={() => void act("reject", async () => {
                    if (!note.trim()) throw new Error("驳回必须填写原因。");
                    await post("reject", { note: note.trim() }); return "已驳回，制单人修正后可重新提交（重提清票重投）。";
                  })}>驳回</SmallButton>
                </>
              )}
            </RowActions>
          </div>
          <div className="deep-item deep-grid">
            <strong>转换与修订</strong>
            <div className="deep-cols">
              <Field label="转换目标类型">
                <Select value={targetType} onChange={(e) => setTargetType(e.target.value)}>
                  {DOC_TYPES.map(([v, label]) => <option key={v} value={v}>{label}</option>)}
                </Select>
              </Field>
            </div>
            <RowActions>
              <SmallButton disabled={!!busy} onClick={() => void act("convert", async () => {
                const r = await post("convert", { targetType });
                return `已转换为 ${s(asObj(r.document).type)} 单据 ${s(asObj(r.document).number)}（原单据保留）。`;
              })}>转换生成新单据</SmallButton>
              <SmallButton disabled={!!busy} onClick={() => void act("revision", async () => {
                const r = await post("revision");
                return `已另存新版本 ${s(asObj(r.document).number)}（修订版次 ${s(asObj(r.document).revision)}），在上方表格编辑新版。`;
              })}>另存新版本（修订）</SmallButton>
            </RowActions>
          </div>
          <div className="deep-item deep-grid">
            <strong>记录发送（只留记录，不真发）</strong>
            <p className="deep-notice">后端发送接口只登记「通过什么渠道发给了谁」，不会真的发邮件或 WhatsApp；真发请走邮件中心/WhatsApp 页，发完回来登记。</p>
            <div className="deep-cols">
              <Field label="渠道">
                <Select value={channel} onChange={(e) => setChannel(e.target.value)}>
                  <option value="email">邮件</option><option value="whatsapp">WhatsApp</option>
                  <option value="wechat">微信</option><option value="manual">手工/其他</option>
                </Select>
              </Field>
              <Field label="发送对象 *"><Input value={recipient} onChange={(e) => setRecipient(e.target.value)} placeholder="客户邮箱 / 号码 / 姓名" /></Field>
              <Field label="留言"><Input value={message} onChange={(e) => setMessage(e.target.value)} /></Field>
            </div>
            {doc && !["approved", "exported"].includes(s(doc.status)) && (
              <p className="deep-notice">当前状态「{statusLabel(s(doc.status))}」还不能登记发送：须先提交审批并集齐财务、销售主管、老板三票通过后才能发送。</p>
            )}
            <RowActions>
              <SmallButton disabled={!!busy || !doc || !["approved", "exported"].includes(s(doc.status))} onClick={() => void act("send", async () => {
                if (!recipient.trim()) throw new Error("请填写发送对象。");
                await post("send", { channel, recipient: recipient.trim(), message });
                return "发送记录已登记（审批通过的单据才能登记）。";
              })}>登记发送记录</SmallButton>
            </RowActions>
          </div>
          <div className="deep-item deep-grid">
            <strong>导出</strong>
            <div className="deep-cols">
              <Field label="Excel 模板">
                <Select value={templateId} onChange={(e) => setTemplateId(e.target.value)}>
                  <option value="">请选择模板</option>
                  {templates.map((t) => <option key={s(t.id)} value={s(t.id)}>{s(t.name)}{s(t.description) ? ` · ${s(t.description)}` : ""}</option>)}
                </Select>
              </Field>
              <Field label="抬头（Excel 选项）">
                <Select value={excelOpts.letterheadId || ""} onChange={(e) => setExcelOpts({ ...excelOpts, letterheadId: e.target.value })}>
                  <option value="">用默认抬头</option>
                  {asArr(assetsQ.data?.letterheads).map((a) => <option key={s(a.id)} value={s(a.id)}>{s(a.name)}</option>)}
                </Select>
              </Field>
              <Field label="印章（Excel 选项）">
                <Select value={excelOpts.stampId || ""} onChange={(e) => setExcelOpts({ ...excelOpts, stampId: e.target.value })}>
                  <option value="">用默认印章</option>
                  {asArr(assetsQ.data?.stamps).map((a) => <option key={s(a.id)} value={s(a.id)}>{s(a.name)}</option>)}
                </Select>
              </Field>
              <Field label="签名（Excel 选项）">
                <Select value={excelOpts.signatureId || ""} onChange={(e) => setExcelOpts({ ...excelOpts, signatureId: e.target.value })}>
                  <option value="">用默认签名</option>
                  {asArr(assetsQ.data?.signatures).map((a) => <option key={s(a.id)} value={s(a.id)}>{s(a.name)}</option>)}
                </Select>
              </Field>
            </div>
            <RowActions>
              <SmallButton disabled={!!busy} onClick={() => void act("excel-opts", async () => {
                await apiClient(`/api/trade-documents/${encodeURIComponent(s(needDoc().id))}/excel-options`, {
                  method: "PATCH",
                  body: JSON.stringify({
                    letterheadId: excelOpts.letterheadId || "", stampId: excelOpts.stampId || "",
                    signatureId: excelOpts.signatureId || "", includeProductImages: excelOpts.images === "1",
                  }),
                });
                return "Excel 选项已保存（已审批/已导出的单据不能改，请先另存新版本）。";
              })}>保存 Excel 选项</SmallButton>
              <label className="deep-check">
                <input type="checkbox" checked={excelOpts.images === "1"} onChange={(e) => setExcelOpts({ ...excelOpts, images: e.target.checked ? "1" : "" })} />
                Excel 带产品图
              </label>
              <SmallButton disabled={!!busy} onClick={() => void act("export-xlsx", async () => {
                if (!templateId) throw new Error("请先选择 Excel 模板。");
                const { name } = await downloadViaApi(`/api/trade-documents/${encodeURIComponent(s(needDoc().id))}/export-xlsx`, {
                  method: "POST", body: JSON.stringify({ templateId }),
                }, `${s(needDoc().number)}.xlsx`);
                return `已下载 ${name}。`;
              })}>下载 Excel</SmallButton>
              <SmallButton disabled={!!busy} onClick={() => void act("preview-xlsx", async () => {
                if (!templateId) throw new Error("请先选择 Excel 模板。");
                const { name } = await downloadViaApi(`/api/trade-documents/${encodeURIComponent(s(needDoc().id))}/preview-xlsx`, {
                  method: "POST", body: JSON.stringify({ templateId }),
                }, `${s(needDoc().number)}-预览.pdf`);
                return `已下载预览 ${name}（预览服务不可用时后端会明确报错）。`;
              })}>下载 Excel 预览 PDF</SmallButton>
              <SmallButton disabled={!!busy} onClick={() => void act("export-pdf", async () => {
                const r = await post("export");
                return `正式 PDF 导出任务已创建：${s(r.fileName)}（审批通过后才能导出；任务状态见返回原文）。`;
              })}>创建正式 PDF 导出任务</SmallButton>
            </RowActions>
          </div>
        </>
      )}
      <div className="deep-item deep-grid">
        <strong>一键生成 PI/CI · 报关资料导出</strong>
        <div className="deep-cols">
          <Field label="生成来源">
            <Select value={genSource} onChange={(e) => { setGenSource(e.target.value as "deal" | "order"); setGenId(""); }}>
              <option value="deal">从商机生成</option><option value="order">从订单生成</option>
            </Select>
          </Field>
          <Field label={genSource === "deal" ? "选择商机 *" : "选择订单 *"}>
            <Select value={genId} onChange={(e) => setGenId(e.target.value)}>
              <option value="">{genSource === "deal"
                ? (dealsQ.loading ? "商机加载中…" : dealOptions.length ? "请选择商机" : "暂无商机，先去商机页新建")
                : (ordersQ.loading ? "订单加载中…" : orderOptions.length ? "请选择订单" : "暂无订单，先去订单页新建")}</option>
              {(genSource === "deal" ? dealOptions : orderOptions).map((o) => (
                <option key={s(o.id)} value={s(o.id)}>
                  {genSource === "deal"
                    ? `${s(o.title) || s(o.product) || "未命名商机"} · ${s(o.stage)} · ¥${Number(o.amount || 0).toLocaleString()}`
                    : `${s(o.companyOrderNo) || s(o.orderNo) || "未编号订单"} · ${s(o.status)} · ¥${Number(o.amount || 0).toLocaleString()}`}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="单据类型">
            <Select value={genType} onChange={(e) => setGenType(e.target.value)}>
              <option value="PI">形式发票 PI</option><option value="CI">商业发票 CI</option>
            </Select>
          </Field>
          <Field label="报关资料：选择商机">
            <Select value={customsDealId} onChange={(e) => setCustomsDealId(e.target.value)}>
              <option value="">{dealsQ.loading ? "商机加载中…" : dealOptions.length ? "请选择商机（补齐报关字段后导出）" : "暂无商机"}</option>
              {dealOptions.map((o) => (
                <option key={s(o.id)} value={s(o.id)}>
                  {s(o.title) || s(o.product) || "未命名商机"} · {s(o.stage)}
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <RowActions>
          <SmallButton disabled={!!busy} onClick={() => void act("generate", async () => {
            if (!genId.trim()) throw new Error(genSource === "deal" ? "请先选择商机。" : "请先选择订单。");
            const body = genSource === "deal" ? { dealId: genId.trim(), type: genType } : { orderId: genId.trim(), type: genType };
            const r = await apiClient<AnyObj>(`/api/trade-documents/generate-from-${genSource}`, {
              method: "POST", body: JSON.stringify(body),
            });
            return `已生成 ${s(asObj(r.document).type)} 单据 ${s(asObj(r.document).number)}，在上方表格查看。`;
          })}>一键生成</SmallButton>
          <SmallButton disabled={!!busy} onClick={() => void act("customs", async () => {
            if (!customsDealId.trim()) throw new Error("请先选择商机。");
            const { name } = await downloadViaApi("/api/customs-documents/export", {
              method: "POST", body: JSON.stringify({ customsDocument: { dealId: customsDealId.trim() } }),
            }, "报关资料.xlsx");
            return `已下载 ${name}。`;
          })}>导出报关资料 Excel</SmallButton>
        </RowActions>
      </div>
    </div>
  );
}

function ImportTab() {
  const importsQ = useLoader(() => apiClient<AnyObj>("/api/trade-document-imports"), []);
  const templatesQ = useLoader(() => apiClient<AnyObj>("/api/trade-document-recognition-templates?includeArchived=true"), []);
  const analyses = asArr(importsQ.data?.analyses);
  const templates = asArr(templatesQ.data?.templates);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [draftJson, setDraftJson] = useState<Record<string, string>>({});
  const [templateName, setTemplateName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const ocrRef = useRef<HTMLInputElement>(null);

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await Promise.all([importsQ.reload(), templatesQ.reload()]); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  async function analyzeFile(file: File) {
    await act("analyze", async () => {
      const r = await uploadRaw<AnyObj>("/api/trade-document-imports/analyze", file);
      return r.duplicate === true
        ? "这个文件之前导入过，已定位到已有分析（不会重复生成）。"
        : `文件分析完成：${s(asObj(r.analysis).sourceFileName)}，在下方核对草稿后确认生成单据。`;
    });
  }

  async function analyzeOcr(file: File) {
    await act("ocr", async () => {
      if (!["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
        throw new Error("OCR 只支持 PNG、JPG/JPEG、WEBP 图片。");
      }
      if (file.size > 8 * 1024 * 1024) throw new Error("单据图片不能超过 8 MB，请压缩后重试。");
      const image = await fileToDataUrl(file);
      const r = await apiClient<AnyObj>("/api/trade-document-imports/analyze-ocr", {
        method: "POST", body: JSON.stringify({ image, mime: file.type, fileName: file.name }),
      });
      return r.duplicate === true
        ? "这张图片之前识别过，已定位到已有分析。"
        : "OCR 识别完成，在下方核对草稿后确认生成单据。识别不准的字段请改草稿再确认。";
    });
  }

  const confirmImport = (a: AnyObj) => act(`confirm-${s(a.id)}`, async () => {
    const text = draftJson[s(a.id)] ?? JSON.stringify(asObj(a.extractedDocument), null, 2);
    let document: unknown;
    try { document = JSON.parse(text); } catch { throw new Error("草稿 JSON 格式不正确，请检查括号和引号。"); }
    if (!await confirmDialog(`确认用这份草稿生成正式单据吗？来源文件：${s(a.sourceFileName)}`)) return "已取消确认。";
    const r = await apiClient<AnyObj>(`/api/trade-document-imports/${encodeURIComponent(s(a.id))}/confirm`, {
      method: "POST", body: JSON.stringify({ document }),
    });
    return r.duplicate === true
      ? `这份分析已生成过单据 ${s(asObj(r.document).number)}，没有重复生成。`
      : `已生成单据 ${s(asObj(r.document).number)}，去「审批/转换/发送/导出」走审批。`;
  });

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || importsQ.error} />
      <RowActions>
        <Button variant="subtle" className="deep-btn" disabled={busy === "analyze"} onClick={() => fileRef.current?.click()}>
          {busy === "analyze" ? "分析中…" : "导入单据文件分析（Excel/PDF/文本）"}
        </Button>
        <Button variant="subtle" className="deep-btn" disabled={busy === "ocr"} onClick={() => ocrRef.current?.click()}>
          {busy === "ocr" ? "识别中…" : "OCR 识别单据图片"}
        </Button>
        <SmallButton onClick={() => void importsQ.reload()}>刷新</SmallButton>
        <input ref={fileRef} type="file" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void analyzeFile(f); }} />
        <input ref={ocrRef} type="file" accept="image/png,image/jpeg,image/webp" style={{ display: "none" }} onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ""; if (f) void analyzeOcr(f); }} />
      </RowActions>
      <p className="deep-notice">OCR 需要先在系统设置里配好识别服务（百度/硅基流动）或可用的视觉模型；没配时后端会明确报错，不会假装识别成功。配置入口在「设置」页的系统深水里。</p>
      {importsQ.loading ? <Spinner /> : analyses.length === 0 ? (
        <EmptyState compact title="暂无导入分析" hint="导入一份客户发来的 PI/报价文件，或拍一张单据图片 OCR，核对草稿后一键生成正式单据。" />
      ) : analyses.map((a) => (
        <div key={s(a.id)} className="deep-item deep-grid">
          <Kv rows={[
            ["来源文件", s(a.sourceFileName)],
            ["状态", <StatusBadge key="st" value={s(a.status)} />],
            ["识别单据", `${s(asObj(a.extractedDocument).number)} · ${s(asObj(a.extractedDocument).type)} · ${s(asObj(a.extractedDocument).title)}`],
            ["时间", fmtTime(a.createdAt)],
          ]} />
          <Field label="草稿（可改，确认时以此生成单据）">
            <textarea
              className="deep-textarea" rows={8}
              value={draftJson[s(a.id)] ?? JSON.stringify(asObj(a.extractedDocument), null, 2)}
              onChange={(e) => setDraftJson({ ...draftJson, [s(a.id)]: e.target.value })}
            />
          </Field>
          <RowActions>
            <SmallButton disabled={!!busy} onClick={() => void confirmImport(a)}>确认生成单据</SmallButton>
            <a href={`/api/trade-document-imports/${encodeURIComponent(s(a.id))}/source`} style={{ textDecoration: "none" }}>
              <button className="btn btn-ghost deep-btn" type="button">下载源文件</button>
            </a>
            <SmallButton disabled={!!busy} onClick={() => void act(`tpl-${s(a.id)}`, async () => {
              const text = draftJson[s(a.id)] ?? JSON.stringify(asObj(a.extractedDocument), null, 2);
              let document: unknown;
              try { document = JSON.parse(text); } catch { throw new Error("草稿 JSON 格式不正确。"); }
              await apiClient(`/api/trade-document-imports/${encodeURIComponent(s(a.id))}/recognition-template`, {
                method: "POST",
                body: JSON.stringify({ name: templateName.trim() || `${s(a.sourceFileName)} 识别模板`, document }),
              });
              return "识别模板已保存，下次同版式单据会自动套用。";
            })}>存为识别模板</SmallButton>
            <SmallButton danger disabled={!!busy} onClick={() => void act(`del-${s(a.id)}`, async () => {
              if (!await confirmDialog(`删除导入分析「${s(a.sourceFileName)}」吗？已生成正式单据的分析后端会拒绝删除（保留审计）。`, { danger: true })) return "已取消删除。";
              await apiClient(`/api/trade-document-imports/${encodeURIComponent(s(a.id))}`, { method: "DELETE" });
              return "导入分析已删除。";
            })}>删除分析</SmallButton>
          </RowActions>
        </div>
      ))}
      <div className="deep-item deep-grid">
        <strong>识别模板</strong>
        <Field label="新模板名称（存模板时用，可空）">
          <Input value={templateName} onChange={(e) => setTemplateName(e.target.value)} placeholder="例如：某客户 PI 版式" />
        </Field>
        {templates.length === 0 ? <p className="deep-notice">暂无识别模板。在上方分析里点「存为识别模板」创建。</p> : templates.map((t) => (
          <RowActions key={s(t.id)}>
            <span>{s(t.name)} · {s(t.documentType) || s(t.type)} · {s(t.status) || (t.archivedAt ? "archived" : "active")}</span>
            {t.archivedAt || s(t.status) === "archived" ? (
              <SmallButton disabled={!!busy} onClick={() => void act(`restore-${s(t.id)}`, async () => {
                await apiClient(`/api/trade-document-recognition-templates/${encodeURIComponent(s(t.id))}/restore`, { method: "POST", body: "{}" });
                return "模板已恢复启用。";
              })}>恢复</SmallButton>
            ) : (
              <SmallButton disabled={!!busy} onClick={() => void act(`archive-${s(t.id)}`, async () => {
                await apiClient(`/api/trade-document-recognition-templates/${encodeURIComponent(s(t.id))}/archive`, { method: "POST", body: "{}" });
                return "模板已归档，不再自动套用。";
              })}>归档</SmallButton>
            )}
          </RowActions>
        ))}
      </div>
    </div>
  );
}

function AssetsTab() {
  const assetsQ = useLoader(() => apiClient<AnyObj>("/api/document-assets"), []);
  const defaultsQ = useLoader(() => apiClient<AnyObj>("/api/document-defaults"), []);
  const [busy, setBusy] = useState("");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [form, setForm] = useState<Record<string, string>>({});
  const [defaultsForm, setDefaultsForm] = useState<Record<string, string> | null>(null);
  const profile = asObj(defaultsQ.data?.profile);
  const defaults = defaultsForm ?? Object.fromEntries(
    ["seller", "sellerAddress", "sellerContact", "sellerPhone", "sellerEmail", "sellerWebsite", "sellerTaxNo",
      "bankInfo", "currency", "incoterm", "paymentTerm", "shippingMethod", "portLoading", "notes"]
      .map((k) => [k, s(profile[k])]),
  );

  async function act(key: string, fn: () => Promise<string>) {
    setBusy(key); setError(""); setNotice("");
    try { setNotice(await fn()); await Promise.all([assetsQ.reload(), defaultsQ.reload()]); }
    catch (e) { setError(errMsg(e)); }
    finally { setBusy(""); }
  }

  async function uploadAssetImage(file: File, kind: string): Promise<string> {
    if (!["image/png", "image/jpeg"].includes(file.type)) throw new Error("素材图片只支持 PNG/JPEG。");
    if (file.size > 2 * 1024 * 1024) throw new Error("素材图片不能超过 2 MB。");
    const image = await fileToDataUrl(file);
    const r = await apiClient<AnyObj>("/api/document-assets/upload", {
      method: "POST", body: JSON.stringify({ image, mime: file.type, kind }),
    });
    return s(r.imageUrl);
  }

  const createAsset = (kind: "letterheads" | "stamps" | "signatures", file: File | null) => act(kind, async () => {
    if (!form.name?.trim()) throw new Error("请填写素材名称。");
    let imageUrl = form.imageUrl || "";
    if (file) {
      const uploadKind = kind === "letterheads" ? "letterhead-logo" : kind === "stamps" ? "stamp" : "signature";
      imageUrl = await uploadAssetImage(file, uploadKind);
    }
    const base: AnyObj = { name: form.name.trim(), isDefault: form.isDefault === "1", enabled: true };
    if (kind === "letterheads") {
      if (!form.companyName?.trim()) throw new Error("抬头必须填写公司名称。");
      Object.assign(base, {
        companyName: form.companyName.trim(), address: form.address || "", phone: form.phone || "",
        email: form.email || "", website: form.website || "", bankInfo: form.bankInfo || "",
        contact: form.contact || "", taxNo: form.taxNo || "", logoUrl: imageUrl,
        matchCountries: splitList(form.matchCountries || ""), matchCurrencies: splitList(form.matchCurrencies || "").map((x) => x.toUpperCase()),
        matchDocumentTypes: splitList(form.matchDocumentTypes || "").map((x) => x.toUpperCase()),
        stampId: form.stampId || "", signatureId: form.signatureId || "",
      });
    } else if (kind === "stamps") {
      if (!imageUrl) throw new Error("印章必须上传图片（PNG/JPEG，2MB 内）。");
      Object.assign(base, { imageUrl });
    } else {
      if (!imageUrl) throw new Error("签名必须上传图片（PNG/JPEG，2MB 内）。");
      Object.assign(base, { imageUrl, signerName: form.signerName || "", signerTitle: form.signerTitle || "" });
    }
    await apiClient(`/api/document-assets/${kind}`, { method: "POST", body: JSON.stringify(base) });
    setForm({});
    return "素材已保存，可在单据 Excel 选项或默认配置里选用。";
  });

  const deleteAsset = (kind: string, a: AnyObj) => act(`del-${s(a.id)}`, async () => {
    if (!await confirmDialog(`删除素材「${s(a.name)}」吗？`, { danger: true })) return "已取消删除。";
    await apiClient(`/api/document-assets/${kind}/${encodeURIComponent(s(a.id))}`, { method: "DELETE" });
    return "素材已删除。";
  });

  const groups: Array<{ kind: "letterheads" | "stamps" | "signatures"; label: string }> = [
    { kind: "letterheads", label: "抬头（卖方公司）" },
    { kind: "stamps", label: "印章" },
    { kind: "signatures", label: "签名" },
  ];

  return (
    <div className="deep-grid">
      <Notice text={notice} error={error || assetsQ.error || defaultsQ.error} />
      {groups.map(({ kind, label }) => (
        <div key={kind} className="deep-item deep-grid">
          <strong>{label}</strong>
          {asArr(assetsQ.data?.[kind]).length === 0 ? <p className="deep-notice">暂无，在下方表单新增。</p> :
            asArr(assetsQ.data?.[kind]).map((a) => (
              <RowActions key={s(a.id)}>
                <span>{s(a.name)}{a.isDefault === true ? " · 默认" : ""}{a.enabled === false ? " · 已停用" : ""}{s(a.companyName) ? ` · ${s(a.companyName)}` : ""}</span>
                <SmallButton danger disabled={!!busy} onClick={() => void deleteAsset(kind, a)}>删除</SmallButton>
              </RowActions>
            ))}
        </div>
      ))}
      <div className="deep-item deep-grid">
        <strong>新增素材</strong>
        <div className="deep-cols">
          {([["name", "素材名称 *"], ["companyName", "公司名称（抬头必填）"], ["address", "地址"], ["phone", "电话"],
            ["email", "邮箱"], ["website", "网站"], ["contact", "联系人"], ["taxNo", "税号"],
            ["signerName", "签名人（签名）"], ["signerTitle", "签名人职位（签名）"],
            ["matchCountries", "匹配国家（逗号分隔，抬头）"], ["matchCurrencies", "匹配币种（USD,EUR，抬头）"],
            ["matchDocumentTypes", "匹配单据类型（PI,CI，抬头）"]] as const).map(([k, label]) => (
            <Field key={k} label={label}>
              <Input value={form[k] || ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
            </Field>
          ))}
          <Field label="银行信息（抬头）">
            <textarea className="deep-textarea" rows={3} value={form.bankInfo || ""} onChange={(e) => setForm({ ...form, bankInfo: e.target.value })} />
          </Field>
          <label className="deep-check">
            <input type="checkbox" checked={form.isDefault === "1"} onChange={(e) => setForm({ ...form, isDefault: e.target.checked ? "1" : "" })} />
            设为默认
          </label>
        </div>
        <RowActions>
          {(["letterheads", "stamps", "signatures"] as const).map((kind) => (
            <label key={kind} className="deep-check">
              <span>{kind === "letterheads" ? "新增抬头（可选 Logo）" : kind === "stamps" ? "新增印章（选图片）" : "新增签名（选图片）"}</span>
              <input
                type="file" accept="image/png,image/jpeg" disabled={!!busy}
                onChange={(e) => { const f = e.target.files?.[0] || null; e.target.value = ""; void createAsset(kind, f); }}
              />
            </label>
          ))}
          <SmallButton disabled={!!busy} onClick={() => void createAsset("letterheads", null)}>无 Logo 新增抬头</SmallButton>
        </RowActions>
        <p className="deep-notice">印章/签名必须先上传图片到本系统（后端校验真实 PNG/JPEG），外链图片会被拒绝。</p>
      </div>
      <div className="deep-item deep-grid">
        <strong>单据默认配置{defaultsQ.data?.canManage === true ? "" : "（当前账号只读，保存需系统设置权限）"}</strong>
        <div className="deep-cols">
          {([["seller", "默认卖方公司"], ["sellerAddress", "卖方地址"], ["sellerContact", "卖方联系人"], ["sellerPhone", "卖方电话"],
            ["sellerEmail", "卖方邮箱"], ["sellerWebsite", "卖方网站"], ["sellerTaxNo", "卖方税号"], ["currency", "默认币种"],
            ["incoterm", "默认贸易条款"], ["paymentTerm", "默认付款条款"], ["shippingMethod", "默认运输方式"], ["portLoading", "默认装货港"]] as const).map(([k, label]) => (
            <Field key={k} label={label}>
              <Input value={defaults[k] || ""} onChange={(e) => setDefaultsForm({ ...defaults, [k]: e.target.value })} />
            </Field>
          ))}
          <Field label="默认银行信息">
            <textarea className="deep-textarea" rows={3} value={defaults.bankInfo || ""} onChange={(e) => setDefaultsForm({ ...defaults, bankInfo: e.target.value })} />
          </Field>
          <Field label="默认备注">
            <textarea className="deep-textarea" rows={2} value={defaults.notes || ""} onChange={(e) => setDefaultsForm({ ...defaults, notes: e.target.value })} />
          </Field>
          <Field label="默认抬头">
            <Select value={defaults.letterheadId || s(profile.letterheadId)} onChange={(e) => setDefaultsForm({ ...defaults, letterheadId: e.target.value })}>
              <option value="">不指定</option>
              {asArr(assetsQ.data?.letterheads).map((a) => <option key={s(a.id)} value={s(a.id)}>{s(a.name)}</option>)}
            </Select>
          </Field>
          <Field label="默认印章">
            <Select value={defaults.stampId || s(profile.stampId)} onChange={(e) => setDefaultsForm({ ...defaults, stampId: e.target.value })}>
              <option value="">不指定</option>
              {asArr(assetsQ.data?.stamps).map((a) => <option key={s(a.id)} value={s(a.id)}>{s(a.name)}</option>)}
            </Select>
          </Field>
          <Field label="默认签名">
            <Select value={defaults.signatureId || s(profile.signatureId)} onChange={(e) => setDefaultsForm({ ...defaults, signatureId: e.target.value })}>
              <option value="">不指定</option>
              {asArr(assetsQ.data?.signatures).map((a) => <option key={s(a.id)} value={s(a.id)}>{s(a.name)}</option>)}
            </Select>
          </Field>
        </div>
        <RowActions>
          <Button className="deep-btn" disabled={!!busy} onClick={() => void act("defaults", async () => {
            await apiClient("/api/document-defaults", {
              method: "PUT",
              body: JSON.stringify({
                ...defaults,
                letterheadId: defaults.letterheadId ?? s(profile.letterheadId),
                stampId: defaults.stampId ?? s(profile.stampId),
                signatureId: defaults.signatureId ?? s(profile.signatureId),
                language: s(profile.language) || "EN",
                templateStyle: s(profile.templateStyle) || "rose",
                validityDays: Number(profile.validityDays || 0),
                brandMarkText: s(profile.brandMarkText),
                includeProductImages: profile.includeProductImages === true,
              }),
            });
            setDefaultsForm(null);
            return "单据默认配置已保存，新建/生成单据会自动带入。";
          })}>保存默认配置</Button>
        </RowActions>
      </div>
    </div>
  );
}

function HistoryTab() {
  const [keyword, setKeyword] = useState("");
  const [applied, setApplied] = useState("");
  const historyQ = useLoader(
    () => apiClient<AnyObj>(`/api/trade-documents/history?pageSize=20${applied ? `&q=${encodeURIComponent(applied)}` : ""}`),
    [applied],
  );
  const quotesQ = useLoader(
    () => apiClient<AnyObj>(`/api/quote-history${applied ? `?q=${encodeURIComponent(applied)}` : ""}`),
    [applied],
  );
  const [detail, setDetail] = useState<AnyObj | null>(null);
  const [error, setError] = useState("");
  const docs = asArr(historyQ.data?.documents);
  const quotes = asArr(quotesQ.data?.records ?? quotesQ.data?.quotes ?? quotesQ.data?.items);

  async function showQuote(id: string) {
    setError("");
    try {
      const r = await apiClient<AnyObj>(`/api/quote-history/${encodeURIComponent(id)}`);
      setDetail(asObj(r.record ?? r.quote ?? r));
    } catch (e) { setError(errMsg(e, "报价详情加载失败")); }
  }

  return (
    <div className="deep-grid">
      <div className="deep-cols">
        <Field label="关键词（单据号/标题/客户/产品）">
          <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="输入后点查询" />
        </Field>
      </div>
      <RowActions>
        <Button variant="subtle" className="deep-btn" onClick={() => setApplied(keyword.trim())}>查询历史</Button>
      </RowActions>
      <Notice error={error || historyQ.error || quotesQ.error} />
      <strong>单据历史（共 {s(historyQ.data?.total) || docs.length} 张）</strong>
      {historyQ.loading ? <Spinner /> : docs.length === 0 ? <EmptyState compact title="暂无历史单据" /> : docs.map((d) => (
        <div key={s(d.id)} className="deep-item deep-grid">
          <Kv rows={[
            ["单据", `${s(d.number)} · ${s(d.type)} · ${s(d.title)}`],
            ["状态 / 日期", `${s(d.status)} · ${s(d.issueDate)}`],
            ["买方", s(d.buyer)],
            ["审计条数", String(asArr(d.audits).length)],
          ]} />
          <JsonView title="单据审计与发送记录" data={{ audits: d.audits, sendRecords: d.sendRecords }} />
        </div>
      ))}
      <strong>报价历史</strong>
      {quotesQ.loading ? <Spinner /> : quotes.length === 0 ? (
        <EmptyState compact title="暂无报价历史" hint="报价单导出/发送后会沉淀到这里，可按产品和客户回查历史报价。" />
      ) : quotes.map((qRow, i) => (
        <RowActions key={s(qRow.id) || i}>
          <span>
            {s(qRow.number) || s(qRow.documentNumber)} · {s(qRow.product) || s(qRow.productName)} · {s(qRow.customer) || s(qRow.buyer)} · {s(qRow.unitPrice)} {s(qRow.currency)} · {fmtTime(qRow.createdAt || qRow.issueDate)}
          </span>
          {s(qRow.id) && <SmallButton onClick={() => void showQuote(s(qRow.id))}>详情</SmallButton>}
        </RowActions>
      ))}
      {detail && <JsonView title="报价详情（原文）" data={detail} />}
      {!quotes.length && quotesQ.data && <JsonView title="报价历史返回（原文）" data={quotesQ.data} />}
      <Unavailable title="说明" hint="历史只读回查；改单据请回上方表格编辑或另存新版本，已审批单据不能直接覆盖。" />
    </div>
  );
}
