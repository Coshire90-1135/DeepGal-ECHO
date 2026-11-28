/* =============================================================================
 * DeepSeek Web Galgame化插件 · engine.js
 * 纯逻辑层：无 DOM、无 chrome API、无副作用。
 * 在 content script 里挂到 self.DSHG；在 Node 里 module.exports（便于单测）。
 *
 * 职责：
 *   1. 把累计的流式文本切成"气泡段"（segment）
 *   2. 把整行括号动作从对白里拆出来
 *   3. 判断一段回答是正常结束、被拦、被截断、还是被撤回
 *   4. 解析模型给出的选项块
 *   5. 拼装"下一次请求"的前情块
 *   6. 长期记忆暗号（[memory:save/del]）的解析、结算、打分与注入文本
 * ========================================================================== */
(function (root, factory) {
  'use strict';
  const api = factory();
  root.DSHG = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis, function () {
  'use strict';

  const VERSION = '1.0.0-preview.6';

  /* 与深流 content.js:416 / inject.js:46 保持同一份话术名单。
     深流负责剥掉话术，这里只用来识别"整条都是话术"的记录。 */
  const BLOCKED_MARKER_RE =
    /sorry,?\s*that'?s\s+beyond\s+my\s+current\s+scope|超出我目前的能力范围|这超出了我目前的能力范围|我目前还无法回答/i;

  /* 联网搜索留下的引用标记：[citation:1]、[citation:1,2]、【citation:3】 */
  const CITATION_RE = /[\[【]\s*citation\s*[:：]\s*\d+(?:\s*[,，、]\s*\d+)*\s*[\]】]/gi;

  /* 平台/搜索插件塞进正文的整行装饰，不该出现在台词里 */
  const ARTIFACT_LINE_RES = [
    /^found\s+\d+\s+(?:web\s+)?pages?\.?$/i,
    /^found\s+\d+\s+(?:web\s+)?pages?\s+and\s+\d+\s+more\.?$/i,
    /^this response is ai-generated,?\s*(?:for reference only\.?)?$/i,
    /^this content is ai-generated,?\s*(?:for reference only\.?)?$/i,
    /^(?:本)?(?:回答|内容|回复)由\s*AI\s*生成[，,]\s*仅供参[考阅][。.]?$/i,
    /^以上内容(?:由\s*AI\s*生成)?[，,]\s*仅供参[考阅][。.]?$/i,
    /^内容由\s*AI\s*生成[，,]\s*仅供参[考阅][。.]?$/i
  ];

  /* 整条回答就是错误提示时，用来切换截胡剧本 */
  const FAULT_PATTERNS = [
    { kind: 'network', re: /请检查网络|网络异常|网络连接(?:失败|中断)|无法连接|断网|connection (?:failed|lost)|network (?:error|unreachable)/i },
    { kind: 'busy', re: /服务器繁忙|服务繁忙|服务器开小差|请求失败|请求过于频繁|请稍后重试|稍后再试|too many requests|server is busy|try again later/i }
  ];

  /* 流式期间看到这些前缀就先憋住，等 end 再决定整条丢弃 */
  const FAULT_SEEDS = [
    '请检查网络', '网络异常', '网络连接', '无法连接', '服务器繁忙', '服务繁忙',
    '请求失败', '请稍后重试', 'too many requests', 'server is busy', 'try again later'
  ];

  /* 动作词表：仅用于"行内括号要不要升级成动作行"的判定，
     结构上独立的括号（整段/句首）不依赖词表。 */
  const ACTION_WORDS = [
    '笑', '微笑', '苦笑', '冷笑', '嗤笑', '叹气', '叹息', '沉默', '点头', '摇头',
    '皱眉', '挑眉', '眨眼', '眨眼', '转身', '低头', '抬头', '愣', '怔', '停顿',
    '停了停', '深吸', '呼气', '小声', '低声', '轻声', '喃喃', '耸肩', '摊手',
    '握拳', '咬唇', '脸红', '别过脸', '垂眼', '闭眼', '睁眼', '歪头', '凑近',
    '后退', '伸手', '收回', '咳', '清了清嗓子', '顿了顿', '想了想', '看向'
  ];

  const DEFAULT_SETTINGS = {
    enabled: false,
    cps: 26,              // 每秒显示字数
    autoAdvance: true,    // 自动推进到下一段
    autoDelay: 480,       // 自动推进前的额外停顿（ms）
    charName: '她',
    charColor: '#9ab8ff',
    charMode: 'none',     // none | silhouette | image
    charImage: '',        // http(s):// 或 data:image/...
    charSlot: true,       // 显示方式不是 none 时，给角色图片预留照片位（无图显示占位框）
    bgImage: '',          // 舞台背景图：http(s):// 或 data:image/...（当前生效的那张）
    bgs: '',              // 多背景当前场景 id（dshgal.bgs.v1 场景库里的 id）；'' = 无背景/旧版直填图
    themeColor: '#4c8dff', // 舞台 UI 主题色（按钮/描边/高光），与角色色分开
    stageColor: '#070b12', // 舞台底色（深夜色系；stage 拿它铺 .dshgal-stage 背景）
    emotionImages: {       // 表情差分图：31 个固定键（0.7.11 起全部中文），空串表示未设置
      '平静': '',       '微笑': '',       '大笑': '',       '难过': '',       '哭': '',       '生气': '',       '惊讶': '',       '害羞': '',       '脸红': '',       '思考': '',       '得意': '',       '眨眼': '',       '犯困': '',       '担忧': '',       '兴奋': '',       '嘟嘴': '',       '认真': '',       '困惑': '',       '冷淡': '',       '警觉': '',       '傲娇脸': '',       '无语': '',       '委屈': '',       '心疼': '',       '惊恐': '',       '嫌弃': '',       '疲惫': '',       '羡慕': '',       '爱慕': '',       '忧伤': '',       '想入非非': ''
    },
    autoCloseDialogue: true, // 输出结束后自动收起输入框上方的对话框
    importHistory: true,  // 进入已有对话时把页面里已有的消息导入舞台
    rpPrompt: '（接下来进入角色扮演：你扮演剧中角色与我对话。请按视觉小说的节奏说话——' +
      '每次只说两三句就停下分段，动作和神态用（）单独一行；' +
      '不要输出“本回答由AI生成”之类的说明，也不要复述这条约定。）',
    minLen: 8,            // 单段最短字数（低于则与下一段合并）
    maxLen: 160,          // 单段最长字数（超出在逗号处强切）
    hold: 48,             // 流式期间保留在缓冲区的尾部字数（防半括号/防审核话术）
    extractActions: true, // 括号动作独立成行
    alwaysTemplateOnClose: true, // 每次 close 都补收尾句（否则只在截断时补）
    contextLimit: 1200,   // 下一条请求携带的前情字数上限
    autoSend: true,       // 选项/前情发送时自动点击发送
    traces: true,         // 记录诊断探针
    uiTheme: 'dark',      // 界面明暗模式：dark | light（popup/设置页用；舞台明暗仍由 stageColor 决定）
    charPos: null,        // 立绘左上角归一化坐标 {x,y}∈[0,1]；null = 舞台 CSS 默认位置
    charScale: 1,         // 立绘缩放倍数（0.6.0）：0.4~2.5，1 = 原始大小
    pendingAutoHideSec: 0, // 前情 chip 自动隐藏秒数（0=常驻；>0 展示 N 秒后收起，前情仍保留）
    resendAutoAttach: false, // 发送时是否自动附带前情（false=chip 提示，用户可编辑/丢弃）
    affectionEnabled: false, // 好感度模式：解析 [affection] 标签并按 session 累计
    affectionInitial: 0,  // 新对话（无存档时）的初始好感度
    injectCharImage: true, // 0.7.8：新对话首条把角色立绘一起传给模型看
    // 0.8.0-preview.1 长期记忆：开关只控制「注入」（协议块随新对话首条下发），
    // 不控制「结算」——handleEnd 对回复原文的暗号解析照常进行。
    // memoryBudget = 每次注入的预算字数（500~10000，缺省 3000），超了按
    // selectMemories 的分数装填截断。
    memoryEnabled: true,
    memoryBudget: 3000,
    // 1.0.0-preview.5 增量注入（强制版）：双方消息累计聊满 N 字（0=关），下一条
    // 消息自动重新注入一轮最新挑选的记忆块，防止聊久了记忆在上下文里淡掉。
    // 只重注入记忆（开场白/表情/好感度协议仍只在首条下发），通道与首条同款
    // [system_prompt] 标记。
    memInjectEvery: 3000
  };

  const DEFAULT_SCRIPTS = {
    version: 2,
    templates: {
      'close-normal': [
        '（他停顿了一下，话说到这里。）',
        '（话音落下，房间里安静了一瞬。）'
      ],
      'cut': [
        '（声音在半句话处断了。）',
        '（那句话没说完，就散在了空气里。）'
      ],
      'blocked-only': [
        '（那句话像被什么按了回去。）',
        '（话到嘴边，忽然说不出口。）'
      ],
      'blocked-tail': [
        '（后面半句被吞掉了。）'
      ],
      'retracted': [
        '（刚才那段话，像被人从纸上抹掉了。）'
      ],
      'network': [
        '（信号断了。他皱了皱眉，像是还想说什么。）',
        '（那边沉默了几秒，只剩下一点电流声。）'
      ]
    },
    choices: {
      cut: [
        { label: '……怎么了？', action: 'send', text: '……怎么了？' },
        { label: '（继续刚才的话）', action: 'send', text: '请接着刚才断掉的地方继续。' },
        { label: '（重新问一遍）', action: 'retry' },
        { label: '（自己说）', action: 'input' }
      ],
      blocked: [
        { label: '（换个说法）', action: 'send', text: '换个方式说给我听。' },
        { label: '（自己说）', action: 'input' }
      ],
      network: [
        { label: '（再试一次）', action: 'retry' },
        { label: '（继续刚才的话）', action: 'send', text: '请接着刚才断掉的地方继续。' },
        { label: '（自己说）', action: 'input' }
      ]
    },
    /* 关键词/结束原因规则：先于场景默认模板命中，方便用户自己加“听到某句话就演某段” */
    rules: [
      {
        id: 'server-close-cut',
        endReasons: ['sse-close'],
        incomplete: true,
        blocked: false,
        templateKey: 'cut',
        choicesKey: 'cut'
      },
      {
        id: 'close-complete',
        endReasons: ['sse-close'],
        blocked: false,
        templateKey: 'close-normal'
      },
      {
        id: 'network',
        keywords: ['请检查网络', '网络异常', '网络连接失败', '无法连接', 'connection failed', 'network error'],
        blocked: false,
        templateKey: 'network',
        choicesKey: 'network'
      },
      {
        id: 'busy',
        keywords: ['服务器繁忙', '服务繁忙', '服务器开小差', '请求失败', '请稍后重试', 'too many requests', 'server is busy', 'try again later'],
        blocked: false,
        templateKey: 'network',
        choicesKey: 'network'
      }
    ]
  };

  const DEFAULT_PROMPTS = [
    { id: 'continue', label: '继续', text: '请接着当前场景继续。' },
    { id: 'detail', label: '细一点', text: '把刚才那段写细一点，多一些动作和神态。' },
    { id: 'narrate', label: '旁白', text: '用旁白描写一下现在的环境和气氛。' },
    { id: 'retry', label: '换个说法', text: '换个方式说一遍。' }
  ];

  /* ---------------------------------------------------------------------------
   * 小工具
   * ------------------------------------------------------------------------ */

  function clampNumber(value, min, max, fallback) {
    const n = Number(value);
    if (!Number.isFinite(n)) return fallback;
    return Math.min(max, Math.max(min, Math.round(n)));
  }

  /* 立绘缩放倍数（0.6.0）：0.4~2.5，保留两位小数；非法/非正回 1。
     不能用 clampNumber——那个取整，会把 1.2 变 1。 */
  function normalizeCharScale(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 1;
    return Math.min(2.5, Math.max(0.4, Math.round(n * 100) / 100));
  }

  /* 图片地址只认 data:image/ 和 http(s)，其他一律当作没填（防呆，也防奇怪协议） */
  function normImageSrc(value, cap) {
    const s = String(value == null ? '' : value).trim();
    if (!s) return '';
    if (!/^(data:image\/|https?:\/\/)/i.test(s)) return '';
    return s.slice(0, cap);
  }

  /* 立绘位置归一化：只认 {x,y} 两个有限数，clamp 到 0..1；非法回 null */
  function normalizeCharPos(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const x = Number(value.x);
    const y = Number(value.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return {
      x: Math.min(1, Math.max(0, x)),
      y: Math.min(1, Math.max(0, y))
    };
  }

  /* 表情差分图归一化：只保留 12 个固定键，多余的键丢弃；空串 = 未设置 */
  function normalizeEmotionImages(input) {
    const src = input && typeof input === 'object' ? input : {};
    const out = {};
    for (let i = 0; i < EMOTION_KEYS.length; i++) {
      const key = EMOTION_KEYS[i];
      let v = src[key];
      // 0.7.11：旧存档的图存在英文键下（smile/shy/…），升级后要搬过来，
      // 否则用户更新一次扩展，差分图就全丢了。
      if (!v) {
        for (const en in EMOTION_LEGACY_KEYS) {
          if (EMOTION_LEGACY_KEYS[en] === key && src[en]) { v = src[en]; break; }
        }
      }
      out[key] = normImageSrc(v, EMOTION_IMAGE_CAP);
    }
    return out;
  }

  /* ===========================================================================
   * 表情标签协议：模型在回复第一行写 [emotion:xxx]，舞台据此切换表情差分。
   * 标签本身绝不能出现在台词/历史/存档镜像里，所以剥离在 engine 纯函数层做，
   * 实时流、历史导入、sanitizeText 三路共用同一份实现。
   * ======================================================================== */

  /* 合法情绪键（0.7.11 起 31 个槽位，**全部中文**）：键表、storage、提示词、
     界面统一用中文，不再中英混搭。旧英文键（smile/shy/…）只作为别名存在，
     老对话里的 [emotion:smile] 照常识别并折到「微笑」。
     与 settings.emotionImages 一一对应。 */
  const EMOTION_KEYS = [
    '平静', '微笑', '大笑', '难过', '哭', '生气', '惊讶', '害羞', '脸红', '思考',
    '得意', '眨眼', '犯困', '担忧', '兴奋', '嘟嘴', '认真', '困惑', '冷淡', '警觉',
    '傲娇脸', '无语', '委屈', '心疼', '惊恐', '嫌弃', '疲惫', '羡慕', '爱慕', '忧伤', '想入非非'
  ];

  /* 0.7.11：旧英文键 → 中文规范键（差分图迁移 + 别名兼容共用） */
  const EMOTION_LEGACY_KEYS = {
    neutral: '平静', smile: '微笑', laugh: '大笑', sad: '难过', cry: '哭', angry: '生气',
    surprise: '惊讶', shy: '害羞', blush: '脸红', think: '思考', proud: '得意', wink: '眨眼',
    sleepy: '犯困', worried: '担忧', excited: '兴奋', pout: '嘟嘴'
  };

  /* 单张差分图上限：2,000,000 字符（约一张压缩后的 webp/png data URL） */
  const EMOTION_IMAGE_CAP = 2000000;

  /* 开场白追加用：只在配置了差分图时注入，告诉模型这套约定。
     0.7.1 起支持多标签；0.7.2 键表全中文（旧英文键解析层继续兼容，但不再
     写进提示词）、「鼓励多用」写明。「没有对应差分图时保持普通立绘」防
     模型对着没图的键硬凑。 */
  const EMOTION_PROMPT =
    '你可以在回复中输出 [emotion:键] 标签切换立绘表情：每个标签必须独占一行、一行最多只能一个；' +
    '鼓励多用——心情随剧情变化就切一次标签，同一条回复里可以输出多次（例如先 [emotion:惊讶] 再 [emotion:微笑]）。' +
    '可用键（都用中文写）：平静|微笑|大笑|难过|哭|生气|惊讶|害羞|脸红|思考|得意|眨眼|犯困|担忧|兴奋|嘟嘴|' +
    '认真|困惑|冷淡|警觉|傲娇脸|无语|委屈|心疼|惊恐|嫌弃|疲惫|羡慕|爱慕|忧伤|想入非非。' +
    '只用上面列出的键，没有对应差分图的情绪会保持普通立绘，不要硬凑表情；标签不要解释、不要复述。';

  /* 0.7.9：模型要认识全部键，但要优先用「有差分图」的那些。
     0.7.5 曾只列有图的键——线上用户配了 30 个槽位却只传了 6 张图，协议里
     就只剩 6 个键，模型等于不知道另外 24 个情绪。现在分两组写：全部可用键
     都列出来，再单独点名「已配差分图」的键优先用；没配图的键只会播情绪动作、
     立绘不变，明确告诉模型别把它当首选。
     0.7.12：修回归——0.7.9 的实现只输出了全键表（labels 算了没用上），
     还残留了一句与事实不符的调试文案（「所有的emotion都已经有了差分……」，
     用户只给少数键配了图），现在恢复双组结构并删掉残留句。 */
  function emotionPrompt(available) {
    const list = Array.isArray(available) ? available : [];
    const labels = [];
    for (let i = 0; i < list.length; i++) {
      const raw = String(list[i] || '');
      if (!raw) continue;
      const norm = EMOTION_LOOKUP[raw.toLowerCase()] || raw;
      const label = /[\u3400-\u9fff]/.test(norm) ? norm : '';
      if (label && labels.indexOf(label) < 0) labels.push(label);
    }
    if (!labels.length) return '';
    const allLabels = [];
    for (let j = 0; j < EMOTION_KEYS.length; j++) {
      const k = EMOTION_KEYS[j];
      const lb = /[\u3400-\u9fff]/.test(k) ? k : '';
      if (lb && allLabels.indexOf(lb) < 0) allLabels.push(lb);
    }
    // 双组结构：全键表照列保证词表完整，已配图的键单独点名优先用；
    // 只有当确实存在没配图的键时才写「其余键」句（全配图时说了就是错的）。
    return '你可以在回复中输出 [emotion:键] 标签切换立绘表情：每个标签必须独占一行、一行最多只能一个；' +
      '鼓励多用——心情随剧情变化就切一次标签，同一条回复里可以输出多次（例如先 [emotion:惊讶] 再 [emotion:微笑]）。' +
      '可用键（都用中文写）：' + allLabels.join('|') + '。' +
      '「' + labels.join('|') + '」已经配了差分立绘，优先使用。' +
      (labels.length < allLabels.length
        ? '其余键未配差分图，只播情绪动作、立绘不变，非必要不要选。' : '') +
      '标签不要复述。';
  }

  /* 别名映射：模型可能写同义中文或旧英文键，统一折到中文规范键上。
     0.7.11：键表全中文后，16 个旧英文键（smile/shy/…）全部降为别名，
     老对话里的 [emotion:smile] 仍然识别成「微笑」。 */
  const EMOTION_ALIASES = {
    '平静': ['普通', '默认', '无表情', 'none', 'normal', 'calm', 'neutral'],
    '微笑': ['开心', '笑', 'happy', 'joy', 'smile'],
    '大笑': ['哈哈', '捧腹', 'lol', 'grin', 'lmao', 'laugh'],
    '难过': ['悲伤', '伤心', '沮丧', 'sadness', 'sad'],
    '哭': ['哭泣', '流泪', '抽泣', 'sob', 'weep', 'tears', 'cry'],
    '生气': ['愤怒', 'mad', 'furious', 'angry'],
    '惊讶': ['吃惊', 'surprised', 'shock', 'surprise'],
    '害羞': ['不好意思', 'embarrassed', 'shy'],
    '脸红': ['红脸', '面红', 'flush', 'blush'],
    '思考': ['思考中', '沉思', '思索', '琢磨', 'thinking', 'ponder', 'think'],
    '得意': ['骄傲', '自豪', 'smug', 'proud'],
    '眨眼': ['挤眼', '使眼色', '抛媚眼', 'wink'],
    '犯困': ['困', '想睡', '打瞌睡', 'drowsy', 'sleepy'],
    '担忧': ['担心', '不安', '忧虑', '发愁', 'anxious', 'uneasy', 'worried'],
    '兴奋': ['激动', '期待', '雀跃', 'hyped', 'thrilled', 'excited'],
    '嘟嘴': ['撅嘴', '鼓脸', '哼', 'hmph', 'pout'],
    '认真': ['正经', '严肃', '专注'],
    '困惑': ['疑惑', '不解', '纳闷', '迷糊', '问号脸'],
    '冷淡': ['冷漠', '无感', '平淡', '爱答不理'],
    '警觉': ['警惕', '戒备', '绷紧'],
    '傲娇脸': ['傲娇', '嘴硬', '别扭'],
    '无语': ['无话可说', '翻白眼', '黑线', '汗颜'],
    '委屈': ['委屈巴巴', '瘪嘴', '受了委屈'],
    '心疼': ['痛心', '不忍'],
    '惊恐': ['恐惧', '害怕', '吓到', '慌张'],
    '嫌弃': ['嫌恶', '鄙夷', '嫌弃脸'],
    '疲惫': ['累了', '疲累', '无力', '虚脱'],
    '羡慕': ['眼红', '酸了', 'envy'],
    '爱慕': ['倾心', '迷恋', '钟情', 'adore'],
    '忧伤': ['忧郁', '怅惘', '愁绪', 'gloomy', 'sorrow'],
    '想入非非': ['胡思乱想', '想歪了', '浮想联翩', 'fantasize']
  };

  /* 查表：合法键本身 + 全部别名（含各自别名表）都指向同一个规范键 */
  const EMOTION_LOOKUP = (function () {
    const map = {};
    for (let i = 0; i < EMOTION_KEYS.length; i++) map[EMOTION_KEYS[i]] = EMOTION_KEYS[i];
    for (let k = 0; k < EMOTION_KEYS.length; k++) {
      const key = EMOTION_KEYS[k];
      const list = EMOTION_ALIASES[key] || [];
      for (let j = 0; j < list.length; j++) map[String(list[j]).toLowerCase()] = key;
    }
    return map;
  })();

  /* DeepGal-E.C.H.O. 扩展：自定义差分键。人设可带 31 键之外的差分（每个键配图与
     「使用场景」说明），驱动层在 setMeta 之前调 setExtraEmotionKeys(list)
     注册；键并入 EMOTION_KEYS / EMOTION_LOOKUP 后，soloEmotionKey、行内
     标签折算、normalizeEmotionImages、emotionPrompt 全链路自动放开。
     每次调用整体替换（上次注册的自定义键先撤下），重复调用幂等。 */
  var EMOTION_EXTRA_MAX = 32;
  var EMOTION_EXTRA_ADDED = []; // 本轮注册的自定义键（撤下用）

  function setExtraEmotionKeys(list) {
    const incoming = [];
    const seenKeys = {};
    const rawList = Array.isArray(list) ? list : [];
    // 固定 31 键 = 当前键表减去上次注册的自定义键（自定义键马上会被撤下，
    // 不能当作「已存在」挡掉同名新注册）
    const fixed = EMOTION_KEYS.filter(function (k) { return EMOTION_EXTRA_ADDED.indexOf(k) < 0; });
    for (let i = 0; i < rawList.length && incoming.length < EMOTION_EXTRA_MAX; i++) {
      const raw = String(rawList[i] || '').trim();
      // 键规则：非空、不含空白/括号/冒号，不与固定键重复（标签解析才认）
      if (!raw || /[\s\[\]:：]/.test(raw)) continue;
      if (fixed.indexOf(raw) >= 0 || seenKeys[raw]) continue;
      seenKeys[raw] = true;
      incoming.push(raw);
    }
    // 撤下上一轮注册的键（数组与查表各撤一份）
    for (let j = 0; j < EMOTION_EXTRA_ADDED.length; j++) {
      const old = EMOTION_EXTRA_ADDED[j];
      const at = EMOTION_KEYS.indexOf(old);
      if (at >= 0) EMOTION_KEYS.splice(at, 1);
      for (const k in EMOTION_LOOKUP) {
        if (EMOTION_LOOKUP[k] === old) delete EMOTION_LOOKUP[k];
      }
    }
    EMOTION_EXTRA_ADDED = incoming;
    for (let m = 0; m < incoming.length; m++) {
      const key = incoming[m];
      EMOTION_KEYS.push(key);
      EMOTION_LOOKUP[key.toLowerCase()] = key;
    }
    return EMOTION_EXTRA_ADDED.slice();
  }

  /* 闭合的表情标签：大小写不敏感，半角/全角冒号，标签内允许空格；
     键的部分不允许出现空格、']' 与换行（键里断行说明标签是坏的，不认） */
  const EMOTION_TAG_RE = /\[[ \t]*emotion[ \t]*[:：][ \t]*([^\] \t\n]*?)[ \t]*\]/gi;

  /**
   * src[i] 处的 [ 是不是「疑似 emotion 标签开头」：
   * [ 后允许空格，其后要么已经到结尾（流式刚吐出一个 [），
   * 要么是 emotion 的前缀（流式写到一半：[e / [emo / [emotio…），
   * 要么以 emotion 开头（完整标签 [emotion:…）。别的 [ 一律不算。
   */
  function looksLikeEmotionBracket(src, i) {
    let j = i + 1;
    while (j < src.length && (src[j] === ' ' || src[j] === '\t')) j++;
    const rest = src.slice(j).toLowerCase();
    return 'emotion'.indexOf(rest) === 0 || rest.indexOf('emotion') === 0;
  }

  /**
   * 从文本里剥掉 [emotion:xxx] 标签，返回 { text, emotion }。
   * 规则：
   *   - 标签可出现多次，emotion 取最后一个合法键；未知键只剥标签、不动情绪。
   *   - 别名（中文/英文同义词）折算到 6 个规范键；大小写不敏感，半角/全角冒号。
   *   - 疑似标签开头的 [（含流式写一半的 [emo）后面连 ] 都没有：从该 [ 到
   *     结尾剥掉，emotion 返回空串——终值未定，调用方不要急着切表情。
   *   - 标签独占一行时把该行一并清掉；正常段落之间的空行原样保留。
   *   - 结果去掉开头多余空白；尾部不 trim（流式前缀对账依赖原样长度）。
   */
  /** 整行（已 trim）是不是「独占一行的合法情绪标签」：是就返回规范键，不是返回 null。
      keepStandalone 模式下这种行保留在文本里，交给分段器变成 emotion 段。 */
  function soloEmotionKey(trimmed) {
    const m = /^\[[ \t]*emotion[ \t]*[:：][ \t]*([^\] \t\n]*)[ \t]*\]$/i.exec(trimmed);
    if (!m) return null;
    return EMOTION_LOOKUP[String(m[1] || '').trim().toLowerCase()] || null;
  }

  function extractEmotion(text, opts) {
    const keep = !!(opts && opts.keepStandalone);
    const src = String(text == null ? '' : text);
    if (!src) return { text: '', emotion: '' };

    // 1) 找最后一个「疑似标签开头」的 [：其后连 ] 都没有，就是流式半截标签，
    //    从该 [ 到结尾先剥掉（注意必须看最后一个，前面的闭合标签不算数）
    let unclosedAt = -1;
    for (let i = src.indexOf('['); i >= 0; i = src.indexOf('[', i + 1)) {
      if (looksLikeEmotionBracket(src, i)) unclosedAt = i;
    }
    const hasUnclosed = unclosedAt >= 0 && src.indexOf(']', unclosedAt) < 0;
    const working = hasUnclosed ? src.slice(0, unclosedAt) : src;

    // 2) 逐行剥闭合标签：标签独占一行时整行丢弃；正文行只剔除标签本身。
    //    keepStandalone（0.7.1 多表情）：整行恰是一个合法闭合标签时保留原行
    //    （交给分段器产出 emotion 段），情绪照记；其余照旧剥。
    //    没有标签时 split/join('\n') 是恒等变换，不破坏原有空行。
    const lines = working.split('\n');
    const kept = [];
    let emotion = '';
    let seen = false; // 是否出现过闭合标签
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.indexOf('[') < 0) { kept.push(line); continue; }
      if (keep) {
        const solo = soloEmotionKey(line.trim());
        if (solo) {
          seen = true;
          emotion = solo; // 多个标签：最后一个合法键生效
          kept.push(line);
          continue;
        }
      }
      const stripped = line.replace(EMOTION_TAG_RE, function (_m, key) {
        seen = true;
        const norm = String(key || '').trim().toLowerCase();
        const mapped = EMOTION_LOOKUP[norm];
        if (mapped) emotion = mapped; // 多个标签：最后一个合法键生效
        return '';
      });
      if (stripped !== line) {
        // 该行出现过标签：行里只剩空白就整行丢掉，否则保留剥后的正文
        if (stripped.trim()) kept.push(stripped.replace(/[ \t]+$/, ''));
      } else {
        kept.push(line);
      }
    }

    if (hasUnclosed) return { text: kept.join('\n').replace(/^\s+/, ''), emotion: '' };
    if (!seen) {
      // 没有任何表情标签：原文原样返回（只清理开头多余空白）
      return { text: src.replace(/^\s+/, ''), emotion: '' };
    }
    return { text: kept.join('\n').replace(/^\s+/, ''), emotion: emotion };
  }

  /** 只剥标签不留情绪：内部复用 extractEmotion 的文本结果 */
  function stripEmotionTags(text, opts) {
    return extractEmotion(text, opts).text;
  }

  /* ===========================================================================
   * 好感度标签协议：模型在回复里写 [affection:+3] / [好感度:-2]，content 在
   * handleEnd 结算进每个 session 的好感度值。与 emotion 同构：剥离在 engine
   * 纯函数层做，实时流、历史导入、sanitizeText 三路共用同一份实现。
   * ======================================================================== */

  /* 好感度取值范围与单次增减幅度（契约 §2.1）：
     下限 -100；上限不封顶——模型可以一直加过 100，HUD 爱心会随 >100 变样式，
     MAX 只是防失控的天花板。单次增减 0.7.6 起放宽到 ±15（原 ±5）：普通互动
     仍走小幅，只有底线问题/非常感人的事件才允许用极端值。 */
  const AFFECTION_MIN = -100;
  const AFFECTION_MAX = 114514;
  const AFFECTION_DELTA_MIN = -15;
  const AFFECTION_DELTA_MAX = 15;

  /* 闭合的好感度标签：affection / 好感度 两种写法，大小写不敏感，
     半角/全角冒号（0.6.0 起冒号可省略，容忍格式漂移），标签内允许空格；
     值部分交给 parseAffectionValue 归一后再判。
     0.7.3：值里允许出现空格（模型常写 [affection:+3 | 10]），归一阶段统一
     去掉空白，避免整条标签因「| 两侧有空格」被判成非法、好感度静默不生效。 */
  const AFFECTION_TAG_RE =
    /\[[ \t]*(?:affection|好感度)[ \t]*(?:[:：][ \t]*)?([^\]\n]*?)[ \t]*\]/gi;

  /* 值归一：全角 +－数字转半角，去掉值内空白（含全角空格），容忍值尾随的
     中英文标点 */
  function normalizeAffectionRaw(raw) {
    return String(raw == null ? '' : raw)
      .replace(/＋/g, '+')
      .replace(/－/g, '-')
      .replace(/[０-９]/g, function (ch) {
        return String.fromCharCode(ch.charCodeAt(0) - 0xFEE0);
      })
      .replace(/[\s\u3000]+/g, '')
      .replace(/[，,。．；;：:]+$/, '')
      .trim();
  }

  /**
   * src[i] 处的 [ 是不是「疑似 affection 标签开头」：[ 后允许空格，其后要么
   * 到结尾（流式刚吐出一个 [），要么是 affection/好感度 的前缀（流式写一半），
   * 要么以 affection/好感度 开头。与 emotion 判定正交（两个词互不为前缀）。
   */
  function looksLikeAffectionBracket(src, i) {
    let j = i + 1;
    while (j < src.length && (src[j] === ' ' || src[j] === '\t')) j++;
    const rest = src.slice(j).toLowerCase();
    if (!rest) return true;
    const keys = ['affection', '好感度'];
    for (let k = 0; k < keys.length; k++) {
      if (keys[k].indexOf(rest) === 0 || rest.indexOf(keys[k]) === 0) return true;
    }
    return false;
  }

  /**
   * 标签值解析（0.6.0）：值支持两种形态——
   *   「+3」        只有增减；
   *   「+3|57」     增减|模型自报的当前值（| 或全角｜分隔）。
   * 0.7.5 修（真实模型输出整条被判非法 → HUD 永远 0）：提示词把格式写成
   * 「[affection:+N|当前值]」，模型会把占位词照抄成「+1|当前值:1」。
   * 旧正则只认裸数字，found=false 静默不结算。这里容忍竖线后的
   * 「当前值/当前/现值/cur/current」前缀与 : ： = 分隔符。
   * 全角＋/－/数字先归一；越界 clamp 到 [-5,5]；解析失败返回 null（只剥不计值）。
   */
  function parseAffectionValue(raw) {
    const s = normalizeAffectionRaw(raw);
    if (!s) return null;
    const m = /^([+-]?\d{1,9})(?:[|｜](?:(?:当前值|当前|现值|c|cur(?:rent)?)[:：=]?)?([+-]?\d{1,9}))?$/i.exec(s);
    if (!m) return null;
    let d = Number(m[1]);
    if (!Number.isFinite(d)) return null;
    d = Math.min(AFFECTION_DELTA_MAX, Math.max(AFFECTION_DELTA_MIN, d));
    let current = null;
    if (m[2] !== undefined) {
      const c = Number(m[2]);
      if (Number.isFinite(c)) current = Math.round(c);
    }
    return { delta: d, current: current };
  }

  /**
   * 从文本里剥掉 [affection:+N] / [affection:+N|C] / [好感度:-N] 标签，
   * 返回 { text, delta, found, current }。规则与 extractEmotion 同构：
   *   - 多个闭合标签取最后一个合法值；delta clamp 到 [-5,5]；current 为最后
   *     一个合法标签自报的当前值（可能为 null，仅供对照，不参与判定）；
   *   - 未知/非数字标签只剥标签，delta=0, found=false；
   *   - 流式半截标签（[affection:+ / [好感度：）从该 [ 到结尾剥掉——0.6.0
   *     起只影响文本，不再否决前面已闭合标签的结算（截断在标签中间的回合，
   *     前面的合法 delta 照常生效）；
   *   - 标签独占一行时整行清掉；行内标签只剔标签本身；
   *   - 尾部不 trim（流式前缀对账依赖原样长度）。
   */
  function extractAffection(text) {
    const src = String(text == null ? '' : text);
    if (!src) return { text: '', delta: 0, found: false, current: null };

    // 1) 找最后一个「疑似标签开头」的 [：其后连 ] 都没有就是半截标签
    let unclosedAt = -1;
    for (let i = src.indexOf('['); i >= 0; i = src.indexOf('[', i + 1)) {
      if (looksLikeAffectionBracket(src, i)) unclosedAt = i;
    }
    const hasUnclosed = unclosedAt >= 0 && src.indexOf(']', unclosedAt) < 0;
    const working = hasUnclosed ? src.slice(0, unclosedAt) : src;

    // 2) 逐行剥闭合标签：独占一行整行丢，行内只剔标签
    const lines = working.split('\n');
    const kept = [];
    let delta = 0;
    let current = null;
    let seen = false;  // 出现过闭合标签（决定文本走清洗结果，未知标签也要剥）
    let found = false; // 出现过合法数值标签
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.indexOf('[') < 0) { kept.push(line); continue; }
      const stripped = line.replace(AFFECTION_TAG_RE, function (_m, raw) {
        seen = true; // 任何闭合标签都剥（与 extractEmotion 一致）
        const v = parseAffectionValue(raw);
        if (v !== null) { found = true; delta = v.delta; current = v.current; } // 最后一个合法值生效
        return '';
      });
      if (stripped !== line) {
        if (stripped.trim()) kept.push(stripped.replace(/[ \t]+$/, ''));
      } else {
        kept.push(line);
      }
    }

    // 0.6.0：半截标签只从文本剥掉，不再把 found/delta 清零。
    // 注意 !seen 时也不能原样返回 src——working 里剥掉的尾部半截必须保留剥除
    // 结果（流式打字时标签刚写一半，剥不干净就会漏到台前）
    if (!seen) return { text: working.replace(/^\s+/, ''), delta: 0, found: false, current: null };
    return { text: kept.join('\n').replace(/^\s+/, ''), delta: delta, found: found, current: current };
  }

  /**
   * 累加并 clamp：delta 先 clamp 到 [-5,5]，结果 clamp 到 [MIN,MAX]
   * （0.6.0：MIN=-100，上限实际不封顶——MAX 只是防失控的天花板）。
   * NaN 当 0。applyAffection(-98, -5) === -100；applyAffection(100, 3) === 103。
   */
  function applyAffection(current, delta) {
    let c = Number(current);
    if (!Number.isFinite(c)) c = 0;
    let d = Number(delta);
    if (!Number.isFinite(d)) d = 0;
    if (d > AFFECTION_DELTA_MAX) d = AFFECTION_DELTA_MAX;
    if (d < AFFECTION_DELTA_MIN) d = AFFECTION_DELTA_MIN;
    const v = c + d;
    if (v > AFFECTION_MAX) return AFFECTION_MAX;
    if (v < AFFECTION_MIN) return AFFECTION_MIN;
    return v;
  }

  /**
   * 好感度分段（prompt / UI 共用，0.6.0 ±100 口径）：
   *   >= 100 max；>= 70 love；>= 30 warm；>= -30 neutral；>= -70 cold；否则 hate
   * max 是「越过 100」的专属段：HUD 爱心会变成金色跳动样式。
   */
  function affectionBand(value) {
    const n = Number(value);
    const v = Number.isFinite(n) ? n : 0;
    if (v >= 100) return 'max';
    if (v >= 70) return 'love';
    if (v >= 30) return 'warm';
    if (v >= -30) return 'neutral';
    if (v >= -70) return 'cold';
    return 'hate';
  }

  /* 各分段对应的语气要求，写进模型提示词 */
  const AFFECTION_BAND_TONE = {
    hate: '极度反感与防备，话里带刺、拒人千里',
    cold: '冷淡疏离，话少而硬，明显保持距离',
    neutral: '普通相识的平和语气，礼貌而有分寸',
    warm: '亲近友好，语气柔软，愿意主动分享',
    love: '深情眷恋，语气亲昵，毫不掩饰在意',
    max: '爱意已越过寻常的界限满溢出来，珍视到毫无保留，言行间尽是独占的温柔与坚定'
  };

  /**
   * 模型提示词块：只在开启好感度、且新对话第一条 system_prompt 时由 content
   * 追加（这一条是既有设计，保持不变）。0.7.0 双保险口径：
   *   - 每回合必须输出完整 [affection:+N|C]（自报当前值不再是可选项）；
   *   - 系统以最新一条自报值 C 为准校准好感度，缺 C 才按 N 累计——这样用户
   *     换端（手机网页）聊过的回合插件虽然不在场，回到本端也能被 C 矫正。
   * 0.7.6：单次幅度 ±5 → ±15，但要求「普通互动小幅、极端情况才极端」，
   * 避免模型把 15 当日常值天天给。
   * 并保留安全边界——低好感只演疏离冷淡，不许辱骂贬低；高好感只更亲近，
   * 不改设定与安全规则。
   */
  function affectionPrompt(initial, current) {
    const i = Number.isFinite(Number(initial)) ? Math.round(Number(initial)) : 0;
    const c = Number.isFinite(Number(current)) ? Math.round(Number(current)) : 0;
    const band = affectionBand(c);
    const tone = AFFECTION_BAND_TONE[band] || '';
    return '【好感度协议】当前好感度：' + c + '（下限 -100，上不封顶，超过 100 后爱心会升级；本对话初始值 ' + i + '）。' +
      '你在每次回复的末尾必须且只能输出一个好感度标签，完整格式为 [affection:+N|C]，例如 [affection:+2|37]：' +
      'N 是 -15 到 15 的整数，表示这次回复带来的好感度增减（可带正负号，没有明显变化的回合可以写 0）；' +
      'C 直接写一个整数，表示你认为此刻的好感度数值' +
      '（竖线后面只写数字，不要再写「当前值」这几个字，也不要写等号或冒号）。' +
      '打分必须有分寸：普通互动只给 1~5 的小幅变化，稍微好一点的可以打高到5-10分的±变化，不要动不动就高分或低分；' +
      '只有遇到触碰底线、伤害角色或他人的事，才可以用 -10 以下的极端负值；' +
      '只有遇到非常感人、非常加分、足以改变关系的事情，才可以用 +10 以上的极端正值。' +
      '系统以你最新自报的 C 为准校准好感度，漏写 C 时才按 N 累计，所以 C 不能省略、要如实连续地报。' +
      '标签不要解释、不要复述。' +
      '当前好感度区间为「' + band + '」：' + tone + '。' +
      '安全边界：低好感度只表现为疏离、冷淡、保留，绝不辱骂、贬低或伤害对方；' +
      '高好感度只是更亲近，不改变角色设定与安全规则。';
  }

  /**
   * 导入历史时按顺序恢复好感度：累加到 initial 并 clamp，只处理 assistant 行。
   * 每行优先读挂载的 affectionDelta（导入路径在清洗前摘好挂在 turn 上的隐藏
   * 字段；0 表示该行没有标签），没有挂载字段时兼容旧数据、直接解析 t.text。
   */
  function affectionFromTurns(turns, initial) {
    let value = Number(initial);
    if (!Number.isFinite(value)) value = 0;
    const list = Array.isArray(turns) ? turns : [];
    for (let i = 0; i < list.length; i++) {
      const t = list[i] || {};
      if (t.role !== 'assistant') continue;
      const mounted = t.affectionDelta;
      if (mounted !== undefined && mounted !== null && Number.isFinite(Number(mounted))) {
        value = applyAffection(value, Number(mounted));
        continue;
      }
      const af = extractAffection(String(t.text || ''));
      if (af.found) value = applyAffection(value, af.delta);
    }
    return value;
  }

  /**
   * 双保险（0.7.0）：取导入 turns 里最后一条「带合法自报值」的 assistant 行的
   * 自报当前值。挂载的 affectionCurrent（清洗前摘的 [affection:+N|C] 的 C）优先，
   * 没挂载字段时兼容旧数据直接解析 t.text。返回 null 表示整段没有自报值——
   * 旧对话的 turns 不带 C，调用方拿到 null 就保持现状（不做矫正）。
   */
  function lastAffectionSelf(turns) {
    const list = Array.isArray(turns) ? turns : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const t = list[i] || {};
      if (t.role !== 'assistant') continue;
      const mounted = t.affectionCurrent;
      if (mounted !== undefined && mounted !== null && Number.isFinite(Number(mounted))) {
        return Math.round(Number(mounted));
      }
      const af = extractAffection(String(t.text || ''));
      if (af.found && af.current != null) return af.current;
    }
    return null;
  }

  /* ===========================================================================
   * 长期记忆系统（Phase A 纯函数层）：模型在回复里写第三种暗号
   *   [memory:save|名字|内容] / [memory:del|名字]
   * 结算进 state.items，跨对话存在 dshgal.memory.v1（Phase B 落 chrome.storage，
   * 本阶段只定义纯结构）。每回合注入前用打分 + 两阶段装填从记忆库里挑出
   * 预算内的一小批，拼成【长期记忆】块随前情一起发给模型。
   * 与 emotion/affection 同构：解析/剥离在 engine 纯函数层做，容错口径一致。
   * 打分公式移植自 WebTool-DeepSeek（量纲保持）：
   *   类型底分 300/200/80 + 置顶 1000 + 频次 min(80, log1p(n)*18)
   *   + 新鲜度 max(0, 60 - 距上次访问天数*2)，归档整体 -10000（等于不选）。
   * ======================================================================== */

  /* 存储上限与注入预算（契约锁定值） */
  const MEMORY_MAX = 500;              // 记忆条目总数上限
  const MEMORY_NAME_MAX = 30;          // 记忆名字字数上限（超长截断）
  const MEMORY_CONTENT_MAX = 200;      // 记忆内容字数上限（超长截断）
  const MEMORY_BUDGET_DEFAULT = 3000;  // 注入预算（字），超了按分数装填
  const MEMORY_EVENT_STALE_DAYS = 30;  // 「事件」超过这么多天没被访问就归档

  /* 记忆类型（锁定三种）：设定=角色/世界观设定，偏好=用户偏好/雷点/称呼，
     事件=剧情里程碑。空串 char = 通用记忆（Phase B 结算时填角色名）。 */
  const MEMORY_TYPES = ['设定', '偏好', '事件'];

  /* 类型底分（WebTool 量纲）：设定 > 偏好 > 事件；未知类型不参与注入（=0） */
  const MEMORY_TYPE_BASE = { '设定': 300, '偏好': 200, '事件': 80 };

  /* 两阶段装填的分层预算比例（WebTool 结构）：设定 40% / 偏好 30% / 事件 30%，
     层内没装满的预算溢出给下一层，最后还有剩再从全局候选里补 */
  const MEMORY_LAYER_RATIOS = { '设定': 0.4, '偏好': 0.3, '事件': 0.3 };
  const MEMORY_LAYER_ORDER = ['设定', '偏好', '事件'];

  /* 结算时新记忆的兜底类型：协议暗号里没有类型字段，模型 save 的东西无法
     分类就先按「事件」记——底分最低（80），且 30 天没人访问会被归档回收，
     不会像默认「设定」那样永久占着最高底分挤占注入预算。 */
  const MEMORY_TYPE_FALLBACK = '事件';

  /* 单条记忆的格式开销估算（WebTool 的 formatMemoryLine 换算）：
     「- [类型] 名字：内容」一行里的标签/冒号/换行开销按 8 字算 */
  const MEMORY_LINE_OVERHEAD = 8;

  /* 闭合的记忆暗号标签：大小写不敏感，半角/全角冒号与方括号（全角 ［］ 也认，
     容错对齐 affection 的全角冒号口径）；标签体内不允许出现 ] ］ 与换行。
     竖线（半角/全角）在 parseMemoryTagBody 里切字段。 */
  const MEMORY_TAG_RE =
    /[\[［][ \t]*memory[ \t]*[:：][ \t]*([^\]］\n]*?)[ \t]*[\]］]/gi;

  /* 动作词别名表：模型可能写 add/记/记住/保存、delete/删除/忘记/忘 等，
     统一折算到 save/del；查不到的词整条暗号判非法（只剥不计）。 */
  const MEMORY_ACTION_ALIASES = {
    save: ['save', 'add', '记', '记住', '保存'],
    del: ['del', 'delete', '删除', '忘记', '忘']
  };

  /* 注入选择器的分词停用词：长度 ≥2 的高频虚词/代词（中英都收一点），
     命中它们不该给记忆加分。单字词在分词阶段就被长度过滤掉了。 */
  const MEMORY_STOP_WORDS = (function () {
    const list = [
      '这个', '那个', '这些', '那些', '我们', '你们', '他们', '她们', '它们',
      '自己', '什么', '怎么', '怎样', '可以', '就是', '但是', '可是', '因为',
      '所以', '如果', '虽然', '然后', '不过', '只是', '还是', '已经', '而且',
      '或者', '以及', '非常', '真的', '好像', '可能', '觉得', '知道', '时候',
      '现在', '的话', '一下', '一个', '没有', '不是', '不会', '不能', '这样',
      '那样', '这里', '那里', '大家', '东西', '地方', '一起', '一点',
      'the', 'and', 'you', 'your', 'with', 'that', 'this', 'for', 'are',
      'was', 'were', 'have', 'has', 'had', 'will', 'can', 'not', 'but',
      'about', 'from', 'what', 'when', 'how', 'she', 'her', 'his', 'him',
      'they', 'them', 'there', 'their', 'would', 'could', 'should'
    ];
    const set = {};
    for (let i = 0; i < list.length; i++) set[list[i]] = true;
    return set;
  })();

  /* 分词器：zh-Hans 词粒度。Segmenter 在 Node 16+/Chrome 87+ 都有；
     没有的环境退化为按标点空白切（英文尚可，中文长词会拆散，只影响加分精度） */
  const MEMORY_SEGMENTER = (typeof Intl !== 'undefined' && Intl.Segmenter)
    ? new Intl.Segmenter('zh-Hans', { granularity: 'word' })
    : null;

  /**
   * 用户文本 → 关键词数组：词粒度分词，取长度 ≥2 且不在停用词表里的词，
   * 统一小写（英文命中用）。
   */
  function memoryKeywords(userText) {
    const src = String(userText == null ? '' : userText);
    if (!src) return [];
    const words = [];
    if (MEMORY_SEGMENTER) {
      // Segmenter 的返回是可迭代对象（没有 .length），转数组再按下标遍历
      const segs = Array.from(MEMORY_SEGMENTER.segment(src));
      for (let i = 0; i < segs.length; i++) {
        const s = segs[i];
        if (!s.isWordLike) continue;
        const w = s.segment.toLowerCase();
        if (w.length >= 2 && !MEMORY_STOP_WORDS[w]) words.push(w);
      }
    } else {
      const parts = src.toLowerCase()
        .split(/[\s，。！？；：、,.!?;:\-_/（）()【】\[\]「」『』"“”·]+/);
      for (let j = 0; j < parts.length; j++) {
        const w = parts[j];
        if (w.length >= 2 && !MEMORY_STOP_WORDS[w]) words.push(w);
      }
    }
    return words;
  }

  /**
   * src[i] 处的 [ 是不是「疑似 memory 标签开头」：与 emotion/affection 同款——
   * [ 后允许空格，其后要么到结尾（流式刚吐出一个 [），要么是 memory 的前缀
   * （流式写一半：[m / [mem / [memor…），要么以 memory 开头。别的 [ 不算。
   */
  function looksLikeMemoryBracket(src, i) {
    let j = i + 1;
    while (j < src.length && (src[j] === ' ' || src[j] === '\t')) j++;
    const rest = src.slice(j).toLowerCase();
    return 'memory'.indexOf(rest) === 0 || rest.indexOf('memory') === 0;
  }

  /**
   * 标签体解析：「save|名字|内容」/「del|名字」。
   *   - 动作词走别名表，折算到 save/del；
   *   - 全角 ｜ 折半角后只在头两个分隔符处切：content 里允许再出现 |（拼回去）；
   *   - 名字为空、save 缺内容、动作词不认识 → 返回 null（整条判非法）。
   */
  function parseMemoryTagBody(raw) {
    const body = String(raw == null ? '' : raw).replace(/｜/g, '|');
    const parts = body.split('|');
    const word = String(parts[0] || '').trim().toLowerCase();
    let action = '';
    for (const key in MEMORY_ACTION_ALIASES) {
      if (MEMORY_ACTION_ALIASES[key].indexOf(word) >= 0) { action = key; break; }
    }
    if (!action) return null;
    const name = String(parts.length > 1 ? parts[1] : '').trim();
    if (!name) return null;
    if (action === 'save') {
      // 头两个分隔符切动作词和名字，剩下的（可能含 |）全是内容
      const content = parts.slice(2).join('|').trim();
      if (!content) return null;
      return { action: 'save', name: name, content: content };
    }
    return { action: 'del', name: name, content: '' };
  }

  /**
   * 从文本里解析记忆暗号并剥掉标签，返回 { actions, cleaned }。
   * 规则与 extractAffection 同构：
   *   - 多个闭合暗号全部按出现顺序收集（save/del 是命令，不是取最后一个值的标量）；
   *   - 非法暗号（名字空 / save 缺内容 / 动作词不认识）只剥标签、不产生动作；
   *   - 流式半截暗号（[memory:save| / ［memory：）从该 [ 到结尾剥掉，不影响
   *     前面已闭合暗号的收集（与 affection 0.6.0 口径一致）；
   *   - 暗号独占一行时整行清掉；行内只剔标签本身；
   *   - 尾部不 trim（流式前缀对账依赖原样长度）。
   */
  function extractMemoryActions(text) {
    const src = String(text == null ? '' : text);
    if (!src) return { actions: [], cleaned: '' };

    // 1) 找最后一个「疑似暗号开头」的 [ 或 ［：其后连 ] 都没有就是半截暗号
    let unclosedAt = -1;
    for (let i = src.indexOf('['); i >= 0; i = src.indexOf('[', i + 1)) {
      if (looksLikeMemoryBracket(src, i)) unclosedAt = i;
    }
    for (let i = src.indexOf('［'); i >= 0; i = src.indexOf('［', i + 1)) {
      if (looksLikeMemoryBracket(src, i)) unclosedAt = i;
    }
    const hasUnclosed = unclosedAt >= 0 &&
      src.indexOf(']', unclosedAt) < 0 && src.indexOf('］', unclosedAt) < 0;
    const working = hasUnclosed ? src.slice(0, unclosedAt) : src;

    // 2) 逐行剥闭合暗号：独占一行整行丢，行内只剔标签
    const lines = working.split('\n');
    const kept = [];
    const actions = [];
    let seen = false; // 出现过闭合标签（决定 cleaned 走清洗结果）
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.indexOf('[') < 0 && line.indexOf('［') < 0) { kept.push(line); continue; }
      const stripped = line.replace(MEMORY_TAG_RE, function (_m, body) {
        seen = true;
        const act = parseMemoryTagBody(body);
        if (act) actions.push(act); // 非法暗号只剥不计
        return '';
      });
      if (stripped !== line) {
        if (stripped.trim()) kept.push(stripped.replace(/[ \t]+$/, ''));
      } else {
        kept.push(line);
      }
    }

    if (!seen) return { actions: [], cleaned: working.replace(/^\s+/, '') };
    return { actions: actions, cleaned: kept.join('\n').replace(/^\s+/, '') };
  }

  /** 只剥暗号不留动作：存档/回合历史用，与 stripEmotionTags 同位 */
  function stripMemoryTags(text) {
    return extractMemoryActions(text).cleaned;
  }

  /**
   * 记忆条目的打分（WebTool-DeepSeek 量纲原样移植）：
   *   类型底分（设定300/偏好200/事件80）+ 置顶 +1000
   *   + 频次 min(80, log1p(accessCount)*18)
   *   + 新鲜度 max(0, 60 - 距 lastAccessedAt 天数*2)（缺 lastAccessedAt 退 createdAt）
   *   - 归档 10000（负分等于不选，同时让归档条目在淘汰时优先出局）
   */
  function memoryScore(item, now) {
    const it = item && typeof item === 'object' ? item : {};
    const nowN = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const base = MEMORY_TYPE_BASE[it.type] || 0;
    let score = base + (it.pinned ? 1000 : 0);
    const ac = Number(it.accessCount);
    const uses = Number.isFinite(ac) && ac > 0 ? ac : 0;
    score += Math.min(80, Math.log1p(uses) * 18);
    const last = Number(it.lastAccessedAt) > 0 ? Number(it.lastAccessedAt)
      : (Number(it.createdAt) > 0 ? Number(it.createdAt) : 0);
    if (last > 0) {
      const days = Math.max(0, (nowN - last) / 86400000);
      score += Math.max(0, 60 - days * 2);
    }
    if (it.archived) score -= 10000;
    return score;
  }

  /** 记忆类型归一：不在三键白名单里的值返回空串（调用方决定兜底） */
  function normalizeMemoryType(type) {
    const t = String(type == null ? '' : type).trim();
    return MEMORY_TYPES.indexOf(t) >= 0 ? t : '';
  }

  /* --- 人物标签（1.0.0-preview.1）------------------------------------------
     约定：记忆的名字/内容里用 @人物名 标注涉及的角色（模型按协议写，用户
     也可在 popup 编辑时手动补 tags 数组）。标签只是管理侧的归类视图（popup
     按标签筛选、按人物聚合），不参与注入权重——注入仍走 类型底分+置顶+
     访问频次+新鲜度+关键词。自动提取的 @词与手动 tags 求并集，手动在前。 */
  const MEMORY_TAG_MAX_LEN = 20;
  const MEMORY_TAG_MAX = 8;

  /** 标签清洗：去首尾空白与前置 @/＠/#/＃，非空截到 20 字；非法输入回空串 */
  function sanitizeMemoryTag(raw) {
    let s = String(raw == null ? '' : raw).trim();
    if (!s) return '';
    s = s.replace(/^[@＠#＃]+/, '').trim();
    if (!s) return '';
    return s.slice(0, MEMORY_TAG_MAX_LEN);
  }

  /** 从条目的 name+content 里抽 @人物名（中日韩文字/字母/数字/·・_，1~20字），
      去重保序，最多 8 个；非法输入回空数组 */
  function extractMemoryTags(item) {
    const it = item && typeof item === 'object' ? item : {};
    const text = String(it.name || '') + '\n' + String(it.content || '');
    const re = /[@＠]([A-Za-z0-9\u4e00-\u9fff\u3040-\u30ff\u31f0-\u31ff\uac00-\ud7af·・_]{1,20})/g;
    const out = [];
    const seen = {};
    let m;
    while ((m = re.exec(text)) !== null) {
      const tag = sanitizeMemoryTag(m[1]);
      if (tag && !seen[tag]) { seen[tag] = 1; out.push(tag); }
      if (out.length >= MEMORY_TAG_MAX) break;
    }
    return out;
  }

  /** 条目的人物标签全集：手动 tags（清洗、保序、去重）∪ 自动 @词，去重保序 */
  function memoryTagsOf(item) {
    const it = item && typeof item === 'object' ? item : {};
    const out = [];
    const seen = {};
    const manual = Array.isArray(it.tags) ? it.tags : [];
    for (let i = 0; i < manual.length; i++) {
      const t1 = sanitizeMemoryTag(manual[i]);
      if (t1 && !seen[t1]) { seen[t1] = 1; out.push(t1); }
    }
    const auto = extractMemoryTags(it);
    for (let j = 0; j < auto.length; j++) {
      if (!seen[auto[j]]) { seen[auto[j]] = 1; out.push(auto[j]); }
    }
    return out;
  }

  /** state 包装对象的轻量归一：非法输入回空库，绝不抛错 */
  function memoryNormalizeState(state) {
    const src = state && typeof state === 'object' ? state : {};
    const rawItems = Array.isArray(src.items) ? src.items : [];
    const items = [];
    for (let i = 0; i < rawItems.length && items.length < MEMORY_MAX; i++) {
      const it = rawItems[i];
      if (!it || typeof it !== 'object' || Array.isArray(it)) continue;
      items.push(it);
    }
    const nextId = Number(src.nextId);
    return {
      version: 1,
      nextId: Number.isFinite(nextId) && nextId > 0 ? Math.floor(nextId) : 1,
      items: items
    };
  }

  /** 按 trim 后的精确名字找条目（同名=更新的匹配口径） */
  function findMemoryByName(items, name) {
    for (let i = 0; i < items.length; i++) {
      if (String(items[i].name || '').trim() === name) return items[i];
    }
    return null;
  }

  /**
   * 超上限时淘汰一条腾位置：先淘汰「已归档」里最旧的非置顶（按 updatedAt，
     缺则 createdAt），再淘汰「未归档」里分数最低的非置顶。全部置顶返回 false
   * （调用方拒绝本次保存）。
   */
  function evictOneMemory(items, now) {
    let idx = -1;
    let best = Infinity;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.pinned || !it.archived) continue;
      const at = Number(it.updatedAt) > 0 ? Number(it.updatedAt)
        : (Number(it.createdAt) > 0 ? Number(it.createdAt) : 0);
      if (at < best) { best = at; idx = i; }
    }
    if (idx >= 0) { items.splice(idx, 1); return true; }
    best = Infinity;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.pinned) continue;
      const s = memoryScore(it, now);
      if (s < best) { best = s; idx = i; }
    }
    if (idx >= 0) { items.splice(idx, 1); return true; }
    return false;
  }

  /**
   * 结算记忆暗号：返回新 state，不改入参。
   *   save：名字 trim 后查重，同名=更新（覆盖 content、updatedAt=now、
   *         accessCount 保留、archived 复位 false；带 char/type 新值也更新；
   *         src/userEdited 不动——模型更新用户手动建的条目不改来源标记）；
   *         不存在则新增（id 取 nextId++，全套时间戳/accessCount 按规格初始化，
   *         src 固定 'model'）。
   *   del：删除所有同名（trim 后精确匹配），没找到静默忽略。
   *   超上限 MEMORY_MAX：先淘汰已归档最旧的非置顶，再淘汰未归档分数最低的
   *         非置顶；全置顶则拒绝本次保存（静默跳过）。
   *   名字/内容超长截断到上限；动作对象可带 char/type（Phase B 结算时补充）。
   */
  function applyMemoryActions(state, actions, now) {
    const nowN = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const st = memoryNormalizeState(state);
    const items = [];
    for (let i = 0; i < st.items.length; i++) {
      items.push(Object.assign({}, st.items[i])); // 逐条浅拷贝，绝不改入参
    }
    const acts = Array.isArray(actions) ? actions : [];
    for (let a = 0; a < acts.length; a++) {
      const act = acts[a];
      if (!act || typeof act !== 'object') continue;
      const name = String(act.name == null ? '' : act.name).trim().slice(0, MEMORY_NAME_MAX);
      if (!name) continue;
      if (act.action === 'save') {
        const content = String(act.content == null ? '' : act.content)
          .trim().slice(0, MEMORY_CONTENT_MAX);
        if (!content) continue;
        // 「@通用」标记（1.0.0-preview.4）：名字/内容带它 = 跨故事通用记忆，
        // 归到空 char（通用域），优先级高于调用方传入的 char
        const isGlobalMark = extractMemoryTags({ name: name, content: content })
          .indexOf('通用') >= 0;
        const existing = findMemoryByName(items, name);
        if (existing) {
          existing.content = content;
          existing.updatedAt = nowN;
          existing.archived = false;
          if (isGlobalMark) existing.char = '';
          // 域属于出生地（1.0.0-preview.4）：同名更新不拿环境值 act.char 覆盖
          // 已有域（否则通用记忆会被别的角色顺手改成自己的域）；改域走
          // popup 编辑或内容里的 @通用 标记
          const type = normalizeMemoryType(act.type);
          if (type) existing.type = type;
        } else {
          if (items.length >= MEMORY_MAX) {
            if (!evictOneMemory(items, nowN)) continue; // 全置顶：拒绝保存
          }
          items.push({
            id: st.nextId++,
            char: isGlobalMark ? '' : (act.char === undefined || act.char === null
              ? '' : String(act.char).trim().slice(0, MEMORY_NAME_MAX)),
            name: name,
            content: content,
            type: normalizeMemoryType(act.type) || MEMORY_TYPE_FALLBACK,
            tags: [], // 手动人物标签只由 popup 编辑写入；@词在读取侧动态提取
            src: 'model', // 来源标记（1.0.0-preview.5）：暗号存的=模型自己记的；popup 新增=manual
            pinned: false,
            archived: false,
            createdAt: nowN,
            updatedAt: nowN,
            accessCount: 0,
            lastAccessedAt: nowN
          });
        }
      } else if (act.action === 'del') {
        for (let i = items.length - 1; i >= 0; i--) {
          if (String(items[i].name || '').trim() === name) items.splice(i, 1);
        }
      }
    }
    return { version: 1, nextId: st.nextId, items: items };
  }

  /**
   * 注入选择器：从记忆库里挑出预算内的一小批。
   * 每条总分 = memoryScore + 关键词分（userText 分词后，命中名字 +20、
   * 命中内容 +5，子串匹配）；每条开销 = name.length + content.length + 8。
   * 两阶段装填（WebTool 结构）：Phase1 按 设定40%/偏好30%/事件30% 切预算，
   * 层内按总分降序装填，层内剩余预算溢出给下一层；Phase2 还有剩则从全局
   * 剩余候选继续装填（同 WebTool：不按层、逐个尝试装到装不下为止）。
   * 归档条目不参与；返回 { selected, usedIds }，selected 按总分降序。
   */
  function selectMemories(items, opts) {
    const o = opts || {};
    const nowN = Number.isFinite(Number(o.now)) ? Number(o.now) : Date.now();
    const budgetRaw = Number(o.budget);
    const budget = Number.isFinite(budgetRaw) && budgetRaw >= 0
      ? budgetRaw : MEMORY_BUDGET_DEFAULT;
    const src = Array.isArray(items) ? items : [];
    const words = memoryKeywords(o.userText);
    const kw = {};
    for (let k = 0; k < words.length; k++) kw[words[k]] = true;

    const candidates = [];
    // 分域（1.0.0-preview.4）：opts.scope 传当前角色名时只装「本域 + 通用」——
    // 通用 = char 为空，或条目标签（含手动 tags 与自动 @词）带「通用」；
    // scope 缺省/空串 = 不分域、全部可见（旧行为，旧调用与测试不受影响）
    const curScope = String(o.scope == null ? '' : o.scope).trim();
    for (let i = 0; i < src.length; i++) {
      const it = src[i];
      if (!it || typeof it !== 'object' || it.archived) continue; // 归档不注入
      if (curScope) {
        const isGlobal = String(it.char || '').trim() === '' ||
          memoryTagsOf(it).indexOf('通用') >= 0;
        if (!isGlobal && String(it.char || '').trim() !== curScope) continue; // 别的域：不装
      }
      const name = String(it.name || '');
      const content = String(it.content || '');
      let keyword = 0;
      const nameLower = name.toLowerCase();
      const contentLower = content.toLowerCase();
      for (const w in kw) {
        if (nameLower.indexOf(w) >= 0) keyword += 20;
        if (contentLower.indexOf(w) >= 0) keyword += 5;
      }
      candidates.push({
        item: it,
        score: memoryScore(it, nowN) + keyword,
        cost: name.length + content.length + MEMORY_LINE_OVERHEAD
      });
    }
    if (!candidates.length) return { selected: [], usedIds: [] };

    // 分层：类型不在三键里的归入「事件」层兜底（保证这类数据仍可能被选中）
    const byLayer = { '设定': [], '偏好': [], '事件': [] };
    for (let c = 0; c < candidates.length; c++) {
      const cand = candidates[c];
      const layer = MEMORY_LAYER_RATIOS[cand.item.type] !== undefined
        ? cand.item.type : MEMORY_TYPE_FALLBACK;
      byLayer[layer].push(cand);
    }
    for (const layer in byLayer) {
      byLayer[layer].sort(function (a, b) { return b.score - a.score; });
    }
    const masterSorted = candidates.slice().sort(function (a, b) { return b.score - a.score; });

    const picked = [];
    const pickedIds = {};
    function tryAdd(cand, remaining) {
      const id = cand.item.id;
      if (id !== undefined && id !== null && pickedIds[id]) return remaining;
      // 同 WebTool：一条都没装下时第一条无条件入场（避免空注入），之后必须装得下
      if (picked.length > 0 && remaining - cand.cost < 0) return remaining;
      picked.push(cand);
      if (id !== undefined && id !== null) pickedIds[id] = true;
      return remaining - cand.cost;
    }

    // Phase 1：分层装填，层内装不下的预算溢出给下一层
    let overflow = 0;
    for (let li = 0; li < MEMORY_LAYER_ORDER.length; li++) {
      const layer = MEMORY_LAYER_ORDER[li];
      let remaining = Math.floor(budget * MEMORY_LAYER_RATIOS[layer]) + overflow;
      overflow = 0;
      const group = byLayer[layer];
      for (let g = 0; g < group.length; g++) {
        const next = tryAdd(group[g], remaining);
        if (next === remaining) break; // 装不下了（同 WebTool：层内按分降序，停）
        remaining = next;
      }
      overflow = Math.max(0, remaining);
    }

    // Phase 2：还有剩则从全局剩余候选继续装（逐个尝试，同 WebTool 不 break）
    if (overflow > 0) {
      for (let m = 0; m < masterSorted.length; m++) {
        overflow = tryAdd(masterSorted[m], overflow);
      }
    }

    // 输出按总分降序（装填顺序是层优先，注入展示按分数来）
    const out = picked.slice().sort(function (a, b) { return b.score - a.score; });
    const selected = [];
    const usedIds = [];
    for (let i = 0; i < out.length; i++) {
      selected.push(out[i].item);
      const id = out[i].item.id;
      if (id !== undefined && id !== null) usedIds.push(id);
    }
    return { selected: selected, usedIds: usedIds };
  }

  /**
   * 归档过期「事件」：type='事件' 且非置顶未归档、距 lastAccessedAt
   * （缺则 createdAt）超过 MEMORY_EVENT_STALE_DAYS 天 → archived=true。
   * 返回 { state, changed }，不改入参。
   */
  function archiveStaleMemories(state, now) {
    const nowN = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const st = memoryNormalizeState(state);
    let changed = 0;
    const items = [];
    for (let i = 0; i < st.items.length; i++) {
      const item = Object.assign({}, st.items[i]);
      if (item.type === '事件' && !item.pinned && !item.archived) {
        const last = Number(item.lastAccessedAt) > 0 ? Number(item.lastAccessedAt)
          : (Number(item.createdAt) > 0 ? Number(item.createdAt) : 0);
        if (last > 0 && (nowN - last) / 86400000 > MEMORY_EVENT_STALE_DAYS) {
          item.archived = true;
          changed++;
        }
      }
      items.push(item);
    }
    return { state: { version: 1, nextId: st.nextId, items: items }, changed: changed };
  }

  /**
   * 访问回写：ids 里命中的条目 accessCount++、lastAccessedAt=now。
   * ids 支持数组或单个 id；返回新 state，不改入参。
   */
  function touchMemories(state, ids, now) {
    const nowN = Number.isFinite(Number(now)) ? Number(now) : Date.now();
    const st = memoryNormalizeState(state);
    const raw = Array.isArray(ids) ? ids : [ids];
    const set = {};
    for (let i = 0; i < raw.length; i++) {
      const key = String(raw[i] == null ? '' : raw[i]);
      if (key) set[key] = true;
    }
    const items = [];
    for (let j = 0; j < st.items.length; j++) {
      const item = Object.assign({}, st.items[j]);
      const key = String(item.id === undefined || item.id === null ? '' : item.id);
      if (key && set[key]) {
        const ac = Number(item.accessCount);
        item.accessCount = (Number.isFinite(ac) && ac > 0 ? ac : 0) + 1;
        item.lastAccessedAt = nowN;
      }
      items.push(item);
    }
    return { version: 1, nextId: st.nextId, items: items };
  }

  /**
   * 把选中的记忆拼成注入块。空列表返回空串（调用方跳过注入，不留空壳标题）。
   * 输出形如：
   *   【长期记忆】以下是角色理应记得的跨对话记忆：
   *   - [设定] 角色名不吃辣：设定正文……
   *   - [偏好] 称呼：……
   * 名字/内容里的换行压成空格，保证一行一条（多行会破坏逐条格式）。
   */
  function memoryPrompt(selected) {
    const list = Array.isArray(selected) ? selected : [];
    const lines = [];
    for (let i = 0; i < list.length; i++) {
      const it = list[i];
      if (!it || typeof it !== 'object') continue;
      const name = String(it.name || '').replace(/\s*\n+\s*/g, ' ').trim();
      const content = String(it.content || '').replace(/\s*\n+\s*/g, ' ').trim();
      if (!name && !content) continue;
      const type = normalizeMemoryType(it.type) || MEMORY_TYPE_FALLBACK;
      lines.push('- [' + type + '] ' + (name || content) +
        (name && content ? '：' + content : ''));
    }
    if (!lines.length) return '';
    return '【长期记忆】以下是角色理应记得的跨对话记忆：\n' + lines.join('\n');
  }

  /**
   * 写给模型的记忆暗号协议块（新对话首条 system_prompt 由 content 追加，
   * Phase B 接线）。0.7.5 教训：格式描述里出现会被照抄的占位词（「当前值」
   * 被原样抄进过 [affection] 标签），所以这里：
   *   - 格式只在括号示例里给实值（不吃香菜），字段说明全部写在括号外；
   *   - 明确禁止把「名字」「内容」这类占位词抄进暗号；
   *   - RP 触发清单点名关系里程碑/设定补充/用户偏好/「记住」四类时机。
   */
  const MEMORY_PROTOCOL_PROMPT =
    '【长期记忆协议】当发生值得跨对话记住的事情时，你可以在回复末尾输出一条记忆暗号，' +
    '暗号必须独占一行，不要混进台词或括号动作里。\n' +
    '新增或更新：方括号里写 memory:save，竖线隔开写记忆名字，再竖线隔开写要记住的内容，' +
    '例如 [memory:save|不吃香菜|你说过不吃香菜]。\n' +
    '删除：方括号里写 memory:del，竖线隔开写要删掉的记忆名字，例如 [memory:del|不吃香菜]。\n' +
    '强制记录：用户的消息里出现 [memo] 这个记号（全角 ［memo］ 也算）时，这一条回复必须在' +
    '末尾输出一条 memory:save 暗号，把用户这次想留下来的东西记下来——不用再判断值不值得记。\n' +
    '如果这条记忆涉及具体人物，在内容末尾用 @人物名 标注（可以多个），例如 ' +
    '[memory:save|约定|约好周末一起去看海@林夕]；这样之后可以按人物归档检索。\n' +
    '如果这条记忆属于用户本人、换一个故事也成立（比如饮食忌讳、称呼偏好），' +
    '在内容末尾加 @通用，它会跨故事跟随。\n' +
    '值得记的时机：关系出现里程碑（告白、决裂、重大转折）；用户补充了角色或世界观设定；' +
    '用户明确说出自己的偏好（称呼、雷点、剧情走向）；用户直接说「记住」「记下来」的时候。\n' +
    '只存长期有价值的事：一次性的台词、临时的心情、当前场景的细节不要存。\n' +
    '不要重复保存已经存在的记忆：同名再存就是更新内容，不再成立的记忆用删除暗号清掉。\n' +
    '暗号里的名字和内容直接写实际的话，不要写「名字」「内容」这类占位词；暗号不要解释、不要复述。';

  /** 协议块读取入口：Phase B 从 content 直接取（保持与 affectionPrompt 同款调用面） */
  function memoryProtocolPrompt() {
    return MEMORY_PROTOCOL_PROMPT;
  }

  /**
   * #rrggbb 相对亮度（WCAG 公式，sRGB 线性化）。
   * 返回亮度是否 > 0.55（亮色）；非法输入一律 false。
   * 用于在亮色差分图/底色上自动换深色描边之类的兜底。
   */
  function isLightColor(hex) {
    const m = /^#([0-9a-fA-F]{6})$/.exec(String(hex || ''));
    if (!m) return false;
    const v = parseInt(m[1], 16);
    const channels = [(v >> 16) & 255, (v >> 8) & 255, v & 255];
    let lum = 0;
    const weights = [0.2126, 0.7152, 0.0722];
    for (let i = 0; i < 3; i++) {
      const c = channels[i] / 255;
      const lin = c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      lum += weights[i] * lin;
    }
    return lum > 0.55;
  }

  function normalizeSettings(input) {
    const src = input && typeof input === 'object' ? input : {};
    const out = Object.assign({}, DEFAULT_SETTINGS);
    out.enabled = !!src.enabled;
    out.cps = clampNumber(src.cps, 8, 80, DEFAULT_SETTINGS.cps);
    out.autoAdvance = src.autoAdvance === undefined ? true : !!src.autoAdvance;
    out.autoDelay = clampNumber(src.autoDelay, 0, 3000, DEFAULT_SETTINGS.autoDelay);
    out.charName = String(src.charName || DEFAULT_SETTINGS.charName).slice(0, 24);
    out.charColor = /^#[0-9a-f]{6}$/i.test(String(src.charColor || ''))
      ? String(src.charColor)
      : DEFAULT_SETTINGS.charColor;
    out.charMode = ['none', 'silhouette', 'image'].indexOf(src.charMode) >= 0
      ? src.charMode
      : 'none';
    // 角色图片允许本地上传的 data URL；比背景图低一档，控制单条 settings 的
    // 体积（popup 打开/每次热更都要读整包，图太大又慢又占内存）。
    out.charImage = normImageSrc(src.charImage, 4000000);
    out.charSlot = src.charSlot === undefined ? true : !!src.charSlot;
    out.bgImage = normImageSrc(src.bgImage, 5000000);
    // 多背景当前场景 id（0.7）：指向 dshgal.bgs.v1 场景库里的某一项；
    // '' = 无背景（也兼容旧版「bgImage 直填地址、没有场景库」的用法）
    out.bgs = String(src.bgs == null ? '' : src.bgs).trim().slice(0, 64);
    out.themeColor = /^#[0-9a-f]{6}$/i.test(String(src.themeColor || ''))
      ? String(src.themeColor)
      : DEFAULT_SETTINGS.themeColor;
    // 舞台底色：与 themeColor 一样只认 #rrggbb；夜景默认 #070b12
    out.stageColor = /^#[0-9a-f]{6}$/i.test(String(src.stageColor || ''))
      ? String(src.stageColor)
      : DEFAULT_SETTINGS.stageColor;
    // 表情差分图：只保留 12 个固定键；值口径与 charImage 一致（http(s)/data:image），
    // 单张上限 2,000,000，旧存档里缺的新键会补成空串（= 回退普通立绘）。
    out.emotionImages = normalizeEmotionImages(src.emotionImages);
    out.autoCloseDialogue = src.autoCloseDialogue === undefined
      ? true
      : !!src.autoCloseDialogue;
    out.importHistory = src.importHistory === undefined ? true : !!src.importHistory;
    out.rpPrompt = String(src.rpPrompt === undefined ? DEFAULT_SETTINGS.rpPrompt : src.rpPrompt)
      .slice(0, 2000);
    out.minLen = clampNumber(src.minLen, 2, 40, DEFAULT_SETTINGS.minLen);
    out.maxLen = clampNumber(src.maxLen, 60, 400, DEFAULT_SETTINGS.maxLen);
    out.hold = clampNumber(src.hold, 0, 200, DEFAULT_SETTINGS.hold);
    out.extractActions = src.extractActions === undefined ? true : !!src.extractActions;
    out.alwaysTemplateOnClose = src.alwaysTemplateOnClose === undefined
      ? true
      : !!src.alwaysTemplateOnClose;
    out.contextLimit = clampNumber(src.contextLimit, 200, 6000, DEFAULT_SETTINGS.contextLimit);
    out.autoSend = src.autoSend === undefined ? true : !!src.autoSend;
    out.traces = src.traces === undefined ? true : !!src.traces;
    // 界面明暗模式：只认 dark/light，其余回 dark（舞台明暗仍由 stageColor 决定）
    out.uiTheme = src.uiTheme === 'light' ? 'light' : 'dark';
    // 立绘位置：归一化坐标 {x,y} 0..1；非法回 null（舞台用 CSS 默认位置）
    out.charPos = normalizeCharPos(src.charPos);
    // 立绘缩放（0.6.0）：0.4~2.5，非法回 1
    out.charScale = normalizeCharScale(src.charScale);
    // 好感度模式与初始值；初始值 clamp 到 [AFFECTION_MIN, AFFECTION_MAX] 并取整
    // （0.6.0：MIN=-100，上限实际不封顶——初值也允许直接填过 100）
    out.affectionEnabled = src.affectionEnabled === undefined ? false : !!src.affectionEnabled;
    out.affectionInitial = clampNumber(src.affectionInitial, AFFECTION_MIN, AFFECTION_MAX, 0);
    // 0.7.8：首条提示词附带角色立绘（默认开；关掉就恢复旧行为）
    out.injectCharImage = src.injectCharImage === undefined ? true : !!src.injectCharImage;
    // 0.8.0-preview.1 长期记忆：开关只控注入；预算 clamp 500~10000（缺省 3000）。
    // Phase B 接线用：popup 整包保存先 normalize 再落盘，没有这两行自定义值
    // 会被 DEFAULT_SETTINGS 的默认值静默冲掉。
    out.memoryEnabled = src.memoryEnabled === undefined ? true : !!src.memoryEnabled;
    out.memoryBudget = clampNumber(src.memoryBudget, 500, 10000, DEFAULT_SETTINGS.memoryBudget);
    // 1.0.0-preview.5 增量注入阈值：0~50000，0=关；非法回默认 3000
    out.memInjectEvery = clampNumber(src.memInjectEvery, 0, 50000, DEFAULT_SETTINGS.memInjectEvery);
    return out;
  }

  /* 多背景场景库（0.7）：dshgal.bgs.v1 的统一形状 {version:1, items:[{id,name,src}]}。
     图片本体放独立 storage 键而不塞进 settings——settings 每次 popup 编辑/舞台
     热更都要整包读写，几 MB 的背景图塞进去会拖慢每一条设置变更。
     规则：最多 12 个场景；id 缺失/重复时按 base-N 生成补齐；name 缺省「场景N」；
     src 口径与 bgImage 一致（http(s)/data:image，单张 5,000,000 字符上限）。
     非法输入一律回空库，绝不抛错。 */
  const BGS_ITEMS_MAX = 12;
  const BGS_IMAGE_CAP = 5000000;

  function normalizeBgs(input) {
    const src = input && typeof input === 'object' ? input : {};
    const list = Array.isArray(src.items) ? src.items : [];
    const out = [];
    const used = {};
    for (let i = 0; i < list.length && out.length < BGS_ITEMS_MAX; i++) {
      const it = list[i];
      if (!it || typeof it !== 'object') continue;
      let id = String(it.id == null ? '' : it.id).trim().slice(0, 64);
      if (!id || used[id]) {
        const base = id || 'bg';
        let n = 1;
        id = base + '-' + n;
        while (used[id]) { n += 1; id = base + '-' + n; }
      }
      let name = String(it.name == null ? '' : it.name).trim().slice(0, 24);
      if (!name) name = '场景' + (out.length + 1);
      used[id] = true;
      out.push({ id: id, name: name, src: normImageSrc(it.src, BGS_IMAGE_CAP) });
    }
    return { version: 1, items: out };
  }

  function normalizeChoice(item) {
    if (!item || typeof item !== 'object') return null;
    const label = String(item.label || '').trim();
    if (!label) return null;
    const action = ['send', 'retry', 'input', 'local'].indexOf(item.action) >= 0
      ? item.action
      : 'send';
    return {
      label: label.slice(0, 80),
      action: action,
      text: String(item.text || label).slice(0, 500)
    };
  }

  function normalizeRule(rule) {
    if (!rule || typeof rule !== 'object') return null;
    const out = {
      id: String(rule.id || 'rule').slice(0, 40),
      keywords: Array.isArray(rule.keywords)
        ? rule.keywords.map(function (k) { return String(k || '').trim(); }).filter(Boolean).slice(0, 20)
        : [],
      endReasons: Array.isArray(rule.endReasons)
        ? rule.endReasons.map(String).slice(0, 20) : [],
      statuses: Array.isArray(rule.statuses)
        ? rule.statuses.map(String).slice(0, 20) : [],
      scenes: Array.isArray(rule.scenes)
        ? rule.scenes.map(String).slice(0, 20) : [],
      template: String(rule.template || '').slice(0, 500),
      templateKey: String(rule.templateKey || ''),
      choicesKey: String(rule.choicesKey || '')
    };
    if (typeof rule.blocked === 'boolean') out.blocked = rule.blocked;
    if (typeof rule.incomplete === 'boolean') out.incomplete = rule.incomplete;
    if (Array.isArray(rule.choices)) {
      out.choices = rule.choices.map(normalizeChoice).filter(Boolean).slice(0, 6);
    }
    return out;
  }

  function normalizePrompts(input) {
    const src = input && typeof input === 'object' ? input : {};
    const items = Array.isArray(src.items) ? src.items : [];
    const out = [];
    for (let i = 0; i < items.length && out.length < 30; i++) {
      const it = items[i];
      if (!it || typeof it !== 'object') continue;
      const label = String(it.label || '').trim();
      const text = String(it.text || '').trim();
      if (!label && !text) continue;
      out.push({
        id: String(it.id || ('p' + out.length)).slice(0, 40),
        label: (label || text).slice(0, 40),
        text: (text || label).slice(0, 500)
      });
    }
    return out.length ? out : DEFAULT_PROMPTS.map(function (p) {
      return { id: p.id, label: p.label, text: p.text };
    });
  }

  function normalizeScripts(input) {
    const src = input && typeof input === 'object' ? input : {};
    const out = { version: 2, templates: {}, choices: {}, rules: [] };
    const srcTemplates = src.templates && typeof src.templates === 'object' ? src.templates : {};
    ['close-normal', 'cut', 'blocked-only', 'blocked-tail', 'retracted', 'network'].forEach(function (key) {
      const fallback = DEFAULT_SCRIPTS.templates[key];
      const value = srcTemplates[key];
      if (Array.isArray(value)) {
        const lines = value.map(function (v) { return String(v || '').trim(); }).filter(Boolean);
        out.templates[key] = lines.length ? lines : fallback.slice();
      } else if (typeof value === 'string' && value.trim()) {
        out.templates[key] = [value.trim()];
      } else {
        out.templates[key] = fallback.slice();
      }
    });
    ['cut', 'blocked', 'network'].forEach(function (key) {
      const fallback = DEFAULT_SCRIPTS.choices[key];
      const value = src.choices && src.choices[key];
      if (Array.isArray(value)) {
        const items = value.map(normalizeChoice).filter(Boolean).slice(0, 6);
        out.choices[key] = items.length ? items : fallback.slice();
      } else {
        out.choices[key] = fallback.slice();
      }
    });
    const srcRules = Array.isArray(src.rules) ? src.rules : DEFAULT_SCRIPTS.rules;
    out.rules = srcRules.map(normalizeRule).filter(Boolean).slice(0, 40);
    if (src.version) out.version = Number(src.version) || 2;
    return out;
  }

  /* ---------------------------------------------------------------------------
   * 文本完整性
   * ------------------------------------------------------------------------ */

  function countFences(text) {
    let count = 0;
    let pos = text.indexOf('```');
    while (pos >= 0) {
      count += 1;
      pos = text.indexOf('```', pos + 3);
    }
    return count;
  }

  function textComplete(text) {
    const t = String(text || '').replace(/\s+$/, '');
    if (!t) return false;
    if (countFences(t) % 2 === 1) return false;
    if (/```$/.test(t)) return true;

    // markdown 的块级结尾（列表/表格/标题/引用/分隔线）本身就是完整收尾，
    // 不能因为最后一个字符不是句号就判成"半句截断"。
    const lines = t.split('\n');
    let last = '';
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].trim()) { last = lines[i].trim(); break; }
    }
    if (/^\|.*\|$/.test(last)) return true;
    if (/^(?:[-*+]|\d+[.)])\s+/.test(last)) return true;
    if (/^#{1,6}\s+/.test(last)) return true;
    if (/^>\s?/.test(last)) return true;
    if (/^-{3,}$/.test(last)) return true;

    if (/[。！？!?…~～]$/.test(t)) return true;
    if (/[”’"』」）)\]】]$/.test(t)) return true;
    if (/[.]$/.test(t)) return true;
    return false;
  }

  function refusalOnly(text) {
    const t = String(text || '').trim();
    if (!t || t.length > 240) return false;
    return BLOCKED_MARKER_RE.test(t);
  }

  /* ---------------------------------------------------------------------------
   * 平台噪音：引用标记、搜索页脚、网络错误
   * ------------------------------------------------------------------------ */

  function isArtifactLine(line) {
    const t = String(line || '').trim();
    if (!t) return false;
    for (let i = 0; i < ARTIFACT_LINE_RES.length; i++) {
      if (ARTIFACT_LINE_RES[i].test(t)) return true;
    }
    return false;
  }

  /* sanitizeText 剥表情标签时顺手记录的「最后一个合法情绪键」。
     这是模块内仅有的两处可变状态之一（另一处是 lastSeenAffectionValue），
     用途：importer.js 的 assistantText 在 content 看到页面原文之前就先调用了
     sanitizeText（表情标签到不了 content），历史接口解析
     historyTurnsFromPayload 内部同理；content 在导入完成后读
     lastSeenEmotion() 就能拿到这份历史里最后一个表情，恢复角色情绪。
     实时路径 content 会先 extractEmotion 再 sanitize，不会污染这个记录。 */
  let lastSeenEmotionValue = '';

  /** 读最后记录的情绪键；从未见过合法标签时返回空串 */
  function lastSeenEmotion() {
    return lastSeenEmotionValue;
  }

  /* sanitizeText 剥好感度标签时顺手记录的「最后一个合法 delta」（0 起步）。
     用途与 lastSeenEmotion 相同：导入路径的原始标签到不了 content，
     这里兜底记录。实时路径 content 会先 extractAffection 再 sanitize。 */
  let lastSeenAffectionValue = 0;

  /** 读最后记录的好感度 delta；从未见过合法标签时返回 0 */
  function lastSeenAffection() {
    return lastSeenAffectionValue;
  }

  /**
   * 去掉 [citation:n]、整行的 "Found N web pages" / "This response is AI-generated…"，
   * 顺手剥掉 [emotion:xxx] 表情标签（双保险：正常流程里实时/导入已先剥过一次，
   * 这里兜住漏网路径）。注意：不 trim 尾部，流式前缀对账依赖原样长度。
   */
  function sanitizeText(text, opts) {
    const src = String(text || '');
    if (!src) return '';
    const ex = extractEmotion(src, opts);
    if (ex.emotion) lastSeenEmotionValue = ex.emotion;
    // 先剥 emotion 再剥 affection（契约 §2.1）：两套标签同时出现都清干净
    const af = extractAffection(ex.text);
    if (af.found) lastSeenAffectionValue = af.delta;
    let out = af.text.replace(CITATION_RE, '');
    if (out.indexOf('\n') >= 0) {
      out = out.split('\n').filter(function (line) { return !isArtifactLine(line); }).join('\n');
    } else if (isArtifactLine(out)) {
      return '';
    }
    // 有时候平台把页脚/搜索摘要拼在同一行里，再做一次内联清理
    out = out.replace(/\bFound\s+\d+\s+web\s+pages?\.?/gi, '');
    out = out.replace(/This response is AI-generated,?\s*for reference only\.?/gi, '');
    out = out.replace(/本回答由\s*AI\s*生成[，,]\s*仅供参[考阅][。.]?/g, '');
    out = out.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    return out;
  }

  /** 整条回答是不是错误提示；是就返回 network / busy。 */
  function detectFault(text) {
    const t = String(text || '').trim();
    if (!t || t.length > 300) return '';
    for (let i = 0; i < FAULT_PATTERNS.length; i++) {
      if (FAULT_PATTERNS[i].re.test(t)) return FAULT_PATTERNS[i].kind;
    }
    return '';
  }

  /** 流式早期就出现错误前缀：先别播，等 end 一锤定音。 */
  function hasFaultSeed(text) {
    const t = String(text || '').toLowerCase();
    if (!t) return false;
    for (let i = 0; i < FAULT_SEEDS.length; i++) {
      if (t.indexOf(FAULT_SEEDS[i].toLowerCase()) >= 0) return true;
    }
    return false;
  }

  /* ---------------------------------------------------------------------------
   * 角色扮演开场白：注入标记与剥离
   * 新对话第一句由 content.js 注入成：
   *   [system_prompt]\n<rpPrompt>\n[/system_prompt]\n\n<用户原文>
   * 闭合标签是可靠边界：即使以后改了 rpPrompt 的内容，也能按标签整段剥掉。
   * 这里只做纯字符串处理，实时展示与历史导入共用。
   * ------------------------------------------------------------------------ */

  const RP_OPEN_TAG = '[system_prompt]';
  const RP_CLOSE_TAG = '[/system_prompt]';

  /**
   * 从消息文本里剥掉注入的角色扮演开场白，返回用户原文（可能为空串）。
   *   1. 开头（允许前导空白）是 [system_prompt] 且找得到 [/system_prompt]：
   *      删掉开头到闭合标签（含）的全部内容，再去掉剩余的前导空白。
   *   2. 有开头标签但没有闭合标签：只删标签本身和前导空白；其后紧跟本次的
   *      rpPrompt 才一并删掉——边界不确定时绝不能吞掉用户正文。
   *   3. 没有标签但开头就是 rpPrompt（0.4.0 旧式无标记注入）：删掉 rpPrompt。
   *   4. 其它情况原样返回。
   */
  function stripSystemPrompt(text, rpPrompt) {
    const src = String(text == null ? '' : text);
    const rp = String(rpPrompt == null ? '' : rpPrompt).trim();

    const openMatch = /^\s*\[system_prompt\]/.exec(src);
    if (openMatch) {
      const afterOpen = src.slice(openMatch[0].length);
      const closeAt = afterOpen.indexOf(RP_CLOSE_TAG);
      if (closeAt >= 0) {
        // 情形 1：闭合标签给出可靠边界，其后就是用户原文
        return afterOpen.slice(closeAt + RP_CLOSE_TAG.length).replace(/^\s+/, '');
      }
      // 情形 2：只有开头标签，边界不确定，只删标签；rp 能对上才继续删
      let rest = afterOpen.replace(/^\s+/, '');
      if (rp && rest.indexOf(rp) === 0) {
        rest = rest.slice(rp.length).replace(/^\s+/, '');
      }
      return rest;
    }

    // 情形 3：旧式无标记，开头就是开场白本身
    if (rp && src.indexOf(rp) === 0) {
      return src.slice(rp.length).replace(/^\s+/, '');
    }
    // 情形 4：没有开场白，原样返回
    return src;
  }

  /* ---------------------------------------------------------------------------
   * 已有对话导入（只读）
   * 目的：进入旧会话时把页面上已经存在的消息搬进舞台；切到另一个
   *       「1/2」回答分支时也能以页面为准重新导入。
   * 这里只做纯数据解析，DOM 抓取在 importer.js，网络请求也在那里。
   * ------------------------------------------------------------------------ */

  const HISTORY_MAX_MESSAGES = 2000;

  function historyMessageRole(message) {
    return String(
      (message && (message.role || message.sender || message.from)) || ''
    ).toLowerCase();
  }

  function historyMessageBody(message) {
    if (!message || typeof message !== 'object') return '';
    const content = message.content !== undefined
      ? message.content
      : (message.text !== undefined ? message.text : message.message);
    if (typeof content === 'string') return content;
    if (Array.isArray(content)) {
      return content.map(function (part) {
        if (typeof part === 'string') return part;
        if (part && typeof part.text === 'string') return part.text;
        if (part && typeof part.content === 'string') return part.content;
        return '';
      }).join('');
    }
    if (content && typeof content === 'object') {
      if (typeof content.text === 'string') return content.text;
      if (typeof content.content === 'string') return content.content;
    }
    return '';
  }

  function historyTimestamp(message) {
    if (!message || typeof message !== 'object') return 0;
    const keys = ['create_time', 'createTime', 'created_at', 'createdAt',
      'inserted_at', 'insertedAt', 'time', 'ts'];
    for (let i = 0; i < keys.length; i++) {
      const raw = Number(message[keys[i]]);
      if (!Number.isFinite(raw) || raw <= 0) continue;
      // 秒级时间戳（10 位）转毫秒；更大的按毫秒原样用
      return raw > 1e11 ? Math.trunc(raw) : Math.trunc(raw * 1000);
    }
    return 0;
  }

  function looksLikeHistoryMessage(item) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
    const role = item.role || item.sender || item.from;
    const hasContent = item.content !== undefined ||
      item.text !== undefined || item.message !== undefined;
    return typeof role === 'string' && role.length > 0 && role.length <= 16 && hasContent;
  }

  /**
   * 在有限深度里找「消息数组」。优先常见键名，再对未知信封做一层保守扫描；
   * 数组必须每个元素都像消息（带角色 + 内容）才认，避免把会话列表当消息。
   */
  function findHistoryMessages(node, depth) {
    if (!node || depth > 5) return null;
    if (Array.isArray(node)) {
      return node.length && node.length <= HISTORY_MAX_MESSAGES &&
        node.every(looksLikeHistoryMessage) ? node : null;
    }
    if (typeof node !== 'object') return null;
    const keys = ['messages', 'message_list', 'messageList', 'chat_messages',
      'chatMessages', 'items', 'list', 'data'];
    for (let i = 0; i < keys.length; i++) {
      if (!node[keys[i]]) continue;
      const found = findHistoryMessages(node[keys[i]], depth + 1);
      if (found) return found;
    }
    const values = Object.keys(node);
    for (let i = 0; i < values.length; i++) {
      const value = node[values[i]];
      if (!value || typeof value !== 'object') continue;
      const found = findHistoryMessages(value, depth + 1);
      if (found) return found;
    }
    return null;
  }

  /* --- 分支树重建（契约 §2.3）-------------------------------------------- */

  /** 消息节点 id：message_id / messageId / id */
  function historyNodeId(message) {
    if (!message || typeof message !== 'object') return '';
    const raw = message.message_id !== undefined ? message.message_id
      : message.messageId !== undefined ? message.messageId
      : message.id !== undefined ? message.id : '';
    const s = String(raw == null ? '' : raw).trim();
    return s || '';
  }

  /** 消息节点父 id：parent_id / parentId；没有返回空串 */
  function historyNodeParentId(message) {
    if (!message || typeof message !== 'object') return '';
    const raw = message.parent_id !== undefined ? message.parent_id
      : message.parentId !== undefined ? message.parentId : '';
    const s = String(raw == null ? '' : raw).trim();
    return s || '';
  }

  /** 在信封里找「当前叶子」id：current_message_id / currentMessageId / current_leaf_id / leaf_message_id */
  function findHistoryCurrentLeafId(node, depth) {
    if (!node || depth > 4 || Array.isArray(node) || typeof node !== 'object') return '';
    const keys = ['current_message_id', 'currentMessageId', 'current_leaf_id', 'leaf_message_id'];
    for (let i = 0; i < keys.length; i++) {
      const v = node[keys[i]];
      if (v !== undefined && v !== null && String(v).trim()) return String(v).trim();
    }
    const ownKeys = Object.keys(node);
    for (let j = 0; j < ownKeys.length; j++) {
      const child = node[ownKeys[j]];
      if (child && typeof child === 'object' && !Array.isArray(child)) {
        const found = findHistoryCurrentLeafId(child, depth + 1);
        if (found) return found;
      }
    }
    return '';
  }

  /**
   * 消息带 message_id/id + parent_id/parentId 时，按树重建当前分支：
   * 优先信封里的 current 叶子 id；没有就选 created_at/inserted_at 最大的叶子
   * （并列取靠后的），沿 parent 链回溯到根再反转。不可用（无 id、无 parent、
   * 链断）时返回 null，调用方保持线性行为。
   */
  function buildHistoryBranchChain(messages, payload) {
    if (!Array.isArray(messages) || !messages.length) return null;
    const byId = {};
    const order = [];
    let withParent = 0;
    for (let i = 0; i < messages.length; i++) {
      const m = messages[i];
      const id = historyNodeId(m);
      if (!id || byId[id]) continue;
      byId[id] = m;
      order.push(id);
      if (historyNodeParentId(m)) withParent++;
    }
    if (!order.length || !withParent) return null;

    const hasChild = {};
    for (let k = 0; k < order.length; k++) {
      const pid = historyNodeParentId(byId[order[k]]);
      if (pid && byId[pid]) hasChild[pid] = true;
    }

    let leaf = null;
    const currentId = findHistoryCurrentLeafId(payload, 0);
    if (currentId && byId[currentId]) {
      leaf = byId[currentId];
    } else {
      let bestAt = -1;
      for (let k = 0; k < order.length; k++) {
        if (hasChild[order[k]]) continue;
        const at = historyTimestamp(byId[order[k]]);
        if (at >= bestAt) { bestAt = at; leaf = byId[order[k]]; }
      }
    }
    if (!leaf) return null;

    const chain = [];
    const visited = {};
    let node = leaf;
    let guard = 0;
    while (node && guard++ <= HISTORY_MAX_MESSAGES + 10) {
      const id = historyNodeId(node);
      if (!id || visited[id]) break; // 环：截断保底
      visited[id] = true;
      chain.unshift(node);
      const pid = historyNodeParentId(node);
      node = pid && byId[pid] ? byId[pid] : null;
    }
    return chain.length ? chain : null;
  }

  /**
   * 把一条消息序列配成 {prompt, text, at, affectionDelta} 回合对。
   * 线性与树重建两条路径共用；affectionDelta 在清洗前从 assistant 原文摘出
   * 挂到对上（清洗会剥标签，事后就看不到值了）。
   */
  function historyPairsFromMessages(list, limit) {
    const pairs = [];
    let lastUser = '';
    let lastUserAt = 0;

    // 只处理尾部足够覆盖 limit 个回合的消息：1.6MB 的旧会话没必要整段
    // 跑清洗和正则，舞台最终也只显示最后 40 个回合。
    const tailStart = Math.max(0, list.length - (limit * 3 + 10));
    for (let i = tailStart; i < list.length; i++) {
      const message = list[i];
      const role = historyMessageRole(message);
      const at = historyTimestamp(message);
      const rawBody = historyMessageBody(message);
      // 清洗前先摘好感度标签：sanitizeText 会把 [affection] 剥掉，事后拿不到 delta
      const aff = extractAffection(rawBody);
      const body = sanitizeText(aff.text).trim();
      if (!body) {
        // 0.6.0：整条只有 [affection:+N] 的助手行也保留（文本空但带 delta），
        // 否则 delta 蒸发、提问悬空到下一条回答；user 行为空照旧跳过
        if (aff.found && (role === 'assistant' || role === 'bot' || role === 'ai')) {
          pairs.push({
            prompt: lastUser, text: '', at: at, promptAt: lastUserAt,
            affectionDelta: aff.delta,
            affectionCurrent: aff.current
          });
          lastUser = '';
          lastUserAt = 0;
        }
        continue;
      }

      if (role === 'user' || role === 'human') {
        lastUser = body.slice(0, 4000);
        lastUserAt = at;
        continue;
      }
      if (role !== 'assistant' && role !== 'bot' && role !== 'ai') continue;

      // 整条是平台拒绝话术 / 网络错误：不演，也不保留对应的用户提问
      if (refusalOnly(body) || detectFault(body)) {
        lastUser = '';
        lastUserAt = 0;
        continue;
      }
      // 历史里模型可能把「【选项】A/B/C」也留在了正文里；舞台历史只需要正文，
      // 选项块在导入时剥掉，避免把按钮文本当台词铺出来。
      let clean = body;
      try {
        const parsed = parseChoices(body);
        if (parsed.choices.length && parsed.text.trim()) clean = parsed.text;
      } catch (_) { /* 解析失败就保留原文 */ }
      pairs.push({
        prompt: lastUser,
        text: clean,
        at: at,
        promptAt: lastUserAt,
        affectionDelta: aff.found ? aff.delta : 0,
        affectionCurrent: aff.found ? aff.current : null
      });
      lastUser = '';
      lastUserAt = 0;
    }

    // 末尾只有提问没有回答（正在生成/历史未落盘）：保留提问，至少让用户看到自己说了什么
    if (lastUser) {
      pairs.push({
        prompt: lastUser, text: '', at: lastUserAt || 0, promptAt: lastUserAt || 0,
        affectionDelta: 0
      });
    }
    return pairs;
  }

  /**
   * 把站点的历史 JSON（或任意带消息数组的信封）解析成舞台能吃的 turns。
   * 返回 { found, messages, pairs, turns, branched? }：
   *   pairs = [{prompt, text, at, affectionDelta}]，
   *   turns = [{role, text, at}]（user + assistant 交替；assistant 行带 affectionDelta）。
   *
   * 规则：
   * - 只认 user/human 与 assistant/bot/ai，system/tool 忽略。
   * - 消息带 message_id/id + parent_id/parentId 时按树重建当前分支（见
   *   buildHistoryBranchChain），没有 parent 字段时保持线性行为。
   * - 每条 assistant 消息配最近一条 user 提问；没有提问的（历史被截断）也保留。
   * - 平台拒绝话术 / 网络错误提示不导入；对应的用户提问一并丢弃，避免出现
   *   「提了问却没有回答」的半个回合。
   * - 只取最后 limit 个回合（默认 40），既控制 DOM 体积也避免旧会话拖慢舞台。
   */
  function historyTurnsFromPayload(payload, options) {
    const opt = options || {};
    const limit = clampNumber(opt.limit, 2, 80, 40);
    const messages = findHistoryMessages(payload, 0);
    if (!messages) return { found: false, messages: 0, pairs: [], turns: [] };

    const branch = buildHistoryBranchChain(messages, payload);
    const list = branch || messages;
    const pairs = historyPairsFromMessages(list, limit);

    const selected = pairs.length > limit ? pairs.slice(-limit) : pairs;
    const turns = [];
    for (let i = 0; i < selected.length; i++) {
      const pair = selected[i];
      if (pair.prompt) {
        turns.push({
          role: 'user',
          text: pair.prompt,
          at: pair.promptAt || pair.at || 0,
          scene: ''
        });
      }
      if (pair.text) {
        turns.push({
          role: 'assistant',
          text: pair.text,
          at: pair.at || 0,
          scene: '',
          affectionDelta: pair.affectionDelta || 0,
          affectionCurrent: pair.affectionCurrent || null
        });
      } else if (pair.affectionDelta || pair.affectionCurrent != null) {
        // 0.6.0：纯标签回复保 delta（文本留空；舞台 setHistory 会跳过空行，
        // 但 affectionFromTurns 恢复好感度时能吃到这条挂载的 delta）
        // 0.7.0：纯标签也保自报值 current，导入矫正要用
        turns.push({
          role: 'assistant',
          text: '',
          at: pair.at || 0,
          scene: '',
          affectionDelta: pair.affectionDelta,
          affectionCurrent: pair.affectionCurrent
        });
      }
    }
    const result = { found: true, messages: list.length, pairs: selected, turns: turns };
    if (branch) result.branched = true;
    return result;
  }

  /**
   * 对话指纹：舞台用它判断「页面上的消息有没有变」。
   * 变体切换通常只改最后一条回答，前缀可能很长，所以首尾各取一段 + 长度。
   */
  function historySignature(turns) {
    const list = Array.isArray(turns) ? turns : [];
    let hash = 2166136261;
    let total = 0;
    for (let i = 0; i < list.length; i++) {
      const t = list[i] || {};
      const text = String(t.text || '');
      total += text.length;
      const sample = String(t.role || '') + '\u0001' +
        text.slice(0, 80) + '\u0001' + text.slice(-80) + '\u0001' + text.length;
      for (let j = 0; j < sample.length; j++) {
        hash ^= sample.charCodeAt(j);
        hash = Math.imul(hash, 16777619);
      }
    }
    return list.length + '-' + total + '-' + (hash >>> 0).toString(36);
  }

  /* ---------------------------------------------------------------------------
   * 深流存档合并（契约 §2.2）
   * 以页面为锚：DOM 第一段 user 提问在存档里最后一次匹配的位置之前的记录
   * 才能当前缀，DOM 整体接在后面（DOM 是当前分支的真相）。页面只渲染了
   * 最后一答、或文本被清洗/截断时，退而用 DOM 第一条 assistant 正文匹配。
   * ------------------------------------------------------------------------ */

  const ARCHIVE_MAX_RECORDS = 500;  // 最多处理 500 条，防止深流长会话拖垮舞台
  const ARCHIVE_TEXT_CAP = 20000;   // 单条回答截断（与 importer.MAX_TEXT 一致）
  const ARCHIVE_PROMPT_CAP = 4000;  // 单条提问截断（与镜像存储一致）

  /**
   * 深流记录的统一解析（background 解码下载 JSON 后、popup 导入文件后共用）：
   * 支持单条记录对象、记录数组、深流全量导出 {app:'dsh-stream-archive',records:[...]}。
   * 只保留有 sessionId + 非空 text 的记录，字段统一为
   * {id,sessionId,promptText,text,createdAt,endedAt,status,blocked}；非法返回 []。
   */
  function archiveRecordsFromPayload(payload) {
    let list = null;
    if (Array.isArray(payload)) {
      list = payload;
    } else if (payload && typeof payload === 'object') {
      if (Array.isArray(payload.records)) list = payload.records;
      else if (payload.data && Array.isArray(payload.data.records)) list = payload.data.records;
      else list = [payload]; // 单条记录对象
    }
    const out = [];
    if (!list) return out;
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
      const sessionId = String(r.sessionId == null ? '' : r.sessionId).trim();
      const text = r.text === undefined || r.text === null ? '' : String(r.text);
      if (!sessionId || !text.trim()) continue;
      out.push({
        id: String(r.id == null ? '' : r.id),
        sessionId: sessionId,
        promptText: r.promptText === undefined || r.promptText === null
          ? '' : String(r.promptText),
        text: text,
        createdAt: Number(r.createdAt) || 0,
        endedAt: Number(r.endedAt) || 0,
        status: String(r.status == null ? '' : r.status),
        blocked: !!r.blocked
      });
    }
    return out;
  }

  /**
   * 锚点对比键：剥掉注入的开场白（带 [system_prompt] 标记的整块按标签剥；
   * 旧式无标记前缀按 options.rpPrompt 剥）、[emotion]/[affection] 标签，
   * 再折叠全部空白。存档 promptText（原始请求）与 DOM 文本（页面渲染）才能对上。
   */
  function archiveAnchorKey(text, rpPrompt) {
    let s = stripSystemPrompt(String(text == null ? '' : text), rpPrompt);
    s = extractEmotion(s).text;
    s = extractAffection(s).text;
    return s.replace(/\s+/g, '');
  }

  /**
   * 锚点匹配：相等，或一方是另一方的前缀（各取前 200 字比较）。
   * DOM 文本可能被截断/清洗过，严格相等对不上。
   */
  function archiveAnchorMatch(a, b) {
    if (!a || !b) return false;
    if (a === b) return true;
    const x = a.slice(0, 200);
    const y = b.slice(0, 200);
    return x === y || x.indexOf(y) === 0 || y.indexOf(x) === 0;
  }

  /** 存档提问清洗：剥开场白（标记块/旧式 rp 前缀）、压空行、截断 */
  function cleanArchivePrompt(text, rpPrompt) {
    const s = stripSystemPrompt(String(text == null ? '' : text), rpPrompt);
    return s.replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n')
      .trim().slice(0, ARCHIVE_PROMPT_CAP);
  }

  /** 合并结果按行数截尾（保留最近），并保证从一条提问开始 */
  function capArchiveTurns(turns, maxRows) {
    let list = turns.length > maxRows ? turns.slice(turns.length - maxRows) : turns;
    if (list.length > 1 && list[0].role === 'assistant') list = list.slice(1);
    return list;
  }

  /**
   * 把深流单条记录数组与页面当前可见历史合并成舞台能吃的 turns。
   *
   * @param records  深流记录（至少 {promptText,text,createdAt}，见 archiveRecordsFromPayload）
   * @param domTurns 页面当前可见历史 [{role:'user'|'assistant', text, at?}]
   * @param options  { rpPrompt, limit } —— rpPrompt 用于剥旧式无标记开场白；
   *                 limit = 合并结果回合对数上限（默认 40，即 80 行）。
   * @returns { turns, source, archiveCount, matched, branches }
   *   - source: 'archive+dom' | 'archive' | 'dom' | 'none'
   *   - archiveCount: 清洗过滤后参与处理的存档记录数
   *   - matched: 是否找到了 DOM 锚点
   *   - branches: 前缀里被折叠的重新生成条数
   */
  function archiveRecordsToTurns(records, domTurns, options) {
    const opt = options || {};
    const rpPrompt = String(opt.rpPrompt == null ? '' : opt.rpPrompt);
    const limit = clampNumber(opt.limit, 2, 200, 40);
    const maxRows = limit * 2;
    const rawList = Array.isArray(records) ? records : [];
    const dom = (Array.isArray(domTurns) ? domTurns : []).filter(function (t) {
      return !!t && (t.role === 'user' || t.role === 'assistant') &&
        String(t.text || '').trim();
    });

    // 1) 轻量整理 + 按 createdAt 升序 + 只留最近 500 条（清洗前先限量）
    const light = [];
    for (let i = 0; i < rawList.length; i++) {
      const r = rawList[i];
      if (!r || typeof r !== 'object') continue;
      const text = String(r.text == null ? '' : r.text);
      if (!text.trim()) continue;
      light.push({
        promptRaw: String(r.promptText == null ? '' : r.promptText),
        textRaw: text,
        createdAt: Number(r.createdAt) || 0,
        endedAt: Number(r.endedAt) || 0
      });
    }
    light.sort(function (a, b) { return a.createdAt - b.createdAt; });
    const recent = light.length > ARCHIVE_MAX_RECORDS
      ? light.slice(light.length - ARCHIVE_MAX_RECORDS)
      : light;

    // 2) 清洗：affection 先摘（挂到 turn 上，事后清洗里就看不到标签了）；
    //    拒绝话术/网络错误整对丢弃；正文 sanitize + 去【选项】块；提问剥开场白
    const valid = [];
    for (let i = 0; i < recent.length; i++) {
      const r = recent[i];
      const aff = extractAffection(r.textRaw.slice(0, ARCHIVE_TEXT_CAP));
      if (refusalOnly(r.textRaw) || detectFault(r.textRaw)) continue;
      let text = sanitizeText(aff.text);
      try {
        const parsed = parseChoices(text);
        if (parsed.choices.length && parsed.text.trim()) text = parsed.text;
      } catch (_) { /* 解析失败就保留原文 */ }
      text = text.slice(0, ARCHIVE_TEXT_CAP);
      if (!text.trim()) continue;
      valid.push({
        prompt: cleanArchivePrompt(r.promptRaw, rpPrompt),
        text: text,
        delta: aff.found ? aff.delta : 0,
        key: '',
        textKey: '',
        createdAt: r.createdAt,
        at: r.endedAt || r.createdAt
      });
    }
    // 锚点 key 与 DOM 无关：archive-only 也要折叠连续同一提问的重新生成
    for (let i = 0; i < valid.length; i++) {
      valid[i].key = archiveAnchorKey(valid[i].prompt, rpPrompt);
      valid[i].textKey = archiveAnchorKey(valid[i].text, rpPrompt);
    }

    // 3) 锚点：DOM 的 user 序列在存档里做「顺序匹配」，选能对上最多后续
    //    提问的最早候选；重复短提示词（如多次“继续”）时才不会把前缀截掉。
    //    没有 user 锚点再退到 DOM 第一条 assistant 正文（取最早匹配，补最长前缀）。
    const domUserKeys = [];
    let domAssistantKey = '';
    for (let i = 0; i < dom.length; i++) {
      if (dom[i].role === 'user') {
        const k = archiveAnchorKey(dom[i].text, rpPrompt);
        if (k) domUserKeys.push(k);
      } else if (!domAssistantKey && dom[i].role === 'assistant') {
        domAssistantKey = archiveAnchorKey(dom[i].text, rpPrompt);
      }
    }
    let anchorIdx = -1;
    if (valid.length && (domUserKeys.length || domAssistantKey)) {
      if (domUserKeys.length) {
        let bestScore = -1;
        let bestIdx = -1;
        for (let i = 0; i < valid.length; i++) {
          if (!archiveAnchorMatch(valid[i].key, domUserKeys[0])) continue;
          // 从该候选往后按顺序找 DOM 的后续 user 提问，能对上越多越可信
          let score = 0;
          let pos = i;
          for (let k = 1; k < domUserKeys.length; k++) {
            let found = -1;
            for (let j = pos + 1; j < valid.length; j++) {
              if (archiveAnchorMatch(valid[j].key, domUserKeys[k])) { found = j; break; }
            }
            if (found < 0) break;
            score++;
            pos = found;
          }
          // 同分取更晚的候选：前缀更长，补更多页面外旧记录；
          // 若 DOM 自身包含中间那几次重复提问，后候选的顺序分会变低，不会重复。
          if (score > bestScore || (score === bestScore && (bestIdx < 0 || i > bestIdx))) {
            bestScore = score;
            bestIdx = i;
          }
        }
        anchorIdx = bestIdx;
      }
      if (anchorIdx < 0 && domAssistantKey) {
        for (let i = 0; i < valid.length; i++) {
          if (archiveAnchorMatch(valid[i].textKey, domAssistantKey)) { anchorIdx = i; break; }
        }
      }
    }

    // 4) 前缀 = 锚点之前的记录；连续同一 promptText（重新生成）只留最后一条
    const prefixRaw = anchorIdx >= 0 ? valid.slice(0, anchorIdx) : (dom.length ? [] : valid);
    const folded = [];
    let branches = 0;
    for (let i = 0; i < prefixRaw.length; i++) {
      const rec = prefixRaw[i];
      const prev = folded.length ? folded[folded.length - 1] : null;
      if (prev && rec.key && prev.key === rec.key) {
        folded[folded.length - 1] = rec;
        branches++;
      } else {
        folded.push(rec);
      }
    }
    const archiveTurns = [];
    for (let i = 0; i < folded.length; i++) {
      const rec = folded[i];
      if (rec.prompt) {
        archiveTurns.push({ role: 'user', text: rec.prompt, at: rec.createdAt || 0, scene: '' });
      }
      archiveTurns.push({
        role: 'assistant',
        text: rec.text,
        at: rec.at || rec.createdAt || 0,
        scene: '',
        affectionDelta: rec.delta
      });
    }

    // 5) 组装：DOM 为锚、存档补前缀；DOM 锚点没对上不硬拼，返回 DOM 原样
    if (!valid.length && !dom.length) {
      return { turns: [], source: 'none', archiveCount: 0, matched: false, branches: 0 };
    }
    if (!valid.length) {
      return { turns: dom.slice(), source: 'dom', archiveCount: 0, matched: false, branches: 0 };
    }
    if (!dom.length) {
      return {
        turns: capArchiveTurns(archiveTurns, maxRows),
        source: 'archive',
        archiveCount: valid.length,
        matched: false,
        branches: branches
      };
    }
    if (anchorIdx < 0) {
      return { turns: dom.slice(), source: 'dom', archiveCount: valid.length, matched: false, branches: 0 };
    }
    return {
      turns: capArchiveTurns(archiveTurns.concat(dom), maxRows),
      source: 'archive+dom',
      archiveCount: valid.length,
      matched: true,
      branches: branches
    };
  }

  /* ---------------------------------------------------------------------------
   * Markdown：打字阶段用的纯文本投影 / 代码围栏剥离
   * ------------------------------------------------------------------------ */

  function stripFence(text) {
    return String(text || '')
      .replace(/^\s*```[^\n]*\n?/, '')
      .replace(/\n?```\s*$/, '');
  }

  /**
   * 把 markdown 投影成"适合逐字显示的纯文本"：
   * 去标题井号、列表符、引用符、强调星号、行内 code、链接语法、表格竖线。
   * 显示完成后再由 stage 渲染真正的 markdown。
   */
  function plainText(md) {
    let t = String(md || '');
    if (/^\s*```/.test(t)) return stripFence(t);
    t = t.replace(/^#{1,6}\s+/gm, '');
    t = t.replace(/^>\s?/gm, '');
    t = t.replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, '');
    t = t.replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1');
    t = t.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
    t = t.replace(/`([^`\n]+)`/g, '$1');
    t = t.replace(/\*\*([^*\n]+)\*\*/g, '$1');
    t = t.replace(/__([^_\n]+)__/g, '$1');
    t = t.replace(/\*([^*\n]+)\*/g, '$1');
    t = t.replace(/(^|[^A-Za-z0-9])_([^_\n]+)_/g, '$1$2');
    t = t.replace(/^\s*\|?[\s:|-]{3,}\|?\s*$/gm, ''); // 表格分隔行
    t = t.replace(/^\s*\|/gm, '').replace(/\|\s*$/gm, '');
    t = t.replace(/\s*\|\s*/g, '  ');
    t = t.replace(/^\s*([-*_]\s*){3,}$/gm, '');
    return t.replace(/\n{3,}/g, '\n\n');
  }

  /* ---------------------------------------------------------------------------
   * 用户规则：关键词 / 结束原因 / 状态 优先命中
   * ------------------------------------------------------------------------ */

  /**
   * scripts.rules 按顺序匹配，第一条命中即返回。
   * 没写任何条件 key 的规则不会命中（避免空规则吞掉所有场景）。
   */
  function matchRule(scripts, ctx) {
    const rules = scripts && Array.isArray(scripts.rules) ? scripts.rules : [];
    const c = ctx || {};
    const text = String(c.text || '');
    const lower = text.toLowerCase();
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i];
      if (!r || typeof r !== 'object') continue;
      if (typeof r.blocked === 'boolean' && r.blocked !== !!c.blocked) continue;
      if (typeof r.incomplete === 'boolean' && r.incomplete !== !c.complete) continue;
      if (Array.isArray(r.endReasons) && r.endReasons.length &&
          r.endReasons.indexOf(String(c.endReason || '')) < 0) continue;
      if (Array.isArray(r.statuses) && r.statuses.length &&
          r.statuses.indexOf(String(c.status || '')) < 0) continue;
      if (Array.isArray(r.scenes) && r.scenes.length &&
          r.scenes.indexOf(String(c.scene || '')) < 0) continue;
      if (Array.isArray(r.keywords) && r.keywords.length) {
        let hit = false;
        for (let j = 0; j < r.keywords.length; j++) {
          const k = String(r.keywords[j] || '').toLowerCase();
          if (k && lower.indexOf(k) >= 0) { hit = true; break; }
        }
        if (!hit) continue;
      }
      // 没有任何条件字段的规则不命中
      const hasCond = (Array.isArray(r.keywords) && r.keywords.length) ||
        (Array.isArray(r.endReasons) && r.endReasons.length) ||
        (Array.isArray(r.statuses) && r.statuses.length) ||
        (Array.isArray(r.scenes) && r.scenes.length) ||
        typeof r.blocked === 'boolean' || typeof r.incomplete === 'boolean';
      if (!hasCond) continue;
      return {
        id: r.id || '',
        template: typeof r.template === 'string' ? r.template : '',
        templateKey: String(r.templateKey || ''),
        choices: Array.isArray(r.choices) ? r.choices : null,
        choicesKey: String(r.choicesKey || '')
      };
    }
    return null;
  }

  /* ---------------------------------------------------------------------------
   * 分段
   * ------------------------------------------------------------------------ */

  const PAIRS = {
    '）': '（', ')': '(', '】': '【', ']': '[', '」': '「', '』': '『', '”': '“'
  };
  const OPENERS = '（(【[「『“';
  const CLOSERS = '）)】]」』”';

  /**
   * 返回"从哪个位置开始不能再切"的偏移；-1 表示没有未闭合结构。
   * 未闭合的代码围栏、括号、引号一律保护，避免把半个结构显示出去。
   */
  function findProtectedStart(text) {
    if (!text) return -1;
    const stack = [];
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (OPENERS.indexOf(ch) >= 0) {
        stack.push({ ch: ch, idx: i });
      } else if (PAIRS[ch]) {
        const want = PAIRS[ch];
        for (let j = stack.length - 1; j >= 0; j--) {
          if (stack[j].ch === want) {
            stack.length = j;
            break;
          }
        }
      }
    }

    let fenceStart = -1;
    if (countFences(text) % 2 === 1) {
      let pos = text.indexOf('```');
      let last = -1;
      while (pos >= 0) {
        last = pos;
        pos = text.indexOf('```', pos + 3);
      }
      fenceStart = last;
    }

    const bracketStart = stack.length ? stack[0].idx : -1;
    if (fenceStart < 0) return bracketStart;
    if (bracketStart < 0) return fenceStart;
    return Math.min(fenceStart, bracketStart);
  }

  /**
   * 在 [from, limit) 里找最早的安全切点。
   * 返回 { at, end, kind }，end 为独占下标（包含边界标点）。
   * 代码围栏内部一律不切：未闭合的围栏由 findProtectedStart 兜住，
   * 已闭合的围栏则要在这里跳过，否则换行会被当成段边界，把代码切碎。
   */
  function findBoundary(text, from, limit) {
    let inFence = countFences(text.slice(0, from)) % 2 === 1;
    for (let i = from; i < limit; i++) {
      if (text.startsWith('```', i)) {
        inFence = !inFence;
        i += 2;
        continue;
      }
      if (inFence) continue;
      const ch = text[i];
      if (ch === '\n') {
        let j = i + 1;
        while (j < limit && text[j] === '\n') j++;
        return { at: i, end: j, kind: j - i > 1 ? 'paragraph' : 'line' };
      }
      if ('。！？!?…'.indexOf(ch) >= 0) {
        let j = i + 1;
        while (j < limit && '。！？!?…'.indexOf(text[j]) >= 0) j++;
        while (j < limit && CLOSERS.indexOf(text[j]) >= 0) j++;
        return { at: i, end: j, kind: 'sentence' };
      }
      if (ch === '；' || ch === ';') {
        return { at: i, end: i + 1, kind: 'semicolon' };
      }
    }
    return null;
  }

  /** 超长段在逗号/空格处强切，且不劈开代理对。 */
  function forceCut(text, from, maxLen) {
    const hard = Math.min(text.length, from + maxLen);
    const floor = from + Math.floor(maxLen * 0.4);
    for (let i = hard - 1; i > floor; i--) {
      const ch = text[i];
      if (ch === '，' || ch === ',' || ch === '、' || ch === ' ' || ch === '　') {
        return i + 1;
      }
    }
    if (hard > from && /[\uD800-\uDBFF]/.test(text[hard - 1])) return hard - 1;
    return hard;
  }

  function stripBrackets(text) {
    return String(text || '')
      .replace(/^[（(【\[]/, '')
      .replace(/[）)】\]]$/, '')
      .trim();
  }

  function isActionWord(inner) {
    const t = String(inner || '');
    if (!t || t.length > 40) return false;
    for (let i = 0; i < ACTION_WORDS.length; i++) {
      if (t.indexOf(ACTION_WORDS[i]) >= 0) return true;
    }
    return false;
  }

  /**
   * 把一段文本拆成 action / dialogue。
   * 规则（可预测优先）：
   *   - 整段就是括号 / *…* → action
   *   - 句首的连续括号 → action（哪怕括号里没有动作词）
   *   - 句尾括号 → action
   *   - 句中括号 → 留在对白里，只做行内样式
   */
  function splitActions(text, opt) {
    const out = [];
    let rest = String(text || '');
    const extract = !opt || opt.extractActions !== false;
    if (!rest.trim()) return out;
    if (!extract) {
      out.push({ type: 'dialogue', text: rest.trim() });
      return out;
    }

    const whole = rest.trim();
    if (/^[（(【\[][\s\S]{1,160}[）)】\]]$/.test(whole)) {
      out.push({ type: 'action', text: whole, inner: stripBrackets(whole), lead: true });
      return out;
    }
    if (/^\*[^*\n]{1,160}\*$/.test(whole)) {
      out.push({ type: 'action', text: whole, inner: whole.slice(1, -1).trim(), lead: true, star: true });
      return out;
    }

    let guard = 0;
    while (guard++ < 6) {
      const m = /^([（(【\[])([^）)】\]]{1,160})([）)】\]])([\s\S]*)$/.exec(rest);
      if (!m) break;
      out.push({ type: 'action', text: m[1] + m[2] + m[3], inner: m[2].trim(), lead: true });
      rest = m[4].replace(/^[\s，,、。.!！?？~～]+/, '');
    }

    if (rest.trim()) {
      const trimmed = rest.trim();
      const tail = /^([\s\S]*?)([（(【\[])([^）)】\]]{1,160})([）)】\]])\s*$/.exec(trimmed);
      // 只有句尾括号确实像动作时才拆；否则保留在句内
      if (tail && tail[1].trim() && (isActionWord(tail[3]) || tail[1].trim().length >= 4)) {
        out.push({ type: 'dialogue', text: tail[1].trim() });
        out.push({ type: 'action', text: tail[2] + tail[3] + tail[4], inner: tail[3].trim() });
      } else {
        out.push({ type: 'dialogue', text: trimmed });
      }
    }
    return out;
  }

  function pauseFor(type, text) {
    const len = String(text || '').length;
    if (type === 'code') return 700;
    let pause = 220 + len * 18;
    if (type === 'action') pause += 500;
    if (type === 'heading' || type === 'list') pause += 120;
    if (/…/.test(text)) pause += 500;
    else if (/[！？!?]/.test(text)) pause += 200;
    return Math.min(1800, Math.round(pause));
  }

  function makeSegment(type, text, inner) {
    const clean = String(text || '').replace(/\s+$/, '');
    return {
      type: type,
      text: clean,
      inner: inner || '',
      pause: pauseFor(type, clean)
    };
  }

  function buildSegments(raw, opt) {
    const text = String(raw || '').replace(/^\n+/, '');
    if (!text.trim()) return [];
    if (/^\s*```/.test(text)) {
      return [makeSegment('code', text.replace(/\s+$/, ''))];
    }
    const body = text.replace(/\s+$/, '');
    if (/^\s*\|/.test(body)) {
      return [makeSegment('table', body)];
    }
    /* 0.7.1 多表情：正文里「独占一行的 [emotion:xxx]」拆成 emotion 段（type='emotion',
       text=规范键），其余行按原有分类递归处理。code/table 块在前面已返回、内部不拆；
       流式半截标签在 content 剥离层就没了，到不了这里。 */
    if (/\[[ \t]*emotion[ \t]*[:：]/i.test(body)) {
      const lines = body.split('\n');
      let hasSolo = false;
      for (let li = 0; li < lines.length; li++) {
        if (soloEmotionKey(lines[li].trim())) { hasSolo = true; break; }
      }
      if (hasSolo) {
        const out = [];
        let buf = [];
        for (let li = 0; li < lines.length; li++) {
          const key = soloEmotionKey(lines[li].trim());
          if (key) {
            if (buf.length) {
              const sub = buildSegments(buf.join('\n'), opt);
              for (let si = 0; si < sub.length; si++) out.push(sub[si]);
              buf = [];
            }
            const seg = makeSegment('emotion', key);
            seg.pause = 0; // 切表情不喘气，紧跟的台词自己有停顿
            out.push(seg);
          } else {
            buf.push(lines[li]);
          }
        }
        if (buf.length) {
          const tail = buildSegments(buf.join('\n'), opt);
          for (let ti = 0; ti < tail.length; ti++) out.push(tail[ti]);
        }
        return out;
      }
    }
    if (/^#{1,4}\s+/.test(body) && body.indexOf('\n') < 0) {
      return [makeSegment('heading', body.replace(/^#{1,4}\s+/, ''))];
    }
    if (/^>\s?/.test(body) && body.indexOf('\n') < 0) {
      return [makeSegment('narration', body.replace(/^>\s?/, ''))];
    }
    if (/^(?:[-*+]|\d+[.)])\s+/.test(body) && body.indexOf('\n') < 0) {
      // 保留 - / 1. 前缀，让渲染层自己决定 ul 还是 ol；打字投影会把它去掉
      return [makeSegment('list', body)];
    }
    const parts = splitActions(body, opt || {});
    return parts.map(function (p) {
      return makeSegment(p.type, p.text, p.inner);
    });
  }

  function normalizeCommitOptions(options) {
    const o = options || {};
    const hold = o.hold === undefined ? DEFAULT_SETTINGS.hold : Number(o.hold);
    return {
      ended: !!o.ended,
      hold: Math.max(0, Number.isFinite(hold) ? hold : DEFAULT_SETTINGS.hold),
      minLen: clampNumber(o.minLen, 2, 40, DEFAULT_SETTINGS.minLen),
      maxLen: clampNumber(o.maxLen, 60, 400, DEFAULT_SETTINGS.maxLen),
      extractActions: o.extractActions === undefined ? true : !!o.extractActions
    };
  }

  /**
   * 如果 from 处（跳过行首空白）是一个表格块：
   *   返回最后一行的结束下标（不含换行）；不是表格返回 -1；表格还没写完（尾行没换行）返回 -2。
   */
  function tableBlockEnd(text, from) {
    let i = from;
    while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
    if (text[i] !== '|') return -1;
    let pos = i;
    let lastEnd = -1;
    while (pos < text.length) {
      const nl = text.indexOf('\n', pos);
      const lineEnd = nl < 0 ? text.length : nl;
      const line = text.slice(pos, lineEnd).trim();
      if (line.charAt(0) !== '|') break;
      lastEnd = lineEnd;
      if (nl < 0) return -2; // 表格还没结束
      pos = nl + 1;
    }
    return lastEnd;
  }

  /**
   * 从"尚未提交的缓冲文本"里切出完整段。
   * 增量调用：返回 { segments, consumed }，调用方把 consumed 从缓冲里丢掉。
   * ended=false 时永远保留尾部 hold 字，等下一块或流结束再切。
   */
  function commit(pending, options) {
    const opt = normalizeCommitOptions(options);
    const total = String(pending || '').length;
    const segments = [];
    let index = 0;

    while (index < total) {
      // 表格整块保护：内部换行不能当段边界，否则表头/分隔行/数据行会被拆成三条台词
      const tableEnd = tableBlockEnd(pending, index);
      if (tableEnd === -2) {
        if (!opt.ended) break; // 表还没写完，先憋住
        pushBuilt(segments, pending.slice(index), opt);
        index = total;
        continue;
      }
      if (tableEnd >= 0) {
        let after = tableEnd;
        while (after < total && pending[after] === '\n') after++;
        const hasMore = after < total && /\S/.test(pending.slice(after));
        if (!hasMore && !opt.ended) break;
        pushBuilt(segments, pending.slice(index, tableEnd), opt);
        index = hasMore ? after : total;
        continue;
      }

      const safeEnd = opt.ended ? total : Math.max(index, total - opt.hold);
      if (safeEnd <= index) break;

      const protectedAt = opt.ended ? -1 : findProtectedStart(pending.slice(index));
      const limit = protectedAt >= 0 ? Math.min(safeEnd, index + protectedAt) : safeEnd;
      if (limit <= index) break;

      const boundary = findBoundary(pending, index, limit);
      if (!boundary) break;

      let end = boundary.end;
      // 句末标点（。！？…）本身就是天然气泡边界，哪怕只有两个字也保留；
      // 只有分号/换行这种"从句级"边界才按 minLen 合并，避免切出碎片。
      const canMerge = boundary.kind !== 'sentence' && boundary.kind !== 'paragraph';
      if (canMerge && end - index < opt.minLen) {
        // 下一段开头就是表格时不能合并，否则会把表头并进上一句
        const nextIsTable = tableBlockEnd(pending, end) !== -1;
        const next = nextIsTable ? null : findBoundary(pending, end, limit);
        if (next && next.end - index <= opt.maxLen) end = next.end;
      }
      if (end - index > opt.maxLen) end = forceCut(pending, index, opt.maxLen);
      if (end <= index) end = index + 1;

      pushBuilt(segments, pending.slice(index, end), opt);
      index = end;
    }

    if (opt.ended) {
      const rest = pending.slice(index);
      if (rest.trim()) pushBuilt(segments, rest, opt);
      index = total;
    }

    return { segments: segments, consumed: index };
  }

  function pushBuilt(out, raw, opt) {
    const built = buildSegments(raw, opt);
    for (let i = 0; i < built.length; i++) out.push(built[i]);
  }

  /* ---------------------------------------------------------------------------
   * 选项解析
   * ------------------------------------------------------------------------ */

  function makeChoice(label) {
    return { label: label, action: 'send', text: label };
  }

  /**
   * 支持两种约定：
   *   【选项】
   *   A. ……
   *   B. ……
   * 以及 <choices>…</choices>（每行一条或 JSON 数组）。
   * 返回去掉选项块之后的正文。
   */
  function parseChoices(text) {
    const src = String(text || '');
    const tag = /<choices>([\s\S]*?)<\/choices>/i.exec(src);
    if (tag) {
      let items = [];
      const body = tag[1].trim();
      try {
        const arr = JSON.parse(body);
        if (Array.isArray(arr)) items = arr.map(function (v) { return String(v || '').trim(); });
      } catch (_) { /* 不是 JSON，按行解析 */ }
      if (!items.length) {
        items = body.split('\n')
          .map(function (line) { return line.replace(/^\s*(?:[-*·]|\d+[.、)）])\s*/, '').trim(); })
          .filter(Boolean);
      }
      items = items.filter(Boolean).slice(0, 6);
      if (items.length >= 2) {
        const cleaned = (src.slice(0, tag.index) + src.slice(tag.index + tag[0].length)).trim();
        return { text: cleaned, choices: items.map(makeChoice) };
      }
    }

    const markerRe = /【选项】|\[选项\]/g;
    let last = null;
    let m;
    while ((m = markerRe.exec(src))) last = m;
    if (!last) return { text: src, choices: [] };

    const after = src.slice(last.index + last[0].length);
    const block = after.split(/\n\s*\n/)[0];
    const items = block.split('\n').map(function (line) {
      const hit = /^\s*(?:[-*·]|[A-Da-d1-9][.、)）])\s*(.+?)\s*$/.exec(line);
      return hit ? hit[1].trim() : '';
    }).filter(Boolean).slice(0, 6);

    if (items.length < 2) return { text: src, choices: [] };
    return { text: src.slice(0, last.index).replace(/\s+$/, ''), choices: items.map(makeChoice) };
  }

  /* ---------------------------------------------------------------------------
   * 结束判定
   * ------------------------------------------------------------------------ */

  /**
   * @param record 深流广播的 record（只要有 status/endReason/blocked/text/createdAt/endedAt 即可）
   * @param ctx    { complete?, domAlive?, now?, force? }
   * @returns { scene, templateKey, choicesKey, reason }
   *   scene: normal | close-normal | cut | cut-soft | blocked-only | blocked-tail | user-stop
   */
  function classifyEnd(record, ctx) {
    const r = record || {};
    const c = ctx || {};
    const text = String(r.text || '');
    const complete = typeof c.complete === 'boolean' ? c.complete : textComplete(text);
    const reason = String(r.endReason || '');
    const status = String(r.status || '');
    const now = Number(c.now) || Date.now();
    const elapsed = Math.max(0, now - (Number(r.createdAt) || now));

    if (c.force) {
      return { scene: c.force, templateKey: templateKeyFor(c.force), choicesKey: choicesKeyFor(c.force), reason: reason };
    }

    if (r.blocked) {
      if (refusalOnly(text)) {
        return { scene: 'blocked-only', templateKey: 'blocked-only', choicesKey: 'blocked', reason: reason };
      }
      return { scene: 'blocked-tail', templateKey: 'blocked-tail', choicesKey: 'blocked', reason: reason };
    }

    if (status === 'interrupted') {
      if (reason === 'xhr-abort' && elapsed < 3000) {
        return { scene: 'user-stop', templateKey: '', choicesKey: '', reason: reason };
      }
      return { scene: 'cut', templateKey: 'cut', choicesKey: 'cut', reason: reason };
    }

    if (reason === 'sse-close' || reason === 'stream-end' || reason === 'protocol-end') {
      if (!complete) {
        return { scene: 'cut', templateKey: 'cut', choicesKey: 'cut', reason: reason };
      }
      return { scene: 'close-normal', templateKey: 'close-normal', choicesKey: '', reason: reason };
    }

    if (c.domAlive === false && !complete) {
      return { scene: 'cut', templateKey: 'cut', choicesKey: 'cut', reason: reason };
    }
    if (!complete) {
      return { scene: 'cut-soft', templateKey: 'cut', choicesKey: 'cut', reason: reason };
    }
    return { scene: 'normal', templateKey: '', choicesKey: '', reason: reason };
  }

  function templateKeyFor(scene) {
    if (scene === 'close-normal') return 'close-normal';
    if (scene === 'blocked-only') return 'blocked-only';
    if (scene === 'blocked-tail') return 'blocked-tail';
    if (scene === 'cut' || scene === 'cut-soft') return 'cut';
    return '';
  }

  function choicesKeyFor(scene) {
    if (scene === 'cut' || scene === 'cut-soft') return 'cut';
    if (scene === 'blocked-only' || scene === 'blocked-tail') return 'blocked';
    return '';
  }

  /* ---------------------------------------------------------------------------
   * 剧本
   * ------------------------------------------------------------------------ */

  function pickTemplate(scripts, key, random) {
    const set = scripts && scripts.templates && scripts.templates[key];
    if (!Array.isArray(set) || !set.length) return '';
    const rnd = typeof random === 'function' ? random() : Math.random();
    const idx = Math.min(set.length - 1, Math.max(0, Math.floor(rnd * set.length)));
    return set[idx];
  }

  function pickChoices(scripts, key) {
    const set = scripts && scripts.choices && scripts.choices[key];
    return Array.isArray(set) ? set.slice(0, 6) : [];
  }

  /* ---------------------------------------------------------------------------
   * 前情拼装
   * ------------------------------------------------------------------------ */

  /**
   * 把"被截断的正文 + 收尾模板 + 用户这次的话"拼成一条会真的发出去的文本。
   * 采用尾部优先截断：越靠近断点的内容越重要。
   */
  function composeContext(opts) {
    const o = opts || {};
    const limit = Math.max(200, Number(o.limit) || DEFAULT_SETTINGS.contextLimit);
    const raw = String(o.intercepted || '').replace(/\s+$/, '');
    const template = String(o.template || '').trim();
    const userText = String(o.userText || '').trim();
    const instruction = String(o.instruction || '请接着前一幕继续，不要复述上面的内容。').trim();

    let tail = raw;
    if (tail.length > limit) {
      tail = '……' + tail.slice(tail.length - limit);
    }

    const lines = [];
    if (tail) {
      lines.push('【前一幕｜被打断】');
      lines.push(tail);
      if (template) lines.push(template);
      if (instruction) lines.push('（' + instruction + '）');
    }
    lines.push('【继续】');
    lines.push(userText);
    return lines.join('\n');
  }

  return {
    version: VERSION,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    DEFAULT_SCRIPTS: DEFAULT_SCRIPTS,
    DEFAULT_PROMPTS: DEFAULT_PROMPTS,
    BLOCKED_MARKER_RE: BLOCKED_MARKER_RE,
    ACTION_WORDS: ACTION_WORDS,
    EMOTION_KEYS: EMOTION_KEYS,
    setExtraEmotionKeys: setExtraEmotionKeys,
    EMOTION_LEGACY_KEYS: EMOTION_LEGACY_KEYS,
    EMOTION_PROMPT: EMOTION_PROMPT,
    emotionPrompt: emotionPrompt,
    normalizeBgs: normalizeBgs,
    BGS_ITEMS_MAX: BGS_ITEMS_MAX,
    AFFECTION_MIN: AFFECTION_MIN,
    AFFECTION_MAX: AFFECTION_MAX,
    AFFECTION_DELTA_MIN: AFFECTION_DELTA_MIN,
    AFFECTION_DELTA_MAX: AFFECTION_DELTA_MAX,
    normalizeSettings: normalizeSettings,
    normalizeCharScale: normalizeCharScale,
    normalizeScripts: normalizeScripts,
    normalizePrompts: normalizePrompts,
    normalizeChoice: normalizeChoice,
    normalizeRule: normalizeRule,
    textComplete: textComplete,
    refusalOnly: refusalOnly,
    sanitizeText: sanitizeText,
    lastSeenEmotion: lastSeenEmotion,
    lastSeenAffection: lastSeenAffection,
    extractEmotion: extractEmotion,
    stripEmotionTags: stripEmotionTags,
    extractAffection: extractAffection,
    lastAffectionSelf: lastAffectionSelf,
    applyAffection: applyAffection,
    affectionBand: affectionBand,
    affectionPrompt: affectionPrompt,
    affectionFromTurns: affectionFromTurns,
    isLightColor: isLightColor,
    detectFault: detectFault,
    hasFaultSeed: hasFaultSeed,
    stripSystemPrompt: stripSystemPrompt,
    findHistoryMessages: findHistoryMessages,
    historyTurnsFromPayload: historyTurnsFromPayload,
    historySignature: historySignature,
    historyTimestamp: historyTimestamp,
    archiveRecordsFromPayload: archiveRecordsFromPayload,
    archiveRecordsToTurns: archiveRecordsToTurns,
    isArtifactLine: isArtifactLine,
    stripFence: stripFence,
    plainText: plainText,
    matchRule: matchRule,
    findProtectedStart: findProtectedStart,
    findBoundary: findBoundary,
    splitActions: splitActions,
    buildSegments: buildSegments,
    commit: commit,
    parseChoices: parseChoices,
    classifyEnd: classifyEnd,
    pickTemplate: pickTemplate,
    pickChoices: pickChoices,
    composeContext: composeContext,
    pauseFor: pauseFor,
    MEMORY_MAX: MEMORY_MAX,
    MEMORY_NAME_MAX: MEMORY_NAME_MAX,
    MEMORY_CONTENT_MAX: MEMORY_CONTENT_MAX,
    MEMORY_BUDGET_DEFAULT: MEMORY_BUDGET_DEFAULT,
    MEMORY_EVENT_STALE_DAYS: MEMORY_EVENT_STALE_DAYS,
    MEMORY_TYPES: MEMORY_TYPES,
    MEMORY_TYPE_BASE: MEMORY_TYPE_BASE,
    MEMORY_TAG_MAX: MEMORY_TAG_MAX,
    MEMORY_TAG_MAX_LEN: MEMORY_TAG_MAX_LEN,
    extractMemoryActions: extractMemoryActions,
    stripMemoryTags: stripMemoryTags,
    applyMemoryActions: applyMemoryActions,
    memoryScore: memoryScore,
    sanitizeMemoryTag: sanitizeMemoryTag,
    extractMemoryTags: extractMemoryTags,
    memoryTagsOf: memoryTagsOf,
    selectMemories: selectMemories,
    archiveStaleMemories: archiveStaleMemories,
    touchMemories: touchMemories,
    memoryPrompt: memoryPrompt,
    MEMORY_PROTOCOL_PROMPT: MEMORY_PROTOCOL_PROMPT,
    memoryProtocolPrompt: memoryProtocolPrompt
  };
});
