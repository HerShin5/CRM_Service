/**
 * 文件中心：分类统计 + 文件列表（上传 / 下载 / 移入回收站 / 恢复 / 彻底删除）。
 *
 * 统计走 GET /api/file-center/stats；列表走 GET /api/files（routes/files.ts）；
 * 上传走 POST /api/files（application/octet-stream，x-file-name 头，kind=other）；
 * 删除分两步：先 POST /api/files/:id/recycle 移入回收站，再 DELETE /api/files/:id 彻底删除；
 * 回收站里的文件可 POST /api/files/:id/restore 恢复。
 * 说明：后端没有重命名文件的接口，本页不提供改名；8MB 以内直接上传，
 * 更大的文件自动走分片上传（下方深水区也有手动分片入口）。
 */
import { useEffect, useRef, useState } from "react";
import { api, apiClient, getCsrfToken } from "../api";
import { invalidateQueries, useQuery, safeRandomUUID} from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, ProgressBar, Spinner, StatCard, Table, useDebouncedValue } from "../components/ui";
import { confirmDialog } from "../components/Confirm";
import { useRoute } from "../router";
import { FilesDeep } from "./deep/FilesDeep";
import { AccordionSection } from "../components/Accordion";
import { chunkedUpload } from "./deep/DeepShared";

interface FileItem {
  id: string;
  name: string;
  size: number;
  mime: string;
  ownerId: string;
  ownerName?: string;
  status: "active" | "recycled";
  legalHold?: boolean;
  deriveStatus?: string;
  createdAt: string;
  referenceCount?: number;
  previewable?: boolean;
}

