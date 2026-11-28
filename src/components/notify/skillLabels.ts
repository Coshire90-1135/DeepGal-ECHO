import type { TranslationKey } from '../../i18n/index.js'
import type { SkillId } from '../../services/notify/index.js'

/**
 * v1.1.0：通知技能的界面文案（标题/一句话说明），按 skillId 取 i18n key。
 * 服务层 NOTIFY_SKILLS.title 是固定中文（通知栏标题），界面文案统一走 i18n：
 * 设置区卡片、通知页顶栏、历史列表行三处共用这一份映射。
 */
export const SKILL_LABELS: Record<SkillId, { titleKey: TranslationKey; descKey: TranslationKey }> = {
  morningBriefing: {
    titleKey: 'notifySkillTitleMorningBriefing',
    descKey: 'notifySkillDescMorningBriefing',
  },
  goodnight: {
    titleKey: 'notifySkillTitleGoodnight',
    descKey: 'notifySkillDescGoodnight',
  },
  roleBirthday: {
    titleKey: 'notifySkillTitleRoleBirthday',
    descKey: 'notifySkillDescRoleBirthday',
  },
  userBirthday: {
    titleKey: 'notifySkillTitleUserBirthday',
    descKey: 'notifySkillDescUserBirthday',
  },
}
