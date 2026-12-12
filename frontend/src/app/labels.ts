/**
 * 全站人话标签（巡检 C 批）：后端状态/角色代码一律先过这里再上屏，
 * 不把 completed / active / legacy_sales / team 这类英文黑话直接给人看。
 * 未知代码不原样透传，统一显示「其他状态」，原始值只进高级信息折叠区。
 */

export const ROLE_LABEL: Record<string, string> = {
  super_admin: "超级管理员",
  admin: "公司管理员",
  manager: "销售主管",
  sales: "业务员",
  finance: "财务",
  legacy_super_admin: "超级管理员",
  legacy_admin: "公司管理员",
  legacy_manager: "销售主管",
  legacy_sales: "业务员",
  legacy_finance: "财务",
  company_admin: "公司管理员",
  sales_manager: "销售主管",
  sales_rep: "业务员",
  owner: "超级管理员",
};

/** 角色中文名：优先后端给的中文名，其次代码映射，最后「未设置角色」。 */
export function roleLabel(code?: string | null, name?: string | null): string {
  const n = (name || "").trim();
  if (n && !/^[a-z][a-z0-9_]*$/i.test(n)) return n;
  const c = (code || "").trim();
  if (ROLE_LABEL[c]) return ROLE_LABEL[c];
  if (n && ROLE_LABEL[n]) return ROLE_LABEL[n];
  return "未设置角色";
}

export const ROLE_SCOPE_LABEL: Record<string, string> = {
  super_admin: "全部数据（含系统管理）",
  admin: "全公司数据（销售+主管+财务）",
  manager: "本团队销售数据",
  sales: "本人负责的数据",
  finance: "全公司财务数据",
  legacy_admin: "全公司数据（销售+主管+财务）",
  legacy_manager: "本团队销售数据",
  legacy_sales: "本人负责的数据",
  legacy_finance: "全公司财务数据",
};

export function roleScopeLabel(code?: string | null): string {
  return ROLE_SCOPE_LABEL[(code || "").trim()] || "未设置（请到「角色管理」确认该角色的权限范围）";
}

const STATUS_LABEL: Record<string, string> = {
  active: "启用中",
  inactive: "未启用",
  disabled: "已停用",
  enabled: "已启用",
  pending: "待处理",
  pending_review: "待审核",
  awaiting_review: "待审核",
  approved: "已批准",
  rejected: "已驳回",
  completed: "已完成",
  complete: "已完成",
  done: "已完成",
  succeeded: "成功",
  success: "成功",
  failed: "失败",
  error: "出错",
  cancelled: "已取消",
  canceled: "已取消",
  running: "进行中",
  processing: "处理中",
  queued: "排队中",
  scheduled: "已排期",
  paused: "已暂停",
  draft: "草稿",
  published: "已发布",
  archived: "已归档",
  sent: "已发送",
  replied: "已回复",
  opened: "已打开",
  clicked: "已点击",
  verified: "已验证",
  ready: "就绪",
  ok: "正常",
  test: "测试",
  testing: "测试中",
  beta: "试用版",
  trial: "试用中",
  observation: "观察级",
  production: "正式使用",
  stable: "稳定版",
  new: "新建",
  converted: "已转化",
  invalid: "无效",
  synced: "已同步",
  excluded: "已排除",
  bounced: "已退信",
  blocked: "已拦截",
  contactable: "可联系",
  untested: "未测试",
  passed: "通过",
  team: "本团队",
  tenant: "全公司",
  self: "本人",
  own: "本人",
  none: "无权限",
  platform: "平台级",
  legacy_policy: "系统预设",
  legacy_compatibility: "兼容模式",
  mysql_polling: "数据库轮询",
  polling: "轮询",
  manual: "手动",
  auto: "自动",
  pending_approval: "待审批",
  exported: "已导出",
  received: "已收到",
  suspended: "已暂停",
  in_progress: "进行中",
  submitted: "已提交",
  auto_submitted: "超时自动交卷",
  upcoming: "未开始",
  expired: "已过期",
  closed: "已关闭",
  open: "进行中",
  won: "已成交",
  lost: "已丢单",
  high: "高",
  medium: "中",
  low: "低",
  outbound: "出站",
  inbound: "入站",
  both: "双向",
  create_lead: "自动建线索",
  log: "仅记录",
  quote_no_reply: "报价未回复",
  sample_feedback: "样品反馈",
  inactive_customer: "久未跟进",
  high_value_revisit: "高价值回访",
  custom_due: "自定义到期",
  member_create: "新建成员",
  document: "单据",
  customer: "客户",
  lead: "线索",
  deal: "商机",
  order: "订单",
  role: "角色",
  member: "成员",
  organization: "组织",
  permission: "权限",
};

/** 状态人话：中文原样、已知代码映射、未知英文不透传。 */
export function statusLabel(value?: string | null, fallback = "其他状态"): string {
  const v = (value || "").trim();
  if (!v) return fallback;
  if (/[一-鿿]/.test(v)) return v;
  return STATUS_LABEL[v] || STATUS_LABEL[v.toLowerCase()] || fallback;
}

/** 令牌打码：尾巴也不露，只显示已设置。 */
export function maskTokenTail(masked?: string | null): string {
  const v = (masked || "").trim();
  if (!v) return "未设置";
  return "••••••••（已设置，尾号不显示）";
}