function fmtSize(bytes: number): string {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function fmtTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

/** 直接上传上限：超过 8MB 自动改走分片上传（chunkedUpload）。 */
const DIRECT_UPLOAD_MAX = 8 * 1024 * 1024;

export function Files() {
  const route = useRoute();
  const [status, setStatus] = useState<"active" | "recycled">("active");
  const [keyword, setKeyword] = useState("");
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);
  const [busyId, setBusyId] = useState("");
  const [actionError, setActionError] = useState("");
  const fileInputRef = useRef<HTMLInputElement>(null);

  const q = useQuery("file-center-stats", () => api.fileCenter.stats());
  const stats = q.data ?? {};
  const CATEGORY_LABEL: Record<string, string> = { contract: "合同", quotation: "报价单", product: "产品资料", customer: "客户文件", invoice: "发票", shipping: "物流单据", certificate: "证书资质", other: "其他" };
  const byCategory = ((stats.byCategory ?? []) as { category: string; label?: string; count: number }[])
    .map((c) => ({ ...c, category: c.label || CATEGORY_LABEL[c.category] || c.category }));
  const totalFiles = typeof stats.totalFiles === "number" ? stats.totalFiles : byCategory.reduce((s, c) => s + c.count, 0);
  const totalSizeMB =
    typeof stats.totalSize === "number" ? (stats.totalSize / 1024 / 1024).toFixed(1) : "—";

  const [page, setPage] = useState(1);
  const debouncedKeyword = useDebouncedValue(keyword.trim());
  useEffect(() => { setPage(1); }, [status, debouncedKeyword]);
  // 治理第3批：此前固定 limit=50 无翻页，超 50 个文件静默看不到；现服务端分页+按文件名搜索。
  const listQ = useQuery(`files-list-${status}-${debouncedKeyword}-${page}`, () =>
    apiClient<{ total: number; items: FileItem[] }>(
      `/api/files?status=${status}&page=${page}&pageSize=20${debouncedKeyword ? `&q=${encodeURIComponent(debouncedKeyword)}` : ""}`,
    ),
  );
  const items = listQ.data?.items ?? [];
  const total = listQ.data?.total ?? 0;

  async function refreshList() {
    invalidateQueries("files-list-");
    invalidateQueries("file-center-stats");
    await Promise.all([listQ.refetch(), q.refetch()]);
  }

  /* 视频2 细节2：上传用真实进度——fetch 拿不到上传进度，改走 XHR（upload.onprogress），
     同源 Cookie + x-csrf-token 认证和 apiClient 一致；进度条 600ms Ease 平滑（CSS），不跳变。 */
  function uploadWithProgress(file: File, onProgress: (p: number) => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open("POST", "/api/files?kind=other");
      xhr.withCredentials = true;
      xhr.setRequestHeader("content-type", "application/octet-stream");
      xhr.setRequestHeader("x-file-name", encodeURIComponent(file.name));
      xhr.setRequestHeader("x-file-type", file.type || "application/octet-stream");
      xhr.setRequestHeader("x-client-token", safeRandomUUID());
      const csrf = getCsrfToken();
      if (csrf) xhr.setRequestHeader("x-csrf-token", csrf);
      xhr.upload.onprogress = (e) => {
        if (e.lengthComputable && e.total > 0) onProgress(Math.round((e.loaded / e.total) * 100));
      };
      xhr.onload = () => {
        if (xhr.status >= 200 && xhr.status < 300) resolve();
        else reject(new Error(`上传失败（${xhr.status}）`));
      };
      xhr.onerror = () => reject(new Error("上传失败，请检查网络后重试"));
      xhr.send(file);
    });
  }

  async function upload(file: File) {
    if (file.size === 0) {
      setActionError(`「${file.name}」是空文件，无法上传。`);
      return;
    }
    setUploading(true);
    setUploadProgress(0);
    setActionError("");
    try {
      if (file.size > DIRECT_UPLOAD_MAX) {
        // 大文件走分片上传：逐片确认进度，断网重试同会话续传。
        await chunkedUpload(file, (p) => setUploadProgress(p));
      } else {
        await uploadWithProgress(file, (p) => setUploadProgress(p));
      }
      await refreshList();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setUploading(false);
    }
  }

  async function recycle(f: FileItem) {
    if (f.legalHold) {
      setActionError(`「${f.name}」处于合规保留期，不能删除。`);
      return;
    }
    if (!await confirmDialog(`把文件「${f.name}」移入回收站吗？之后可在回收站恢复或彻底删除。`, { danger: true })) return;
    setBusyId(f.id);
    setActionError("");
    try {
      await apiClient(`/api/files/${encodeURIComponent(f.id)}/recycle`, { method: "POST", body: "{}" });
      await refreshList();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "移入回收站失败");
    } finally {
      setBusyId("");
    }
  }

  async function restore(f: FileItem) {
    setBusyId(f.id);
    setActionError("");
    try {
      await apiClient(`/api/files/${encodeURIComponent(f.id)}/restore`, { method: "POST", body: "{}" });
      await refreshList();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "恢复失败");
    } finally {
      setBusyId("");
    }
  }

  async function purge(f: FileItem) {
    if (!await confirmDialog(`彻底删除文件「${f.name}」吗？删除后无法恢复。`, { danger: true })) return;
    setBusyId(f.id);
    setActionError("");
    try {
      await apiClient(`/api/files/${encodeURIComponent(f.id)}`, { method: "DELETE" });
      await refreshList();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "彻底删除失败");
    } finally {
      setBusyId("");
    }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>文件中心</h1>
          <p>合同、报价单、产品资料都沉淀在这里 · 可上传、下载、移入回收站与彻底删除</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => void refreshList()}>
            刷新
          </Button>
          <Button magnetic onClick={() => fileInputRef.current?.click()} disabled={uploading}>
            {uploading ? "上传中…" : "上传文件"}
          </Button>
          {uploading && (
            <div style={{ minWidth: 200, alignSelf: "center" }}>
              <ProgressBar value={uploadProgress} label={`上传中 ${uploadProgress}%`} />
            </div>
          )}
          <input
            ref={fileInputRef}
            type="file"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) void upload(file);
            }}
          />
        </div>
      </div>

      {actionError && <ErrorState error={new Error(actionError)} />}

      {q.loading ? (
        <Spinner />
      ) : q.error ? (
        <ErrorState error={q.error} onRetry={() => q.refetch()} />
      ) : (
        <>
          <div className="stats-row" style={{ gridTemplateColumns: "repeat(3, minmax(0, 1fr))" }}>
            <StatCard label="文件总数" value={String(totalFiles)} sub="全团队" />
            <StatCard label="占用空间" value={`${totalSizeMB} MB`} sub="全部文件合计" />
            <StatCard label="分类数" value={String(byCategory.length)} sub="合同 / 报价单 / 产品资料…" />
          </div>

          <AccordionSection title="按分类统计" summary={byCategory.length ? byCategory.map((c) => `${c.category} ${c.count}`).join(" · ") : "暂无文件"} hideCardHead><Card title="按分类统计">
            {byCategory.length === 0 ? (
              <EmptyState title="暂无文件" hint="上传合同、报价单或产品资料后，这里会按分类统计。" />
            ) : (
              <div style={{ display: "flex", flexDirection: "column" }}>
                {byCategory.map((c) => (
                  <div
                    key={c.category}
                    style={{ display: "flex", justifyContent: "space-between", padding: "10px 0", borderBottom: "1px solid var(--line-soft)" }}
                  >
                    <span style={{ color: "var(--ink)" }}>{c.category}</span>
                    <span className="num" style={{ color: "var(--muted)", fontSize: 12 }}>
                      {c.count} 个
                    </span>
                  </div>
                ))}
              </div>
            )}
          </Card></AccordionSection>
        </>
      )}

      <div className="toolbar" style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <Button variant={status === "active" ? "primary" : "subtle"} onClick={() => setStatus("active")}>
          全部文件
        </Button>
        <Button variant={status === "recycled" ? "primary" : "subtle"} onClick={() => setStatus("recycled")}>
          回收站
        </Button>
        <Input placeholder="搜索文件名…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card title={status === "active" ? "文件列表" : "回收站"}>
        {listQ.loading ? (
          <Spinner />
        ) : listQ.error ? (
          <ErrorState error={listQ.error} onRetry={() => listQ.refetch()} />
        ) : items.length === 0 ? (
          <EmptyState
            title={status === "active" ? "暂无文件" : "回收站是空的"}
            hint={status === "active" ? "点右上角「上传文件」，传一份合同或产品资料试试（大文件自动分片）。" : "移入回收站的文件会出现在这里，可恢复或彻底删除。"}
          />
        ) : (
          <Table<FileItem>
            columns={[
              { key: "name", label: "文件名", render: (f) => <span className="cell-primary">{f.name}</span> },
              { key: "size", label: "大小", render: (f) => fmtSize(f.size) },
              { key: "ownerName", label: "上传人", render: (f) => f.ownerName || "—" },
              { key: "createdAt", label: "上传时间", render: (f) => fmtTime(f.createdAt) },
              {
                key: "status",
                label: "状态",
                render: (f) => (
                  <Badge tone={f.status === "recycled" ? "amber" : "green"} dot>
                    {f.status === "recycled" ? "回收站" : "正常"}
                    {f.legalHold ? " · 合规保留" : ""}
                  </Badge>
                ),
              },
              {
                key: "actions",
                label: "操作",
                render: (f) => (
                  <span style={{ display: "inline-flex", gap: 8, flexWrap: "wrap" }}>
                    {f.status === "active" && (
                      <a
                        href={`/api/files/${encodeURIComponent(f.id)}/raw`}
                        style={{ textDecoration: "none" }}
                      >
                        <button className="btn btn-ghost" type="button">下载</button>
                      </a>
                    )}
                    {f.status === "active" && (
                      <button className="btn btn-ghost" disabled={busyId === f.id} onClick={() => void recycle(f)}>
                        移入回收站
                      </button>
                    )}
                    {f.status === "recycled" && (
                      <>
                        <button className="btn btn-ghost" disabled={busyId === f.id} onClick={() => void restore(f)}>
                          恢复
                        </button>
                        <button className="btn btn-ghost" disabled={busyId === f.id} onClick={() => void purge(f)}>
                          彻底删除
                        </button>
                      </>
                    )}
                  </span>
                ),
              },
            ]}
            rows={items}
            serverPagination={{ total, page, pageSize: 20, onPageChange: setPage }}
            selectedRowId={route.query.get("id") || undefined}
          />
        )}
      </Card>
      <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>
        删除分两步：先移入回收站，再彻底删除；合规保留期的文件不能删除。后端没有重命名接口，本页不提供改名；大于 8MB 的文件自动走分片上传。
      </p>
      <AccordionSection title="文件高级功能" summary="分片上传 · 版本 · 分享 · 打包 · 审计" hideCardHead><FilesDeep /></AccordionSection>
    </div>
  );
}
