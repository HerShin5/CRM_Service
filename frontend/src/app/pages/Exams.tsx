/**
 * 在线考试：考试列表 + 新建 / 编辑（须勾选题库题目）+ 详情（题目与最新作答）+ 成绩 + 发布 / 关闭 / 删除；
 * 题库：新建 / 编辑 / 删除题目。
 * 考试来自 GET /api/exams，题库来自 GET /api/exam-questions，
 * 详情 GET /api/exams/:id/detail，成绩 GET /api/exams/:id/results（routes/knowledge-exams.ts）。
 * 编辑考试走 PATCH /api/exams/:id（已有作答记录的考试后端 409 拒绝修改）；
 * 题目走 POST /api/exam-questions、PATCH /api/exam-questions/:id、DELETE /api/exam-questions/:id。
 */
import { useMemo, useState } from "react";
import { apiClient } from "../api";
import { invalidateQueries, useQuery } from "../store";
import { Badge, Button, Card, EmptyState, ErrorState, Input, Modal, Select, Spinner, Table } from "../components/ui";
import { confirmDialog } from "../components/Confirm";

interface Exam {
  id: string;
  title: string;
  category: string;
  status: "published" | "draft" | "scheduled" | "closed";
  passRate: number;
  questionCount: number;
  durationMinutes?: number;
  passScore?: number;
  targetRole?: string;
  startAt?: string;
  endAt?: string;
  updatedAt?: string;
}

interface ExamQuestion {
  id: string;
  type?: string;
  stem?: string;
  question?: string;
  title?: string;
  category?: string;
  options?: string[];
  answerIndex?: number;
  answerIndexes?: number[];
  questionType?: "single" | "multiple";
  tags?: string[];
  explanation?: string;
  difficulty?: "easy" | "medium" | "hard";
}

interface ExamForm {
  title: string;
  category: string;
  duration: string;
  passScore: string;
  targetRole: "all" | "sales" | "manager";
}

const EMPTY_EXAM_FORM: ExamForm = {
  title: "",
  category: "销售技能",
  duration: "20",
  passScore: "80",
  targetRole: "sales",
};

interface QuestionForm {
  stem: string;
  category: string;
  questionType: "single" | "multiple";
  optionsText: string;
  correctText: string;
  explanation: string;
  difficulty: "easy" | "medium" | "hard";
}

const EMPTY_QUESTION_FORM: QuestionForm = {
  stem: "",
  category: "产品知识",
  questionType: "single",
  optionsText: "",
  correctText: "1",
  explanation: "",
  difficulty: "medium",
};

interface ExamDetail {
  exam: Exam;
  questions: ExamQuestion[];
  latestAttempt?: { id: string; status?: string; score?: number } | null;
  canReview?: boolean;
}

interface ExamAssignment {
  id: string;
  userId?: string;
  userName?: string;
  attempts?: { id: string; status?: string; score?: number }[];
}

const STATUS_LABEL: Record<Exam["status"], string> = {
  published: "已发布",
  draft: "草稿",
  scheduled: "待开始",
  closed: "已关闭",
};
const STATUS_TONE: Record<Exam["status"], "green" | "muted" | "amber" | "rose"> = {
  published: "green",
  draft: "muted",
  scheduled: "amber",
  closed: "rose",
};

function questionText(q: ExamQuestion): string {
  return q.stem || q.question || q.title || q.id;
}

