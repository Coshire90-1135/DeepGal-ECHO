/**
 * 可编辑提示词目录（v0.1.13）：监控台「提示词」面板的数据源。
 * 这里只做「默认文本 + 标题」的登记，实际生效值由 promptOverrides.resolvePrompt
 * 决定；内置默认值仍来自协议层/检索层的常量，保证面板里看到的就是真正发出去的那份。
 * v0.2.x：表情/好感度/COMPLIANCE/自检/记忆协议整体改写（更短、示例优先、硬性必写），
 * 这里的 defaultText 自动跟着协议层常量走；hintKey 同步说明新版口径。
 */
import { translate, type TranslationKey } from '../i18n/index.js'
import {
  AFFECTION_PROMPT_TEMPLATE,
  BIRTHDAY_ROLE_TEMPLATE,
  COMPLIANCE_PROMPT,
  DEFAULT_PERSONA_FALLBACK,
  DEFAULT_SYSTEM_PROMPT,
  EMOTION_PROMPT_RULES,
  EMOTION_PROMPT_TAIL,
  FORMAT_REMINDER,
  FORMAT_REMINDER_NO_AFFECTION,
  GREETING_BLOCK_TEMPLATE,
  MEMORY_REMINDER,
  SPRITE_SELF_NOTE_TEMPLATE,
  USER_NAME_BLOCK_TEMPLATE,
} from './gal/protocol.js'
import { MEMORY_PROTOCOL_PROMPT } from './gal/memory.js'
import { GAL_IMAGE_PROTOCOL_PROMPT } from './gal/protocol.js'
import { GAL_IMAGE_TOOL_PROMPT } from './gal/imageTool.js'
import { SEARCH_PROXY_NO_DATE, SEARCH_PROXY_TEMPLATE } from './websearch.js'
import { toPromptTemplate, type PromptKey } from './promptOverrides.js'

export type PromptGroup = 'identity' | 'performance' | 'context'

export type PromptCatalogEntry = {
  key: PromptKey
  group: PromptGroup
  titleKey: TranslationKey
  /** 可选的补充说明（键表自动追加、占位符含义等） */
  hintKey?: TranslationKey
  /** 内置默认文本；{{占位符}} 会由各调用点填真实值 */
  defaultText: string
}

/**
 * 目录顺序即面板展示顺序：先身份/人设，再演出协议，最后时间与检索。
 * currentTime / search 的默认文本取自 i18n（跟随界面语言），所以必须每次重建。
 */
