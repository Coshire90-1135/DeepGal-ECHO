/**
 * v1.1.0：定时通知服务层公共出口。
 * v1.2.0：导出通知 2.0 的运行时/配置/记录清理/规划能力；新增「通知中心」导航。
 *
 * 消费方式（界面层按需 import，别整包 * 引入——保持 tree-shaking 与依赖方向清晰）：
 * - 调度入口：initNotifyScheduler（App 挂载时调一次）
 * - 页面状态：useNotifyUi + openCenter/openForSkill/openRecord/closePage/closeCenter
 * - 数据读写：records.*（getRecord/listRecords/appendTurn/markOpened/markClosed/
 *   deleteRecord/cleanupExpired/unreadCount/countRecords）
 * - 主动触发：runSkill（调试/试跑用）/ sendFollowup（通知页回复）
 * - 配置：useNotifyConfig + setSkillConfig/setNotifyModel/setNotifyBehavior/ensureLoaded
 * - 平台状态：notifyRuntime（权限/精确闹钟/能力/投递）
 */
export {
  NOTIFY_SKILL_IDS,
  isBuiltinSkillId,
  CUSTOM_SKILL_PREFIX,
  CUSTOM_SKILL_MAX,
  type SkillId,
  type CustomSkill,
  type NotifyRecord,
  type NotifyTurn,
  type NotifySearchHit,
  type NotifySearchMeta,
  type SkillContext,
  type SkillContextFlags,
  type RunSkillOptions,
} from './types.js'
export {
  useNotifyConfig,
  setSkillConfig,
  setNotifyModel,
  setNotifyBehavior,
  upsertCustomSkill,
  removeCustomSkill,
  newCustomSkill,
  ensureLoaded,
  replaceNotifyConfig,
  resetNotifyConfig,
  defaultNotifyConfig,
  NOTIFY_CONFIG_KEY,
  RETENTION_DAY_OPTIONS,
  PREGEN_LEAD_OPTIONS,
  type SkillConfig,
  type NotifyModelConfig,
  type NotifyBehaviorConfig,
  type NotifyConfigDoc,
} from './config.js'
export {
  NOTIFY_SKILLS,
  NOTIFY_OUTPUT_RULES,
  NOTIFY_ROLE_BIRTHDAY_NOTE,
  PLACEHOLDER_BODY,
  notifyOutputRulesFor,
  skillTitleOf,
  customSkillTitleOf,
  customTaskPromptFor,
  CUSTOM_SKILL_TITLE_FALLBACK,
  type SkillDef,
} from './skills.js'
export { buildNotifySystemPrompt, type NotifyPromptOptions } from './prompt.js'
export { resolveNotifyProvider, notifyModelName, describeNotifyModel } from './model.js'
export {
  recordIdFor,
  localDateKey,
  upsertRecord,
  getRecord,
  listRecords,
  appendTurn,
  markClosed,
  markOpened,
  unreadCount,
  deleteRecord,
  deleteRecords,
  patchRecord,
  markDelivered,
  markAllClosed,
  cleanupExpired,
  countRecords,
} from './records.js'
export {
  notifyRuntime,
  isRealNative,
  ensureChannels,
  mockModelReply,
  mockSearchHits,
  NOTIFY_CHANNEL_ID,
  NOTIFY_GUARD_CHANNEL_ID,
  type NotifyRuntime,
  type NotifyCapabilities,
  type NotifyPermission,
  type ExactAlarmLevel,
  type NotifyPlan,
  type TapEvent,
  type PendingPlan,
} from './runtime.js'
export { notifyNow, notifyNowDate, notifyTodayKey, dateKeyOf } from './clock.js'
export {
  minutesOf,
  nextDailyOccurrence,
  nextBirthdayOccurrence,
  nextBuiltinOccurrence,
  nextOccurrenceFor,
  plannedTargets,
  contextFlagsFor,
  shouldPreGenerate,
  todayOccurrence,
  dateKeyOfDate,
  type Occurrence,
  type PlannedTarget,
} from './planner.js'
export {
  isNativePlatform,
  notifyIdFor,
  runSkill,
  sendFollowup,
  splitSentences,
  NOTIFY_PLACEHOLDER_CHANNEL_ID,
  type RunSkillOutcome,
  type FollowupOutcome,
} from './pipeline.js'
export {
  initNotifyScheduler,
  checkAndRun,
  rescheduleAll,
  reconcileNotify,
  syncNativePlans,
  getNotifyPermissionState,
  checkExactAlarmState,
  openExactAlarmSettings,
  type ExactAlarmState,
  type InitNotifySchedulerResult,
  type ReconcileResult,
} from './scheduler.js'
export {
  useNotifyUi,
  openCenter,
  closeCenter,
  openForSkill,
  openRecord,
  closePage,
} from './notifyUi.js'