export function Exams() {
  const [keyword, setKeyword] = useState("");
  const [showCreate, setShowCreate] = useState(false);
  const [editing, setEditing] = useState<Exam | null>(null);
  const [examForm, setExamForm] = useState<ExamForm>(EMPTY_EXAM_FORM);
  const [selectedQuestions, setSelectedQuestions] = useState<string[]>([]);
  const [examSaving, setExamSaving] = useState(false);
  const [showQuestionForm, setShowQuestionForm] = useState(false);
  const [editingQuestion, setEditingQuestion] = useState<ExamQuestion | null>(null);
  const [questionForm, setQuestionForm] = useState<QuestionForm>(EMPTY_QUESTION_FORM);
  const [questionSaving, setQuestionSaving] = useState(false);
  const [detailId, setDetailId] = useState("");
  const [busyId, setBusyId] = useState("");
  const [formError, setFormError] = useState("");
  const [formMsg, setFormMsg] = useState("");
  const [taking, setTaking] = useState<{ exam: Exam; attemptId: string; questions: ExamQuestion[] } | null>(null);
  const [answers, setAnswers] = useState<Record<string, number[]>>({});
  const [takingBusy, setTakingBusy] = useState(false);
  const q = useQuery("exams", () =>
    apiClient<{ exams: Exam[]; canManage: boolean }>("/api/exams"),
  );
  const questionsQ = useQuery("exam-questions", () =>
    apiClient<{ questions: ExamQuestion[] }>("/api/exam-questions"),
  );
  const detailQ = useQuery(
    detailId ? `exam-detail-${detailId}` : "exam-detail-none",
    () =>
      detailId
        ? apiClient<ExamDetail>(`/api/exams/${encodeURIComponent(detailId)}/detail`)
        : Promise.resolve({ exam: null as unknown as Exam, questions: [] }),
  );
  const resultsQ = useQuery(
    detailId ? `exam-results-${detailId}` : "exam-results-none",
    () =>
      detailId
        ? apiClient<{ exam: Exam; assignments: ExamAssignment[] }>(
            `/api/exams/${encodeURIComponent(detailId)}/results`,
          )
        : Promise.resolve({ exam: null as unknown as Exam, assignments: [] }),
  );
  const rows = useMemo(() => {
    const list = q.data?.exams ?? [];
    const kw = keyword.trim().toLowerCase();
    if (!kw) return list;
    return list.filter((e) =>
      [e.title, e.category].some((v) => (v || "").toLowerCase().includes(kw)),
    );
  }, [q.data, keyword]);
  const questions = questionsQ.data?.questions ?? [];
  const canManage = q.data?.canManage ?? false;

  async function refresh() {
    invalidateQueries("exams");
    invalidateQueries("exam-questions");
    await Promise.all([q.refetch(), questionsQ.refetch()]);
  }

  function toggleQuestion(id: string) {
    setSelectedQuestions((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  function openCreate() {
    setExamForm(EMPTY_EXAM_FORM);
    setSelectedQuestions([]);
    setFormError("");
    setFormMsg("");
    setShowCreate(true);
  }

  // 编辑考试：先拉详情取当前题目 id，再预填表单（后端 PATCH 要求 questionIds 全量）。
  async function openEdit(e: Exam) {
    setFormError("");
    setFormMsg("");
    setBusyId(e.id);
    try {
      const detail = await apiClient<ExamDetail>(`/api/exams/${encodeURIComponent(e.id)}/detail`);
      setExamForm({
        title: e.title,
        category: e.category,
        duration: String(e.durationMinutes ?? 20),
        passScore: String(e.passScore ?? 80),
        targetRole: (e.targetRole as ExamForm["targetRole"]) || "sales",
      });
      setSelectedQuestions((detail.questions || []).map((t) => t.id));
      setEditing(e);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "加载考试详情失败");
    } finally {
      setBusyId("");
    }
  }

  function closeExamForm() {
    setShowCreate(false);
    setEditing(null);
    setExamForm(EMPTY_EXAM_FORM);
    setSelectedQuestions([]);
  }

  async function saveExam() {
    if (!examForm.title.trim() || !examForm.category.trim()) {
      setFormError("请填写考试标题和分类");
      return;
    }
    if (selectedQuestions.length === 0) {
      setFormError("请至少选择 1 道题目");
      return;
    }
    setFormError("");
    setFormMsg("");
    setExamSaving(true);
    try {
      const body = {
        title: examForm.title.trim(),
        category: examForm.category.trim(),
        questionIds: selectedQuestions,
        durationMinutes: Number(examForm.duration) || 20,
        passScore: Number(examForm.passScore) || 80,
        targetRole: examForm.targetRole,
      };
      if (showCreate) {
        await apiClient("/api/exams", { method: "POST", body: JSON.stringify(body) });
        setFormMsg("考试已创建（草稿）");
      } else if (editing) {
        await apiClient(`/api/exams/${encodeURIComponent(editing.id)}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        setFormMsg("考试已更新");
      }
      closeExamForm();
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setExamSaving(false);
    }
  }

  function openQuestionCreate() {
    setQuestionForm(EMPTY_QUESTION_FORM);
    setFormError("");
    setFormMsg("");
    setEditingQuestion(null);
    setShowQuestionForm(true);
  }

  function openQuestionEdit(t: ExamQuestion) {
    const correct = (t.answerIndexes?.length ? t.answerIndexes : [t.answerIndex ?? 0])
      .map((i) => i + 1)
      .join("，");
    setQuestionForm({
      stem: questionText(t),
      category: t.category || "产品知识",
      questionType: t.questionType || (correct.includes("，") ? "multiple" : "single"),
      optionsText: (t.options || []).join("\n"),
      correctText: correct || "1",
      explanation: t.explanation || "",
      difficulty: t.difficulty || "medium",
    });
    setFormError("");
    setFormMsg("");
    setEditingQuestion(t);
    setShowQuestionForm(true);
  }

  function closeQuestionForm() {
    setShowQuestionForm(false);
    setEditingQuestion(null);
    setQuestionForm(EMPTY_QUESTION_FORM);
  }

  // 题目保存：后端 PATCH 要求完整 examQuestionSchema，所以新建 / 编辑都发全量字段。
  async function saveQuestion() {
    const options = questionForm.optionsText.split("\n").map((s) => s.trim()).filter(Boolean);
    if (!questionForm.stem.trim()) {
      setFormError("请填写题干");
      return;
    }
    if (options.length < 2 || options.length > 6) {
      setFormError("选项至少 2 个、最多 6 个，每行一个");
      return;
    }
    const correct = questionForm.correctText
      .split(/[,，]/)
      .map((s) => Number(s.trim()) - 1)
      .filter((n) => Number.isInteger(n));
    if (
      correct.length === 0 ||
      correct.some((n) => n < 0 || n >= options.length) ||
      (questionForm.questionType === "single" && correct.length !== 1)
    ) {
      setFormError(
        questionForm.questionType === "single"
          ? "单选题请填写 1 个正确选项序号（从 1 开始）"
          : "多选题请填写正确选项序号，用逗号分隔（从 1 开始）",
      );
      return;
    }
    setFormError("");
    setFormMsg("");
    setQuestionSaving(true);
    try {
      const body = {
        stem: questionForm.stem.trim(),
        category: questionForm.category.trim() || "产品知识",
        options,
        questionType: questionForm.questionType,
        ...(questionForm.questionType === "single"
          ? { answerIndex: correct[0] }
          : { answerIndexes: [...new Set(correct)].sort((a, b) => a - b) }),
        tags: [],
        explanation: questionForm.explanation.trim() || "请在题库维护中补充解析。",
        difficulty: questionForm.difficulty,
      };
      if (editingQuestion) {
        await apiClient(`/api/exam-questions/${encodeURIComponent(editingQuestion.id)}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        });
        setFormMsg("题目已更新");
      } else {
        await apiClient("/api/exam-questions", { method: "POST", body: JSON.stringify(body) });
        setFormMsg("题目已添加到题库");
      }
      closeQuestionForm();
      invalidateQueries("exam-questions");
      await questionsQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "保存失败");
    } finally {
      setQuestionSaving(false);
    }
  }

  async function removeQuestion(t: ExamQuestion) {
    if (!await confirmDialog(`确定删除题目「${questionText(t).slice(0, 40)}」吗？已组进考试的题目会同步从试卷中移除。`, { danger: true })) return;
    setBusyId(t.id);
    setFormError("");
    setFormMsg("");
    try {
      await apiClient(`/api/exam-questions/${encodeURIComponent(t.id)}`, { method: "DELETE" });
      setFormMsg("题目已删除");
      invalidateQueries("exam-questions");
      await questionsQ.refetch();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "删除失败");
    } finally {
      setBusyId("");
    }
  }

  async function examAction(e: Exam, action: "publish" | "close" | "delete") {
    const id = e.id;
    if (action === "delete" && !await confirmDialog(`确定删除考试「${e.title}」吗？已有作答记录的考试无法删除（后端会拒绝），删除后无法恢复。`, { danger: true })) return;
    setBusyId(id);
    setFormError("");
    setFormMsg("");
    try {
      if (action === "delete") {
        await apiClient(`/api/exams/${encodeURIComponent(id)}`, { method: "DELETE" });
        setFormMsg("考试已删除");
      } else {
        await apiClient(`/api/exams/${encodeURIComponent(id)}/${action}`, {
          method: "PATCH",
          body: JSON.stringify({}),
        });
        setFormMsg(action === "publish" ? "考试已发布" : "考试已关闭");
      }
      if (detailId === id) setDetailId("");
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "操作失败");
    } finally {
      setBusyId("");
    }
  }

  async function startExam(e: Exam) {
    setBusyId(e.id); setFormError(""); setFormMsg("");
    try {
      const r = await apiClient<{ attempt: { id: string; answers?: Record<string, number | number[]> }; questions: ExamQuestion[] }>(
        `/api/exams/${encodeURIComponent(e.id)}/start`, { method: "POST", body: "{}" });
      const saved: Record<string, number[]> = {};
      for (const [k, v] of Object.entries(r.attempt.answers || {})) saved[k] = Array.isArray(v) ? v : [v];
      setAnswers(saved);
      setTaking({ exam: e, attemptId: r.attempt.id, questions: r.questions || [] });
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "开始答题失败");
    } finally { setBusyId(""); }
  }

  async function submitExam() {
    if (!taking) return;
    const unanswered = taking.questions.filter((qq) => !(answers[qq.id]?.length));
    if (unanswered.length && !await confirmDialog(`还有 ${unanswered.length} 道题没答，确定交卷吗？`)) return;
    setTakingBusy(true); setFormError("");
    try {
      const payload: Record<string, number | number[]> = {};
      for (const qq of taking.questions) {
        const picked = answers[qq.id] || [];
        payload[qq.id] = qq.questionType === "multiple" ? picked : (picked[0] ?? -1);
        if (payload[qq.id] === -1) delete payload[qq.id];
      }
      const r = await apiClient<{ attempt: { score: number; passed: boolean; correctCount: number; totalQuestions: number } }>(
        `/api/exam-attempts/${encodeURIComponent(taking.attemptId)}/submit`,
        { method: "POST", body: JSON.stringify({ answers: payload }) });
      setFormMsg(`已交卷：${r.attempt.score} 分（答对 ${r.attempt.correctCount}/${r.attempt.totalQuestions}），${r.attempt.passed ? "已通过" : "未通过"}`);
      setTaking(null);
      await refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "交卷失败");
    } finally { setTakingBusy(false); }
  }

  return (
    <div className="page-grid">
      <div className="page-head">
        <div>
          <h1>在线考试</h1>
          <p>{q.data ? `${rows.length} 场考试` : "加载中"} · 题库出题、发布考试、查看成绩</p>
        </div>
        <div style={{ display: "flex", gap: 8 }}>
          <Button variant="subtle" onClick={() => refresh()}>
            刷新
          </Button>
          <Button magnetic onClick={openCreate} disabled={!canManage}>
            新建考试
          </Button>
        </div>
      </div>

      {formError && <ErrorState error={new Error(formError)} />}
      {formMsg && (
        <Card>
          <span>{formMsg}</span>
        </Card>
      )}

      <div className="toolbar">
        <Input placeholder="搜索考试标题、分类…" value={keyword} onChange={(e) => setKeyword(e.target.value)} style={{ width: 280 }} />
      </div>

      <Card>
        {q.loading ? (
          <Spinner />
        ) : q.error ? (
          <ErrorState error={q.error} onRetry={() => q.refetch()} />
        ) : rows.length === 0 ? (
          <EmptyState title="没有考试" hint="点右上角“新建考试”，从题库组一套卷子。" />
        ) : (
          <Table<Exam>
            columns={[
              { key: "title", label: "考试", render: (e) => <span className="cell-primary">{e.title}</span> },
              { key: "category", label: "分类", render: (e) => e.category },
              {
                key: "status",
                label: "状态",
                render: (e) => <Badge tone={STATUS_TONE[e.status]} dot>{STATUS_LABEL[e.status] || e.status}</Badge>,
              },
              { key: "questionCount", label: "题目", render: (e) => `${e.questionCount} 道` },
              { key: "durationMinutes", label: "时长", render: (e) => (e.durationMinutes ? `${e.durationMinutes} 分钟` : "—") },
              { key: "passScore", label: "及格分", render: (e) => (e.passScore !== undefined ? String(e.passScore) : "—") },
              { key: "passRate", label: "通过率", render: (e) => `${Math.round((e.passRate || 0) <= 1 ? (e.passRate || 0) * 100 : e.passRate)}%` },
              {
                key: "action",
                label: "操作",
                render: (e) => (
                  <span style={{ display: "flex", gap: 8 }}>
                    <Button variant="subtle" onClick={() => setDetailId(detailId === e.id ? "" : e.id)}>
                      {detailId === e.id ? "收起" : "详情"}
                    </Button>
                    {canManage && e.status === "draft" && (
                      <Button variant="subtle" disabled={busyId === e.id} onClick={() => openEdit(e)}>
                        编辑
                      </Button>
                    )}
                    {canManage && e.status === "draft" && (
                      <Button magnetic disabled={busyId === e.id} onClick={() => examAction(e, "publish")}>
                        发布
                      </Button>
                    )}
                    {e.status === "published" && (
                      <Button magnetic disabled={busyId === e.id} onClick={() => startExam(e)}>开始答题</Button>
                    )}
                    {e.status !== "published" && (
                      <span style={{ color: "var(--muted)", fontSize: 12 }}>{e.status === "draft" ? "发布后才能答题" : e.status === "closed" ? "已关闭，不能答题" : "未开始"}</span>
                    )}
                    {canManage && e.status === "published" && (
                      <Button variant="subtle" disabled={busyId === e.id} onClick={() => examAction(e, "close")}>
                        关闭
                      </Button>
                    )}
                    {canManage && (
                      <Button variant="danger" disabled={busyId === e.id} onClick={() => examAction(e, "delete")}>
                        删除
                      </Button>
                    )}
                  </span>
                ),
              },
            ]}
            rows={rows}
          />
        )}
      </Card>

      <Card
        title={`题库（${questions.length} 道）`}
        extra={
          canManage ? (
            <Button magnetic onClick={openQuestionCreate}>新建题目</Button>
          ) : undefined
        }
      >
        {questionsQ.loading ? (
          <Spinner />
        ) : questionsQ.error ? (
          <ErrorState error={questionsQ.error} onRetry={() => questionsQ.refetch()} />
        ) : questions.length === 0 ? (
          <EmptyState title="题库为空" hint={canManage ? "点右上角“新建题目”，先加一道题。" : "暂无题目，请联系培训管理员添加。"} />
        ) : (
          <Table<ExamQuestion>
            columns={[
              { key: "stem", label: "题干", render: (t) => <span className="cell-primary">{questionText(t)}</span> },
              { key: "category", label: "分类", render: (t) => t.category || "—" },
              {
                key: "type",
                label: "题型",
                render: (t) => {
                  const multi = t.questionType === "multiple" || (t.answerIndexes?.length ?? 0) > 1;
                  return multi ? "多选" : "单选";
                },
              },
              {
                key: "difficulty",
                label: "难度",
                render: (t) => (t.difficulty === "easy" ? "简单" : t.difficulty === "hard" ? "困难" : "中等"),
              },
              {
                key: "action",
                label: "操作",
                render: (t) =>
                  canManage ? (
                    <span style={{ display: "flex", gap: 8 }}>
                      <Button variant="subtle" disabled={busyId === t.id} onClick={() => openQuestionEdit(t)}>
                        编辑
                      </Button>
                      <Button variant="danger" disabled={busyId === t.id} onClick={() => removeQuestion(t)}>
                        删除
                      </Button>
                    </span>
                  ) : (
                    "—"
                  ),
              },
            ]}
            rows={questions}
          />
        )}
      </Card>

      {detailId && detailQ.data?.exam && (
        <Card title={`考试详情：${detailQ.data.exam.title}`}>
          {detailQ.loading ? (
            <Spinner />
          ) : detailQ.error ? (
            <ErrorState error={detailQ.error} onRetry={() => detailQ.refetch()} />
          ) : (
            <div style={{ display: "grid", gap: 12 }}>
              <p style={{ margin: 0, fontSize: 13, color: "var(--muted)" }}>
                {detailQ.data.questions.length} 道题
                {detailQ.data.latestAttempt
                  ? ` · 我的最新作答：${detailQ.data.latestAttempt.status || ""}${detailQ.data.latestAttempt.score !== undefined ? `，${detailQ.data.latestAttempt.score} 分` : ""}`
                  : " · 暂无我的作答"}
              </p>
              <ol style={{ margin: 0, paddingLeft: 20, fontSize: 13 }}>
                {detailQ.data.questions.map((t) => (
                  <li key={t.id} style={{ marginBottom: 4 }}>
                    {questionText(t)}
                  </li>
                ))}
              </ol>
              <div>
                <h4 style={{ margin: "8px 0" }}>成绩</h4>
                {resultsQ.loading ? (
                  <Spinner />
                ) : resultsQ.error ? (
                  <ErrorState error={resultsQ.error} onRetry={() => resultsQ.refetch()} />
                ) : (resultsQ.data?.assignments ?? []).length === 0 ? (
                  <p style={{ color: "var(--muted)", fontSize: 13 }}>暂无考生作答记录</p>
                ) : (
                  <Table<ExamAssignment>
                    columns={[
                      { key: "userName", label: "考生", render: (a) => a.userName || a.userId || "—" },
                      { key: "attempts", label: "作答次数", render: (a) => String((a.attempts || []).length) },
                      {
                        key: "score",
                        label: "最新成绩",
                        render: (a) => {
                          const last = (a.attempts || [])[(a.attempts || []).length - 1];
                          return last?.score !== undefined ? `${last.score} 分` : last?.status || "—";
                        },
                      },
                    ]}
                    rows={(resultsQ.data?.assignments ?? []).map((a, i) => ({ ...a, id: a.id || `assign-${i}` }))}
                  />
                )}
              </div>
            </div>
          )}
        </Card>
      )}

      {taking && (
          <Modal title={`答题：${taking.exam.title}`} onClose={() => setTaking(null)}>
            <div style={{ display: "grid", gap: 16, maxHeight: "70vh", overflowY: "auto" }}>
              {taking.questions.length === 0 && <p style={{ margin: 0 }}>这场考试暂无题目。</p>}
              {taking.questions.map((qq, qi) => (
                <div key={qq.id} style={{ display: "grid", gap: 8 }}>
                  <strong style={{ fontSize: 14 }}>{qi + 1}. {questionText(qq)}{qq.questionType === "multiple" ? "（多选）" : ""}</strong>
                  {(qq.options || []).map((opt, oi) => {
                    const picked = (answers[qq.id] || []).includes(oi);
                    return (
                      <label key={oi} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13, cursor: "pointer" }}>
                        <input
                          type={qq.questionType === "multiple" ? "checkbox" : "radio"}
                          name={`q-${qq.id}`}
                          checked={picked}
                          onChange={() => setAnswers((prev) => ({
                            ...prev,
                            [qq.id]: qq.questionType === "multiple"
                              ? (picked ? (prev[qq.id] || []).filter((x) => x !== oi) : [...(prev[qq.id] || []), oi])
                              : [oi],
                          }))}
                        />
                        {String.fromCharCode(65 + oi)}. {opt}
                      </label>
                    );
                  })}
                </div>
              ))}
              {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
              <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
                <Button variant="subtle" onClick={() => setTaking(null)}>稍后再答</Button>
                <Button magnetic onClick={submitExam} disabled={takingBusy}>{takingBusy ? "交卷中…" : "交卷"}</Button>
              </div>
            </div>
          </Modal>
      )}
      {(showCreate || editing) && (
        <Modal title={showCreate ? "新建考试" : `编辑考试：${editing?.title}`} onClose={closeExamForm}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              考试标题 *
              <Input placeholder="如：产品知识月考" value={examForm.title} onChange={(e) => setExamForm({ ...examForm, title: e.target.value })} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              分类 *
              <Input value={examForm.category} onChange={(e) => setExamForm({ ...examForm, category: e.target.value })} />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                时长（分钟）
                <Input value={examForm.duration} onChange={(e) => setExamForm({ ...examForm, duration: e.target.value })} style={{ width: 120 }} inputMode="numeric" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                及格分
                <Input value={examForm.passScore} onChange={(e) => setExamForm({ ...examForm, passScore: e.target.value })} style={{ width: 120 }} inputMode="numeric" />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                参加角色
                <Select value={examForm.targetRole} onChange={(e) => setExamForm({ ...examForm, targetRole: e.target.value as ExamForm["targetRole"] })} style={{ width: 160 }}>
                  <option value="sales">业务员</option>
                  <option value="manager">销售主管</option>
                  <option value="all">全部成员</option>
                </Select>
              </label>
            </div>
            <div>
              <h4 style={{ margin: "0 0 8px" }}>选择题目（{selectedQuestions.length} 道已选）</h4>
              {questionsQ.loading ? (
                <Spinner />
              ) : questionsQ.error ? (
                <ErrorState error={questionsQ.error} onRetry={() => questionsQ.refetch()} />
              ) : questions.length === 0 ? (
                <EmptyState title="题库为空" hint="请先在题库中添加题目。" />
              ) : (
                <div style={{ display: "grid", gap: 6, maxHeight: 240, overflow: "auto" }}>
                  {questions.map((t) => (
                    <label key={t.id} style={{ display: "flex", gap: 8, alignItems: "center", fontSize: 13 }}>
                      <input type="checkbox" checked={selectedQuestions.includes(t.id)} onChange={() => toggleQuestion(t.id)} />
                      <span>{questionText(t)}</span>
                      <span style={{ color: "var(--muted)" }}>
                        {t.type || ""} {t.category || ""}
                      </span>
                    </label>
                  ))}
                </div>
              )}
            </div>
            {editing && (
              <p style={{ margin: 0, fontSize: 12, color: "var(--muted)" }}>
                已有作答记录的考试后端会拒绝修改（409），请新建一场考试。
              </p>
            )}
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={closeExamForm}>取消</Button>
              <Button onClick={saveExam} disabled={examSaving || !examForm.title.trim() || selectedQuestions.length === 0}>
                {examSaving ? "保存中…" : showCreate ? "创建考试" : "保存"}
              </Button>
            </div>
          </div>
        </Modal>
      )}

      {showQuestionForm && (
        <Modal title={editingQuestion ? "编辑题目" : "新建题目"} onClose={closeQuestionForm}>
          <div style={{ display: "grid", gap: 12 }}>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              题干 *
              <textarea
                className="input"
                rows={2}
                placeholder="例如：以下哪项是越野车改装件的核心卖点？"
                value={questionForm.stem}
                onChange={(e) => setQuestionForm({ ...questionForm, stem: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                分类
                <Input value={questionForm.category} onChange={(e) => setQuestionForm({ ...questionForm, category: e.target.value })} style={{ width: 160 }} />
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                题型
                <Select value={questionForm.questionType} onChange={(e) => setQuestionForm({ ...questionForm, questionType: e.target.value as QuestionForm["questionType"] })} style={{ width: 120 }}>
                  <option value="single">单选</option>
                  <option value="multiple">多选</option>
                </Select>
              </label>
              <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
                难度
                <Select value={questionForm.difficulty} onChange={(e) => setQuestionForm({ ...questionForm, difficulty: e.target.value as QuestionForm["difficulty"] })} style={{ width: 120 }}>
                  <option value="easy">简单</option>
                  <option value="medium">中等</option>
                  <option value="hard">困难</option>
                </Select>
              </label>
            </div>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              选项（每行一个，2-6 个）*
              <textarea
                className="input"
                rows={4}
                placeholder={"选项 A\n选项 B\n选项 C\n选项 D"}
                value={questionForm.optionsText}
                onChange={(e) => setQuestionForm({ ...questionForm, optionsText: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              {questionForm.questionType === "single" ? "正确选项序号（从 1 开始）*" : "正确选项序号（多选用逗号分隔，从 1 开始）*"}
              <Input value={questionForm.correctText} onChange={(e) => setQuestionForm({ ...questionForm, correctText: e.target.value })} placeholder={questionForm.questionType === "single" ? "例如：2" : "例如：1，3"} />
            </label>
            <label style={{ display: "grid", gap: 4, fontSize: 13 }}>
              解析
              <textarea
                className="input"
                rows={2}
                placeholder="为什么选这个答案…"
                value={questionForm.explanation}
                onChange={(e) => setQuestionForm({ ...questionForm, explanation: e.target.value })}
                style={{ width: "100%" }}
              />
            </label>
            {formError && <p style={{ margin: 0, color: "var(--rose)", fontSize: 13 }}>{formError}</p>}
            <div style={{ display: "flex", gap: 8, justifyContent: "flex-end" }}>
              <Button onClick={closeQuestionForm}>取消</Button>
              <Button onClick={saveQuestion} disabled={questionSaving}>{questionSaving ? "保存中…" : "保存"}</Button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  );
}