export const buildPromptCatalog = (): PromptCatalogEntry[] => {
  const tt = (key: TranslationKey): string => translate(key)
  return [
    {
      key: 'defaultIdentity',
      group: 'identity',
      titleKey: 'promptTitleDefaultIdentity',
      defaultText: DEFAULT_SYSTEM_PROMPT,
    },
    {
      key: 'personaFallback',
      group: 'identity',
      titleKey: 'promptTitlePersonaFallback',
      defaultText: DEFAULT_PERSONA_FALLBACK,
    },
    {
      key: 'greetingBlock',
      group: 'identity',
      titleKey: 'promptTitleGreeting',
      defaultText: GREETING_BLOCK_TEMPLATE,
    },
    {
      key: 'userNameBlock',
      group: 'identity',
      titleKey: 'promptTitleUserName',
      defaultText: USER_NAME_BLOCK_TEMPLATE,
    },
    {
      // v1.1.0：角色生日当天由调用方注入的生日块，挂人设域（identity）——
      // 生日不命中时整块不出现，面板里改文本只影响当天
      key: 'birthdayRole',
      group: 'identity',
      titleKey: 'promptTitleBirthdayRole',
      hintKey: 'promptHintBirthdayRole',
      defaultText: BIRTHDAY_ROLE_TEMPLATE,
    },
    {
      // v1.1.2：「你的形象」块——本轮上下文带着首话立绘（内联图片或 Files 附件）时注入，
      // 防止模型把用户发来的图当成自己的照片；无立绘的轮次整块不出现，同样挂人设域
      key: 'spriteNote',
      group: 'identity',
      titleKey: 'promptTitleSpriteNote',
      hintKey: 'promptHintSpriteNote',
      defaultText: SPRITE_SELF_NOTE_TEMPLATE,
    },
    {
      key: 'emotionRules',
      group: 'performance',
      titleKey: 'promptTitleEmotionRules',
      hintKey: 'promptHintEmotionRules',
      defaultText: EMOTION_PROMPT_RULES,
    },
    {
      key: 'emotionTail',
      group: 'performance',
      titleKey: 'promptTitleEmotionTail',
      defaultText: EMOTION_PROMPT_TAIL,
    },
    {
      key: 'affection',
      group: 'performance',
      titleKey: 'promptTitleAffection',
      hintKey: 'promptHintAffection',
      defaultText: AFFECTION_PROMPT_TEMPLATE,
    },
    {
      key: 'compliance',
      group: 'performance',
      titleKey: 'promptTitleCompliance',
      hintKey: 'promptHintCompliance',
      defaultText: COMPLIANCE_PROMPT,
    },
    {
      key: 'formatReminder',
      group: 'performance',
      titleKey: 'promptTitleFormatReminder',
      hintKey: 'promptHintFormatReminder',
      defaultText: FORMAT_REMINDER,
    },
    {
      key: 'formatReminderNoAffection',
      group: 'performance',
      titleKey: 'promptTitleFormatReminderNoAffection',
      defaultText: FORMAT_REMINDER_NO_AFFECTION,
    },
    {
      key: 'memoryProtocol',
      group: 'performance',
      titleKey: 'promptTitleMemoryProtocol',
      hintKey: 'promptHintMemoryProtocol',
      defaultText: MEMORY_PROTOCOL_PROMPT,
    },
    {
      // v0.2.3：离生成点最近的记忆提醒（system 末尾 + 每轮 user 末尾各一次），
      // 与 formatReminder 同款双通道——非 DeepSeek 模型不写记忆暗号的主因就是这个缺口
      key: 'memoryReminder',
      group: 'performance',
      titleKey: 'promptTitleMemoryReminder',
      hintKey: 'promptHintMemoryReminder',
      defaultText: MEMORY_REMINDER,
    },
    {
      key: 'galImageProtocol',
      group: 'performance',
      titleKey: 'promptTitleGalImageProtocol',
      hintKey: 'promptHintGalImageProtocol',
      defaultText: GAL_IMAGE_PROTOCOL_PROMPT,
    },
    {
      // v1.2.3：工具方言单独一条，监控台改这里才会真正改变工具模式的 system 段；
      // 旧版只有标签方言可改，工具模式写死常量，用户改了没反应。
      key: 'galImageToolPrompt',
      group: 'performance',
      titleKey: 'promptTitleGalImageToolPrompt',
      hintKey: 'promptHintGalImageToolPrompt',
      defaultText: GAL_IMAGE_TOOL_PROMPT,
    },
    {
      key: 'currentTime',
      group: 'context',
      titleKey: 'promptTitleCurrentTime',
      defaultText: toPromptTemplate(tt('currentTimePrompt')),
    },
    {
      key: 'search',
      group: 'context',
      titleKey: 'promptTitleSearch',
      defaultText: toPromptTemplate(tt('searchPrompt')),
    },
    {
      key: 'searchNoDate',
      group: 'context',
      titleKey: 'promptTitleSearchNoDate',
      defaultText: toPromptTemplate(tt('searchPromptNoDate')),
    },
    {
      key: 'searchProxy',
      group: 'context',
      titleKey: 'promptTitleSearchProxy',
      defaultText: SEARCH_PROXY_TEMPLATE,
    },
    {
      key: 'searchProxyNoDate',
      group: 'context',
      titleKey: 'promptTitleSearchProxyNoDate',
      defaultText: SEARCH_PROXY_NO_DATE,
    },
  ]
}

/** 分组标题的 i18n 键 */
export const PROMPT_GROUP_LABEL_KEYS: Record<PromptGroup, TranslationKey> = {
  identity: 'promptGroupIdentity',
  performance: 'promptGroupPerformance',
  context: 'promptGroupContext',
}
