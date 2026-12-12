/**
 * 小工具：在线翻译（含历史）+ 今日参考汇率。
 * 翻译走 POST /api/translation/translate，历史 GET /api/translation/history，
 * 语种列表 GET /api/translation/meta（routes/translation.ts）；
 * 汇率走 GET /api/exchange-rates/today（routes/system.ts，Frankfurter / ECB 参考价）。
 * 说明：运单 OCR 批次没有列表接口，本页不虚构 OCR 记录。
 */
import { useEffect, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Select, Spinner, Table } from "../components/ui";
import { MiscDeep } from "./deep/MiscDeep";
import { shanghaiToday } from "../local-date";
import { PageRelationNotice } from "../components/StatusNotice";

interface TranslationRecord {
  id: string;
  originalText: string;
  translatedText: string;
  sourceLanguage?: string;
  targetLanguage?: string;
  channel?: string;
  createdAt?: string;
}

interface LanguageOption {
  code: string;
  name: string;
}

interface ExchangeRate {
  pair: string;
  value: number;
  decimals: number;
}

interface TodayRates {
  date: string;
  base: string;
  rates: ExchangeRate[];
  source: string;
  fetchedAt?: string;
}

function fmtTime(iso?: string): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("zh-CN", { hour12: false });
}

export function Tools() {
  const [text, setText] = useState("");
  const [targetLang, setTargetLang] = useState("en");
  const [result, setResult] = useState<TranslationRecord | null>(null);
  const [translating, setTranslating] = useState(false);
  const [formError, setFormError] = useState("");
  const metaQ = useQuery("tools-translation-meta", () =>
    apiClient<{ languages: LanguageOption[]; channels: string[] }>("/api/translation/meta"),
  );
  const historyQ = useQuery("tools-translation-history", () =>
    apiClient<{ records: TranslationRecord[] }>("/api/translation/history?limit=20"),
  );
  const ratesQ = useQuery("tools-exchange-rates", () =>
    apiClient<TodayRates>("/api/exchange-rates/today"),
  );
  const languages = metaQ.data?.languages ?? [];
  const history = historyQ.data?.records ?? [];

  async function translate(sourceOverride?: string, targetOverride?: string) {
    const source = (sourceOverride ?? text).trim();
    if (!source) {
      setFormError("请先输入要翻译的文本");
      return;
    }
    const target = targetOverride ?? targetLang;
    setTranslating(true);
    setFormError("");
    setResult(null);
    try {
      const data = await apiClient<{ translation: TranslationRecord; translated: boolean; reason?: string }>(
        "/api/translation/translate",
        {
          method: "POST",
          body: JSON.stringify({ text: source, targetLanguage: target, channel: "manual" }),
        },
      );
      setResult(data.translation);
      if (!data.translated && data.reason) setFormError(data.reason === "no_model" ? "翻译未开通：还没配置 AI 翻译模型，配好后才能翻译；原文已保留。" : data.reason);
      invalidateQueries("tools-translation-history");
      await historyQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "翻译失败");
    } finally {
      setTranslating(false);
    }
  }

  /** 历史记录“再译一次”：把原文重新发去翻译，结果显示在上方。 */
  async function retranslate(r: TranslationRecord) {
    if (!r.originalText?.trim()) return;
    setText(r.originalText);
    if (r.targetLanguage) setTargetLang(r.targetLanguage);
    await translate(r.originalText, r.targetLanguage || undefined);
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>小工具</h1>
          <p>在线翻译与参考汇率（按汇率日期标注）· 轻量工具合集</p>
        </div>
        <Button
          variant="subtle"
          onClick={() => {
            historyQ.refetch();
            ratesQ.refetch();
          }}
        >
          刷新
        </Button>
      </div>

      <PageRelationNotice links={[{ label: "集成中心", path: "/integration-center" }, { label: "对接中心", path: "/exchange" }]}>
        小工具只放日常轻功能（翻译、汇率）；外部系统连接状态和密钥去「集成中心」，互发消息的对接方去「对接中心」。
      </PageRelationNotice>
      <Card title="在线翻译">
        <div style={{ display: "grid", gap: 12 }}>
          <label>
            原文
            <textarea
              className="input"
              rows={4}
              placeholder="输入要翻译的文本…"
              value={text}
              onChange={(e) => setText(e.target.value)}
              style={{ width: "100%", marginTop: 4 }}
            />
          </label>
          <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <label>
              目标语言
              <Select value={targetLang} onChange={(e) => setTargetLang(e.target.value)} style={{ width: 160, marginTop: 4 }}>
                {languages.length === 0 ? (
                  <>
                    <option value="en">英语</option>
                    <option value="zh">中文</option>
                    <option value="es">西班牙语</option>
                    <option value="ru">俄语</option>
                    <option value="ar">阿拉伯语</option>
                  </>
                ) : (
                  languages.map((l) => (
                    <option key={l.code} value={l.code}>
                      {l.name}
                    </option>
                  ))
                )}
              </Select>
            </label>
            <Button magnetic onClick={() => void translate()} disabled={translating || !text.trim()} style={{ marginTop: 20 }}>
              翻译
            </Button>
          </div>
          {formError && <ErrorState error={new Error(formError)} />}
          {result && (
            <div>
              <p style={{ fontSize: 13, color: "var(--muted)", margin: "0 0 4px" }}>
                {result.sourceLanguage || "自动检测"} → {result.targetLanguage || targetLang}
              </p>
              <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{result.translatedText}</p>
            </div>
          )}
        </div>
      </Card>

      <Card title="翻译历史">
        {historyQ.loading ? (
          <Spinner />
        ) : historyQ.error ? (
          <ErrorState error={historyQ.error} onRetry={() => historyQ.refetch()} />
        ) : history.length === 0 ? (
          <EmptyState title="没有翻译记录" hint="翻译一次后，记录会出现在这里。" />
        ) : (
          <Table<TranslationRecord>
            columns={[
              {
                key: "originalText",
                label: "原文",
                render: (r) => {
                  const t = (r.originalText || "").trim();
                  return t.length > 40 ? `${t.slice(0, 40)}…` : t || "—";
                },
              },
              {
                key: "translatedText",
                label: "译文",
                render: (r) => {
                  const t = (r.translatedText || "").trim();
                  return t.length > 40 ? `${t.slice(0, 40)}…` : t || "—";
                },
              },
              {
                key: "lang",
                label: "语种",
                render: (r) => <Badge tone="muted">{`${r.sourceLanguage || "?"} → ${r.targetLanguage || "?"}`}</Badge>,
              },
              { key: "createdAt", label: "时间", render: (r) => fmtTime(r.createdAt) },
              {
                key: "actions",
                label: "操作",
                render: (r) => (
                  <button className="btn btn-ghost" disabled={translating} onClick={() => void retranslate(r)}>
                    再译一次
                  </button>
                ),
              },
            ]}
            rows={history}
          />
        )}
      </Card>
      <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>
        翻译记录暂不支持删除（后端未提供删除翻译记录的接口）。
      </p>

      <Card title={ratesQ.data ? `参考汇率（${ratesQ.data.date === shanghaiToday() ? "今日" : ratesQ.data.date}）` : "参考汇率"} extra={ratesQ.data ? <Badge tone="muted">{ratesQ.data.source}</Badge> : undefined}>
        {ratesQ.loading ? (
          <Spinner />
        ) : ratesQ.error ? (
          <ErrorState error={ratesQ.error} onRetry={() => ratesQ.refetch()} />
        ) : !ratesQ.data ? (
          <EmptyState title="汇率暂不可用" hint="汇率源不可达时显示此提示，请稍后重试。" />
        ) : (
          <div>
            <p style={{ fontSize: 13, color: "var(--muted)", marginTop: 0 }}>
              基准 {ratesQ.data.base} · 汇率日期 {ratesQ.data.date}
              {ratesQ.data.date !== shanghaiToday() ? "（不是今日汇率，是该日期的参考价）" : "（今日）"}
              {ratesQ.data.fetchedAt ? ` · 获取于 ${fmtTime(ratesQ.data.fetchedAt)}` : ""}
            </p>
            <table className="table">
              <thead>
                <tr>
                  <th>货币对</th>
                  <th>汇率</th>
                </tr>
              </thead>
              <tbody>
                {ratesQ.data.rates.map((r) => (
                  <tr key={r.pair}>
                    <td>{r.pair}</td>
                    <td>{r.value.toFixed(r.decimals)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <MiscDeep />
    </div>
  );
}
