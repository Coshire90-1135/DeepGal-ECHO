/* =============================================================================
 * DeepSeek Web Galgame化插件 · stage.js
 * 演出层：Shadow DOM 舞台 + 逐字播放器 + 交互。挂到 self.DSHGStage。
 * 只做两件页面级副作用：挂 #dshgal-root 宿主；mount 时锁页面滚动。
 * 绝不读 D:\DSHf\Plugin 的任何内容；绝不发网络请求；模型文本一律 textContent。
 * 0.2.0：markdown 渲染（打字投影 + 完成后富文本）、立绘三态、预设浮层、新对话。
 * 0.4.0：对话/评论整列水平居中；autoCloseDialogue 播完自动收对话框；
 *        themeColor UI 主色可调；charSlot 照片位；背景图改独立图层不再压控件。
 * 布局修订：transcript/选项/对话框收进 .dshgal-main 列（scene 内、char 之后），
 *          对话框/选项的出现与消失只挤压 transcript，立绘不再上下漂；
 *          大对话框改成 assistant 侧聊天气泡外形（左缘与上方气泡对齐）。
 * 页面底色/主题：跟随应用主题（body.dark / data-ds-dark-theme，含 MutationObserver）
 *          决定 is-light/is-dark；面板/文字颜色走 --dsw-alias-* 令牌继承，
 *          浅色规则排在 .has-bg 之后（有背景图也压得住），深色不写规则、观感不变。
 * 表情差分：setMeta({emotionImages,emotion}) / setEmotion(name)——image 模式按
 *          情绪键换 img.src（差分 → charImage → 照片位回退链），只换源，
 *          不动 char 容器几何与 data-action 姿势动画。
 * 0.5.0：图片立绘去框（is-image 的圆角/内阴影相框移除，object-fit 与照片位保留）；
 *        立绘自由拖动 .dshgal-char-grip 手柄（只改 left/top，charPos 归一化 0..1，
 *        onCharMove 回调，双击复位，按住 Alt 可直拖）；
 *        好感度 HUD pill setAffection（band 配色 + delta 闪烁）；
 *        空格修复（onWinKey 用 composedPath() 找 Shadow DOM 真实可编辑目标）；
 *        composer 上传按钮（create({onUpload})，只触发站点原生上传，不读文件）。
 * ========================================================================== */
(function () {
  'use strict';

  if (self.DSHGStage) return; // 防止 content script 重复注入时双份实例

  var VERSION = '1.0.0-preview.6';

  /* ---------------------------------------------------------------------------
   * 样式：整份 CSS 是一个字符串，注入 shadow root 的 <style>。
   * 所有 token 自带一份，不引用任何外部资源。
   * ------------------------------------------------------------------------ */
  var CSS = [
    /* 宿主必须自己定位：shadow 里再写 position:absolute 也是相对宿主，
       宿主没定位就会掉到 initial containing block 之外，z-index 也压不住站点。 */
    ':host{all:initial;position:absolute;inset:0;z-index:30;pointer-events:none;font-family:var(--dsw-font-family,"Segoe UI","Microsoft YaHei",system-ui,sans-serif)}',
    /* shadow 内部统一 border-box：max-width 含 padding，对话列/对话框/输入行
       才能落在同一条 820px 中心线上，不会各自多出 36px 边距 */
    '*,*::before,*::after{box-sizing:border-box}',

    /* ---------- 舞台整体：跟随应用主题的中性表面 + 收敛的品牌色微光 ----------
       设计令牌全部继承自应用 body 的 --dsw-alias-* / --ds-* 体系（自定义属性
       穿透 Shadow DOM），fallback 保留旧值，令牌缺失时观感不崩。 */
    '.dshgal-stage{',
    '  position:absolute;inset:0;pointer-events:auto;display:flex;flex-direction:column;',
    '  --dshgal-fg:var(--dsw-alias-label-primary,#d8e2f2);',
    '  --dshgal-fg-2:var(--dsw-alias-label-secondary,#a9bcd8);',
    '  --dshgal-fg-3:var(--dsw-alias-label-caption,#5f7496);',
    '  --dshgal-brand:var(--dsw-alias-brand-primary,#4c8dff);',
    '  --dshgal-brand-text:var(--dsw-alias-brand-text,#4c8dff);',
    '  --dshgal-panel:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#16263e) 88%,transparent);',
    '  --dshgal-panel-solid:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#16263e) 96%,transparent);',
    '  --dshgal-border:var(--dsw-alias-border-l2,rgba(140,170,220,.22));',
    '  --dshgal-border-soft:var(--dsw-alias-border-l1,rgba(140,170,220,.14));',
    '  --dshgal-hover:var(--dsw-alias-interactive-bg-hover,rgba(38,49,72,.1));',
    '  --dshgal-active:var(--dsw-alias-interactive-bg-active,rgba(38,49,72,.16));',
    '  --dshgal-ghost-fill:var(--dsw-alias-button-ghost-active-fill,#22345c);',
    '  --dshgal-ghost-border:var(--dsw-alias-button-ghost-active-border,#9ab8ff);',
    '  --dshgal-ghost-hover:var(--dsw-alias-button-ghost-active-hover,#2c4270);',
    '  --dshgal-ctl:var(--ds-control-height-s,32px);',
    '  --dshgal-dur:var(--ds-transition-duration,.2s);',
    '  --dshgal-ease:var(--ds-ease-in-out,cubic-bezier(.4,0,.2,1));',
    '  --dshgal-shadow:var(--dsw-shadow-lv3,0 10px 30px rgba(0,0,0,.38));',
    '  /* DeepGal-E.C.H.O. 扩展：剧场质感（v0.1.3 方案三）——暗角浓度与幕布色随主题令牌派生 */',
    '  --dshgal-vignette:.10;',
    '  --dshgal-curtain:color-mix(in srgb,var(--dsw-alias-bg-base,#070b12) 30%,transparent);',
    '  --dshgal-code-bg:var(--dsw-alias-markdown-code-block,rgba(6,10,20,.8));',
    '  --dshgal-code-inline:var(--dsw-alias-markdown-inline-code,rgba(6,10,20,.75));',
    '  --dshgal-user-bubble:var(--dsw-specific-bubble,rgba(30,40,60,.55));',
    '  --dshgal-toast-bg:var(--dsw-alias-toast-bg,rgba(16,24,40,.92));',
    '  background:',
    '    radial-gradient(1100px 640px at 12% -10%, color-mix(in srgb,var(--dshgal-brand) 8%,transparent), transparent 62%),',
    '    radial-gradient(950px 700px at 92% 108%, color-mix(in srgb,var(--dshgal-brand) 4%,transparent), transparent 60%),',
    '    var(--dsw-alias-bg-base,var(--dshgal-page,#070b12));',
    '  color:var(--dshgal-fg);overflow:hidden;overscroll-behavior:contain;',
    '  --dshgal-theme:#4c8dff;--dshgal-page:#070b12;isolation:isolate;}',
    /* 噪点退场；剧场质感（DeepGal-E.C.H.O. 扩展 v0.1.3 方案三）：暗角 + 上下幕布渐隐。
       z-index:0 与背景同层、pointer-events:none，只压背景图与底色，
       scene(1)/transcript/对话框(2)/选项(3) 全部在其上，层级关系不变 */
    '.dshgal-stage::before{',
    '  content:"";position:absolute;inset:0;z-index:0;pointer-events:none;',
    '  background:radial-gradient(120% 100% at 50% 46%, transparent 58%, rgba(0,0,0,var(--dshgal-vignette,.10)));}',
    '.dshgal-stage::after{',
    '  content:"";position:absolute;inset:0;z-index:0;pointer-events:none;',
    '  background:',
    '    linear-gradient(180deg, var(--dshgal-curtain) 0%, transparent 6%),',
    '    linear-gradient(0deg, var(--dshgal-curtain) 0%, transparent 6%);}',

    '/* ---------- 背景图层：真实子节点，压住底色、垫在所有控件之下 ---------- */',
    '.dshgal-bg{position:absolute;inset:0;z-index:0;pointer-events:none;display:none;',
    '  background:center/cover no-repeat;}',
    '.dshgal-bg.is-on{display:block}',
    '.dshgal-bg::after{', /* 上轻下重的遮罩：上方仍看得见图，底部保住对话框/composer 可读 */
    '  content:"";position:absolute;inset:0;',
    '  background:linear-gradient(180deg, rgba(0,0,0,.2), rgba(0,0,0,.3) 44%, rgba(0,0,0,.62) 76%, rgba(0,0,0,.82));}',

    '/* hide() 时只留胶囊：作者规则覆盖 UA 的 [hidden]{display:none} */',
    '.dshgal-stage[hidden]>*{display:none!important}',
    '.dshgal-stage[hidden]>.dshgal-pill{display:flex!important}',
    '/* 1.0.0 收起/上传隐藏态：根节点自己也要让位——背景/噪点/暗角全摘、',
    '   指针穿透，页面在隐藏期间可看可点可滚（滚动锁随 hide() 解除，show 再锁回）；',
    '   胶囊与 toast 显式拿回指针，是仅存的可点元素 */',
    '.dshgal-stage[hidden]{background:none;pointer-events:none;}',
    '.dshgal-stage[hidden]::before,.dshgal-stage[hidden]::after{display:none;}',
    '.dshgal-stage[hidden]>.dshgal-pill{pointer-events:auto;}',
    '/* hide 后 content 还会 toast（如上传两段式的引导提示）：is-show 期间显式',
    '   放行 toast，2.5s 计时器摘掉 is-show 后本条失效、toast 重新被藏 */',
    '.dshgal-stage[hidden]>.dshgal-toast.is-show{display:block!important;pointer-events:auto;}',

    '/* ---------- HUD：应用 IconButton/Button 的 ghost 观感 ----------',
    '   透明底 + 1px 描边，hover 才亮 interactive-bg-hover；高度对齐',
    '   --ds-control-height-s，圆角走 pill；选中态用 ghost-active 三件套 */',
    '.dshgal-hud{position:relative;z-index:3;display:flex;align-items:center;gap:8px;',
    '  padding:14px 18px;-webkit-user-select:none;user-select:none;}',
    '.dshgal-session{font-size:12.5px;letter-spacing:.06em;color:var(--dshgal-fg-3,#5f7496);',
    '  margin-right:auto;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:38vw;}',
    '.dshgal-hud button{',
    '  display:inline-flex;align-items:center;justify-content:center;appearance:none;',
    '  height:var(--dshgal-ctl);padding:0 12px;border:1px solid var(--dshgal-border);',
    '  background:transparent;color:var(--dshgal-fg-2,#a9bcd8);border-radius:calc(var(--dshgal-ctl)/2);',
    '  font-family:inherit;font-size:13px;line-height:1;font-weight:500;letter-spacing:.1em;cursor:pointer;',
    '  transition:background-color var(--dshgal-dur) var(--dshgal-ease),color var(--dshgal-dur) var(--dshgal-ease),border-color var(--dshgal-dur) var(--dshgal-ease);}',
    '.dshgal-hud button:hover{background:var(--dshgal-hover);color:var(--dshgal-fg);',
    '  border-color:var(--dshgal-border-soft)}',
    '.dshgal-hud button[aria-pressed="true"]{background:var(--dshgal-ghost-fill);color:var(--dshgal-brand-text);',
    '  border-color:var(--dshgal-ghost-border);}',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.6）：⚙ 换成文字「设置」后走默认 pill 尺寸，原方钮规则已删 */',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：⋯ 收纳菜单按钮——桌面不显示（次要按钮',
    '   照旧直排），≤720px 媒体块里放开并把 auto/newchat/scene/sider',
    '   四个按钮收进菜单（v0.1.11：会话按钮已删；v1.0.0.Prev：追赶按钮已删）。',
    '   菜单面板样式见场景浮层后面 */',
    '.dshgal-hud .dshgal-more{display:none;width:var(--dshgal-ctl);padding:0;font-size:15px;line-height:1;}',
    '/* ---------- 好感度 pill（0.5.0）：♥ 42；delta 非 0 时短暂 +3/-2 并轻微闪烁 ----------',
    '   默认 display:none，setAffection 给值才加 .is-on；setAffection(null)/{value:null}',
    '   摘掉 .is-on 隐藏（关闭好感度模式用）；value=0 是合法值，照常显示 ♥0。',
    '   颜色按 band：hate/cold 冷灰、neutral 主题色、warm/love 粉红 */',
    '.dshgal-affection{display:none;align-items:center;gap:6px;flex:none;',
    '  height:var(--dshgal-ctl);padding:0 12px;border-radius:999px;font-size:12px;letter-spacing:.04em;',
    '  border:1px solid color-mix(in srgb,var(--dshgal-aff,#4c8dff) 45%,transparent);',
    '  background:var(--dshgal-panel);color:var(--dshgal-aff,#4c8dff);}',
    /* DeepGal-E.C.H.O. 扩展：♥ pill 可点（开/关好感度曲线浮层）——pointer 光标 + hover
       描边提亮给可点暗示（底色不动：has-bg 下 hover 换底色会发透） */
    '.dshgal-affection.is-on{display:inline-flex;cursor:pointer}',
    '.dshgal-affection.is-on:hover{border-color:color-mix(in srgb,var(--dshgal-aff,#4c8dff) 80%,transparent)}',
    '.dshgal-affection .dshgal-aff-heart{font-size:12px;line-height:1}',
    '.dshgal-affection .dshgal-aff-value{white-space:nowrap}',
    '.dshgal-affection .dshgal-aff-delta{display:none;font-size:11px;opacity:.95}',
    '.dshgal-affection .dshgal-aff-delta.is-show{display:inline}',
    '/* band 是功能语义，色相保留；外壳/中性档收敛到应用令牌，max 档用应用 amber */',
    '.dshgal-affection[data-band="hate"]{--dshgal-aff:var(--dsw-alias-label-tertiary,#9fb0c8)}',
    '.dshgal-affection[data-band="cold"]{--dshgal-aff:var(--dsw-alias-label-secondary,#b6c4da)}',
    '.dshgal-affection[data-band="neutral"]{--dshgal-aff:var(--dshgal-brand,#4c8dff)}',
    '.dshgal-affection[data-band="warm"]{--dshgal-aff:#ff9db8}',
    '.dshgal-affection[data-band="love"]{--dshgal-aff:#ff7d99}',
    '/* max（好感度 > 100 专属段，0.6.0）：金瞳心动画，与 love 的粉红明显区分 */',
    '.dshgal-affection[data-band="max"]{--dshgal-aff:var(--dsw-static-amber-500,#ffd166);',
    '  border-color:color-mix(in srgb,var(--dsw-static-amber-500,#ffd166) 60%,transparent);',
    '  background:var(--dshgal-panel);text-shadow:0 0 8px rgba(255,209,102,.35)}',
    '.dshgal-affection[data-band="max"] .dshgal-aff-heart{',
    '  color:var(--dshgal-aff,#ffd166);text-shadow:0 0 6px rgba(255,209,102,.9),0 0 16px rgba(255,138,101,.6);',
    '  animation:dshgal-aff-beat 1.1s ease-in-out infinite}',
    '@keyframes dshgal-aff-beat{',
    '  0%,100%{transform:scale(1)}30%{transform:scale(1.35)}45%{transform:scale(1.1)}62%{transform:scale(1.28)}}',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.10）：撤掉 max 段爱心的 reduce-motion 守卫（同下：OS 不越权） */',
    '.dshgal-affection.is-pulse{animation:dshgal-aff-pulse .9s ease-in-out 1}',
    '@keyframes dshgal-aff-pulse{',
    '  0%,100%{transform:scale(1)}35%{transform:scale(1.12)}60%{transform:scale(.97)}}',

    '/* ---------- 场景区：左侧立绘/照片列 + 右侧 main 列（transcript/选项/对话框） ----------',
    '   立绘在 scene 内绝对定位钉死：scene 只用 padding-left 给它留位，',
    '   对话框开/关、选项出现、前情 chip 展开都改不了它的 top/left/width/height。',
    '   交互修复：保留位固定、不再乘 --dshgal-char-scale——缩放只改立绘自己的',
    '   视觉尺寸（允许溢出保留区：立绘 pointer-events:none 且压在主列之下），',
    '   transcript/对话框/输入行的 820px 中心线在缩放、拖动立绘时逐位不动 */',
    '.dshgal-scene{',
    '  position:relative;z-index:1;flex:1;display:flex;min-height:0;',
    '  --dshgal-char-w:230px;--dshgal-char-gap:4vw;--dshgal-char-vw:480px;',
    '  padding-left:calc(var(--dshgal-char-gap) + var(--dshgal-char-w));}',
    '/* main：transcript + choices + dialogue 的公共列，钉在 scene 里（char 之后）。',
    '   对话框/选项的出现与消失只在这一列内部挤压 transcript，scene 的高度始终',
    '   只由 HUD/composer 决定；立绘是 scene 内的绝对定位，完全不受影响。',
    '   列内所有块（气泡/动作行/选项/对话框）的左缘都落在这条线上 */',
    '.dshgal-main{',
    '  flex:1;min-width:0;min-height:0;max-width:min(820px,72vw);margin:0 auto;',
    '  display:flex;flex-direction:column;}',

    '/* 立绘：纯 CSS 剪影（椭圆头 + 梯形身 + 柔光）；scene 内绝对定位。',
    '   1.0.0 放大：视觉盒宽 --dshgal-char-vw 允许向右溢出保留区',
    '   （0.6.0 起就允许溢出：pointer-events:none 且压在主列之下），保留区',
    '   宽度仍由 --dshgal-char-w 决定——transcript/对话框的中心线一像素不动，',
    '   立绘放大与对话框零耦合（不影响它，也不被它影响）。',
    '   DeepGal-E.C.H.O. v0.1.4：立绘真·放大——旧上限被 scene 高度卡死（contain 模式下',
    '   人像立绘早就顶满场景，加宽无效），现在允许向上溢出 scene 240px、',
    '   压在 HUD 后面（z0 + pointer-events:none，HUD/对话框照常可点），',
    '   视觉盒加宽到 480px；保留区 230px 没动，主列布局零变化。',
    '   高度底边钉在 scene 下缘（= composer 上缘）之上，默认位置不超过上传键',
    '   所在行；各乘 --dshgal-char-scale 缩放。data-action 动画（transform/filter）照旧 */',
    '.dshgal-char{',
    '  position:absolute;bottom:0;left:var(--dshgal-char-gap);z-index:0;',
    '  width:calc(var(--dshgal-char-vw) * var(--dshgal-char-scale,1));',
    '  height:calc(min(94vh, calc(100% + 240px)) * var(--dshgal-char-scale,1));',
    '  /* DeepGal-E.C.H.O. 扩展（v0.1.8 立绘直接操作）：常开指针事件——按住立绘本体即拖、',
    '     滚轮直接缩放、轻点推进；不再依赖 Alt（is-alt 规则保留但只剩视觉意义）。',
    '     立绘在 z0，transcript/对话框压在其上的区域各归各管 */',
    '  pointer-events:auto;cursor:grab;',
    '  /* DeepGal-E.C.H.O. 扩展（v0.1.6 动画卡顿根治）：原版把 drop-shadow 挂在立绘容器上、',
    '     还带 filter .8s 过渡——立绘每动一帧整层大半径阴影都要重新光栅化',
    '     （手机满屏立绘尤甚），表情切换时 0.8s 内逐帧重算，这是「动画卡得要命」',
    '     的主因。整体删掉：影子换成 ::after 的静态地面椭圆（radial-gradient，',
    '     零重绘，见 is-image 分支），will-change 让姿势/差分动画走纯合成器 */',
    '  will-change:transform;',
    '  transition:transform .8s cubic-bezier(.22,.8,.3,1);}',
    '/* 剪影换应用中性色系（static neutral-bluish 令牌，深浅同值）：不再蓝紫荧光 */',
    '.dshgal-char::before{', /* 头 */
    '  content:"";position:absolute;left:50%;top:2%;width:34%;height:24%;',
    '  transform:translateX(-50%);border-radius:50% 50% 46% 46%;',
    '  background:linear-gradient(175deg, rgba(173,178,184,.85), rgba(97,102,107,.95) 70%);',
    '  box-shadow:inset 0 -8px 18px rgba(0,0,0,.35);}',
    '.dshgal-char::after{', /* 身：梯形肩线 */
    '  content:"";position:absolute;left:50%;top:22%;width:150%;height:86%;',
    '  transform:translateX(-50%);',
    '  clip-path:polygon(38% 0,62% 0,74% 9%,100% 100%,0 100%,26% 9%);',
    '  background:linear-gradient(180deg, rgba(129,133,140,.85), rgba(67,69,74,.96) 65%);',
    '  border-radius:14px 14px 0 0;}',
    '/* data-action：让剪影"活"一点（DeepGal-E.C.H.O. v0.1.6：只留 transform——filter 变体',
    '   会触发整层阴影重光栅化，是表情切换卡顿的直接来源）。',
    '   DeepGal-E.C.H.O. v0.1.8 表情光晕回迁：对照老插件（DSHf/Galgame stage.js）逐条核对后',
    '   确认七个 data-action 的 transform 位移/角度与老插件完全一致，僵硬感的真正',
    '   来源是 v0.1.6 连 filter 表情变体一起删了——老插件 smile/sigh/shake/frown',
    '   除了姿势还各带一圈明暗色相不同的轮廓光（容器 drop-shadow 变体），剪影',
    '   模式下光晕一没，七个动作就只剩几像素的位移差。回迁方式避开红线：',
    '   不在容器/伪元素上动 filter、drop-shadow、box-shadow（大层逐帧重光栅化）',
    '   也不做 filter 过渡，而是给 char 加一层独立光晕节点 .dshgal-char-glow',
    '   （静态 radial-gradient 底、z-index:-1 垫底），表情只切它的 opacity——',
    '   opacity 过渡走合成器，零重绘，成本远低于老插件的容器 filter 过渡；',
    '   image/slot 模式这层由 display:none 收起（image 走 img 的 filter 变体）。',
    '   强弱按老插件四档近似：smile 提亮（老件 40px rgba(120,160,255,.5)）、',
    '   sigh 收暗（26px rgba(27,58,107,.4)）、shake 偏紫强一档',
    '   （30px rgba(80,60,120,.5)）、frown 压到最暗（24px rgba(20,30,60,.6)）；',
    '   nod/lean/turn 老插件无光晕变体，维持基准档（老件常驻底光 34px/90px 的强度） */',
    '.dshgal-char[data-action="smile"]{transform:translateY(-6px) rotate(-1.2deg);}',
    '.dshgal-char[data-action="sigh"]{transform:translateY(8px);}',
    '.dshgal-char[data-action="nod"]{transform:translateY(-2px) rotate(.6deg);}',
    '.dshgal-char[data-action="shake"]{transform:rotate(1.4deg);}',
    '.dshgal-char[data-action="frown"]{transform:translateY(2px) rotate(-.8deg);}',
    '.dshgal-char[data-action="lean"]{transform:translateX(14px) rotate(2deg);}',
    '.dshgal-char[data-action="turn"]{transform:scaleX(-1) rotate(-1deg);}',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.8）：剪影表情光晕层。静态渐变底只有 opacity 会变',
    '   （0.8s 与老插件 filter 过渡同时长），过渡期间整层不重光栅化；',
    '   inset:-12% 给渐变留出衰减空间（background 会被裁在节点盒内），',
    '   pointer-events:none 保证手机端 char 作为拖拽目标时这层不拦手势 */',
    '.dshgal-char-glow{',
    '  position:absolute;inset:-12%;z-index:-1;pointer-events:none;',
    '  opacity:.55;transition:opacity .8s ease;',
    '  background:',
    '    radial-gradient(46% 36% at 50% 40%, rgba(120,160,255,.42), rgba(27,58,107,.26) 46%, transparent 74%),',
    '    radial-gradient(74% 62% at 50% 56%, rgba(80,60,120,.34), rgba(42,27,77,.28) 56%, transparent 82%);}',
    '.dshgal-char.is-image .dshgal-char-glow,',
    '.dshgal-char.is-slot .dshgal-char-glow{display:none}',
    '.dshgal-char[data-action="smile"] .dshgal-char-glow{opacity:.95}',
    '.dshgal-char[data-action="sigh"] .dshgal-char-glow{opacity:.3}',
    '.dshgal-char[data-action="nod"] .dshgal-char-glow{opacity:.55}',
    '.dshgal-char[data-action="shake"] .dshgal-char-glow{opacity:.8}',
    '.dshgal-char[data-action="frown"] .dshgal-char-glow{opacity:.22}',
    '.dshgal-char[data-action="lean"] .dshgal-char-glow{opacity:.55}',
    '.dshgal-char[data-action="turn"] .dshgal-char-glow{opacity:.55}',

    '/* 立绘图片模式：剪影伪元素退场，img 铺在容器里；容器 filter 的柔光对 img 同样生效',
    '   （DeepGal-E.C.H.O. v0.1.6：::before 退场，::after 改造成地面椭圆影——替代删掉的',
    '   容器 drop-shadow，静态 gradient 零重绘；z-index:-1 垫在 img 后面，',
    '   char 自建层叠上下文所以不会漏到舞台底色后面） */',
    '.dshgal-char.is-image::before{content:none}',
    '.dshgal-char.is-image::after{',
    '  content:"";position:absolute;left:50%;bottom:1.2%;width:60%;height:3%;',
    '  transform:translateX(-50%);border-radius:50%;z-index:-1;',
    '  background:radial-gradient(50% 50% at 50% 50%, rgba(0,0,0,.32), rgba(0,0,0,.1) 58%, transparent 76%);}',
    '/* 0.5.0 去框：is-image 原来的圆角/内阴影"相框"已移除，立绘图不带边框；',
    '   img 的 object-fit:contain 与照片位（.dshgal-char-slot）原样保留。',
    '   DeepGal-E.C.H.O. v0.1.8：img 加 transition:filter——只为承接下面四档表情光晕',
    '   变体（老插件容器 drop-shadow 的照搬）。取舍说明：img 是独立合成层',
    '   （will-change:transform 已提升，面积最大也就是立绘本体那一层，',
    '   远小于整层场景），filter 过渡只在 data-action 切换时各跑一次 0.8s，',
    '   代价是过渡期间这一层逐帧重光栅化，可控但不是零成本——若以后实测',
    '   手机端仍吃紧，把这四条 filter 变体删掉即可无损降级（剪影模式另有',
    '   .dshgal-char-glow 的纯 opacity 光晕，不受影响）。容器与剪影伪元素',
    '   一律不碰 filter/阴影过渡，v0.1.6 红线不破 */',
    '.dshgal-char-img{display:none;position:absolute;left:50%;bottom:0;transform:translateX(-50%);',
    '  object-fit:contain;max-height:100%;max-width:100%;will-change:transform;',
    '  transition:filter .8s ease;}',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.8）：图片模式表情光晕——四档 filter 变体逐字照搬老插件',
    '   （DSHf/Galgame stage.js data-action 块）。drop-shadow 贴着立绘 alpha 边缘',
    '   发光，观感与老插件容器发光一致（老插件就是把 filter 挂在包着 img 的容器上）；',
    '   nod/lean/turn 无变体、切回时 filter 过渡回默认（无光晕） */',
    '.dshgal-char[data-action="smile"] .dshgal-char-img{filter:drop-shadow(0 0 40px rgba(120,160,255,.5)) drop-shadow(0 0 90px rgba(42,27,77,.45));}',
    '.dshgal-char[data-action="sigh"] .dshgal-char-img{filter:drop-shadow(0 0 26px rgba(27,58,107,.4)) drop-shadow(0 0 70px rgba(42,27,77,.4));}',
    '.dshgal-char[data-action="shake"] .dshgal-char-img{filter:drop-shadow(0 0 30px rgba(80,60,120,.5)) drop-shadow(0 0 80px rgba(42,27,77,.5));}',
    '.dshgal-char[data-action="frown"] .dshgal-char-img{filter:drop-shadow(0 0 24px rgba(20,30,60,.6)) drop-shadow(0 0 60px rgba(10,8,30,.6));}',

    '/* 拖动/缩放手柄（0.6.0）：手柄移出 .dshgal-char、改挂 scene 下——',
    '   char 的 z-index:0 会把整个子树（含原来 z-index:4 的手柄）一起压在主列',
    '   （transcript z1 / dialogue z2 / choices z3）之下，立绘一拖进主列范围，',
    '   手柄就永远点不到，表现为「只能拖一次」。现在手柄独立成层（z-index:6），',
    '   位置由 syncGrips() 按 char 的实际几何回写；右上拖动、右下缩放 */',
    '.dshgal-char-grip{',
    '  position:absolute;z-index:6;width:22px;height:22px;',
    '  display:flex;align-items:center;justify-content:center;',
    '  appearance:none;border:1px solid var(--dshgal-border);border-radius:8px;',
    '  background:var(--dshgal-panel-solid);color:var(--dshgal-fg-2,#a9bcd8);font-size:13px;line-height:1;',
    '  cursor:grab;pointer-events:auto;opacity:.45;touch-action:none;',
    '  transition:opacity var(--dshgal-dur),border-color var(--dshgal-dur),color var(--dshgal-dur);}',
    '.dshgal-char-grip:hover,.dshgal-char-grip:focus-visible{opacity:1;',
    '  background:var(--dshgal-hover);border-color:var(--dshgal-ghost-border);color:var(--dshgal-fg)}',
    '.dshgal-char-rsz{cursor:nwse-resize}',
    '.dshgal-char-grip:active,.dshgal-stage.is-dragging .dshgal-char-grip{cursor:grabbing}',
    '.dshgal-stage.is-resizing .dshgal-char-rsz{cursor:nwse-resize}',
    '.dshgal-stage.is-alt .dshgal-char{pointer-events:auto;cursor:grab}',
    '.dshgal-stage.is-alt .dshgal-char-grip{opacity:1}',

    '/* 照片位占位框：image 模式没图/加载失败时顶上（真实节点，伪元素已让给剪影） */',
    '.dshgal-char-slot{position:absolute;inset:0;display:none;flex-direction:column;gap:8px;',
    '  align-items:center;justify-content:center;text-align:center;pointer-events:none;',
    '  border:1px dashed color-mix(in srgb,var(--dshgal-brand,#4c8dff) 45%,transparent);border-radius:18px;background:var(--dshgal-panel);}',
    '.dshgal-char.is-slot .dshgal-char-slot{display:flex}',
    '.dshgal-char.is-slot::before,.dshgal-char.is-slot::after{content:none}',
    '.dshgal-char-slot-title{font-size:12.5px;letter-spacing:.1em;color:var(--dshgal-fg-2,#8ea6c8)}',
    '.dshgal-char-slot-hint{font-size:11px;color:var(--dshgal-fg-3,#5f7496)}',

    '/* transcript：吃满 main 的剩余高度，宽随 main（max-width/居中交给 .dshgal-main 管）；',
    '   水平 padding 归零，让气泡/动作行与对话框、选项的左缘精确对齐；',
    '   滚动、顶部 mask、内容少时贴底、trim 行为全部不变 */',
    '.dshgal-transcript{',
    '  position:relative;z-index:1;flex:1;min-height:0;min-width:0;overflow-y:auto;',
    '  max-width:none;margin:0;padding:10px 0 12px;',
    '  display:flex;flex-direction:column;gap:10px;scrollbar-width:thin;',
    '  scrollbar-color:var(--scroll-color,rgba(120,150,200,.3)) transparent;mask-image:linear-gradient(180deg,transparent 0,#000 46px,#000 100%);',
    '  /* DeepGal-E.C.H.O. 扩展（v0.1.8 立绘直接操作）：transcript 盒子本身放行指针，',
    '     只有气泡/动作行/操作条等实际内容接事件——空白处按下落在立绘上，',
    '     「按住立绘即拖」才能覆盖整幅立绘（滚轮同理：悬在内容上滚记录，',
    '     悬在立绘空白处缩放立绘） */',
    '  pointer-events:none;}',
    '.dshgal-transcript>*{pointer-events:auto;}',
    '.dshgal-transcript::-webkit-scrollbar{width:6px}',
    '.dshgal-transcript::-webkit-scrollbar-thumb{background:var(--scroll-color,rgba(120,150,200,.28));border-radius:3px}',
    /* 无立绘时整个 main 列放宽（transcript 永远跟随 main 的宽），并让出立绘保留位 */
    '.dshgal-stage.no-char .dshgal-main{max-width:min(820px,86vw)}',
    '.dshgal-stage.no-char .dshgal-scene{padding-left:0}',
    /* 内容少时贴底，像聊天记录；溢出时首个子节点的 auto 边距会归零，不影响向上滚动 */
    '.dshgal-transcript>*:first-child{margin-top:auto}',

    '/* transcript 气泡：user 右对齐品牌浅底、assistant 中性卡片；',
    '   字号贴应用正文层级（气泡 15px，对话框台词 17px，meta 12-13px） */',
    '.dshgal-bubble{',
    '  max-width:78%;padding:10px 16px;border-radius:22px;font-size:15px;line-height:1.65;',
    '  white-space:pre-wrap;word-break:break-word;}',
    '.dshgal-bubble[data-role="user"]{',
    '  align-self:flex-end;color:var(--dshgal-fg);',
    '  background:color-mix(in srgb,var(--dshgal-user-bubble) 90%,transparent);',
    '  border:1px solid color-mix(in srgb,var(--dshgal-brand,#4c8dff) 25%,transparent);}',
    '.dshgal-bubble[data-role="assistant"]{',
    '  align-self:flex-start;color:var(--dshgal-fg);background:var(--dshgal-panel);',
    '  border:1px solid var(--dshgal-border-soft);}',
    '.dshgal-bubble[data-role="assistant"] .dshgal-who{',
    '  display:block;font-size:11px;letter-spacing:.12em;color:var(--dshgal-char,#9ab8ff);margin-bottom:3px;}',
    '/* 动作行与 assistant 气泡同侧（左对齐、同左缘），竖线跟品牌色；',
    '   间距交给 transcript 的 gap，不与气泡抢地方 */',
    '.dshgal-row-action{',
    '  align-self:flex-start;max-width:78%;font-style:italic;color:var(--dshgal-fg-2,#8ea6c8);font-size:13.5px;line-height:1.7;',
    '  padding:2px 12px;',
    '  border-left:2px solid color-mix(in srgb,var(--dshgal-brand,#4c8dff) 55%,transparent);',
    '  white-space:pre-wrap;}',
    '.dshgal-row-code{align-self:stretch;max-width:88%;}',
    '.dshgal-row-code pre{',
    '  margin:0;padding:10px 14px;border-radius:12px;overflow-x:auto;background:var(--dshgal-code-bg);',
    '  border:1px solid var(--dshgal-border-soft);font:12.5px/1.6 Consolas,"Courier New",monospace;',
    '  color:var(--dshgal-fg);white-space:pre;}',

    '/* ---------- markdown（渲染补充 0.2.0）---------- */',
    '/* 基调是"台词里带了点结构"，不是文档：字号贴着正文走，间距压得很小 */',
    '.dshgal-md-h1,.dshgal-md-h2,.dshgal-md-h3{',
    '  font-weight:600;color:var(--dshgal-fg);line-height:1.5;margin:3px 0 1px;}',
    '.dshgal-md-h1{font-size:1.18em;letter-spacing:.03em}',
    '.dshgal-md-h2{font-size:1.09em;letter-spacing:.02em}',
    '.dshgal-md-h3{font-size:1.02em}',
    '.dshgal-md-p{margin:0}',
    '.dshgal-md-ul,.dshgal-md-ol{margin:2px 0;padding-left:1.5em}',
    '.dshgal-md-li{margin:1px 0}',
    '.dshgal-md-quote{margin:3px 0;padding:1px 12px;',
    '  border-left:3px solid var(--dshgal-brand-text,#4c8dff);color:var(--dshgal-fg-2,#b9c6da);}',
    '.dshgal-md-quote .dshgal-md-p{font-style:italic}',
    '.dshgal-md-hr{border:0;border-top:1px solid var(--dshgal-border);margin:6px auto}',
    '.dshgal-line strong,.dshgal-bubble strong{color:var(--dshgal-fg);font-weight:600}',
    '.dshgal-md-scroll{overflow-x:auto;max-width:100%;margin:4px 0;}',
    '.dshgal-md-table{border-collapse:collapse;font-size:.9em;line-height:1.55;}',
    '.dshgal-md-table th,.dshgal-md-table td{',
    '  border:1px solid var(--dshgal-border);padding:3px 10px;text-align:left;white-space:nowrap;}',
    '.dshgal-md-table th{color:var(--dshgal-brand-text,#4c8dff);background:var(--dsw-alias-markdown-code-block-banner,rgba(20,30,52,.5));font-weight:600;}',
    '.dshgal-md-code{font-family:Consolas,"Courier New",monospace;font-size:.88em;',
    '  background:var(--dshgal-code-inline);border:none;border-radius:6px;',
    '  padding:0 5px;color:var(--dshgal-fg);}',
    '.dshgal-md-link{color:var(--dshgal-brand-text,#4c8dff);text-decoration:underline;text-underline-offset:2px;}',
    '.dshgal-md-link:hover{color:var(--dshgal-fg)}',
    'pre.dshgal-md-pre{margin:4px 0;padding:10px 14px;border-radius:12px;overflow-x:auto;',
    '  background:var(--dshgal-code-bg);border:1px solid var(--dshgal-border-soft);',
    '  font:12.5px/1.6 Consolas,"Courier New",monospace;color:var(--dshgal-fg);white-space:pre}',

    '/* ---------- 选项：住进 main，宽随列，按钮左缘与气泡对齐 ---------- */',
    '.dshgal-choices{position:relative;z-index:3;display:flex;flex-direction:column;gap:8px;',
    '  width:100%;max-width:none;margin:0;padding:4px 0;}',
    '.dshgal-choice{',
    '  appearance:none;text-align:left;width:100%;cursor:pointer;',
    '  border:1px solid var(--dshgal-border);border-left:3px solid var(--dshgal-brand,#4c8dff);',
    '  background:var(--dshgal-panel);color:var(--dshgal-fg);border-radius:12px;',
    '  padding:10px 16px;font-size:14.5px;line-height:1.5;',
    '  transition:transform .18s,background-color .18s,border-color .18s,color .18s;}',
    '.dshgal-choice:hover{background:var(--dshgal-hover);color:var(--dshgal-fg);',
    '  border-color:var(--dshgal-ghost-border);transform:translateX(2px);}',

    '/* ---------- 对话框：assistant 侧聊天气泡 ----------',
    '   不再横贯整屏：宽度随内容收放（fit-content，上限 78%），左缘与 transcript',
    '   里的 assistant 气泡、动作行、选项都在 main 的同一条左缘上；',
    '   名字牌/打字机/等待点/继续指示器/点击推进/.is-closed/data-* 全部照旧 */',
    '.dshgal-dialogue{',
    '  position:relative;z-index:2;align-self:flex-start;width:fit-content;',
    '  max-width:78%;min-width:min(240px,60%);margin:10px 0 0;cursor:pointer;',
    '  background:var(--dshgal-panel);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);',
    '  border:1px solid rgba(255,190,210,.16);',
    '  border-radius:22px;',
    '  padding:18px 18px 14px;min-height:92px;',
  '  box-shadow:var(--dshgal-shadow),inset 0 1px 0 color-mix(in srgb,var(--dshgal-brand,#4c8dff) 18%,transparent);}',
    '/* 名字牌：缎带（DeepGal-E.C.H.O. 扩展 v0.1.3 方案三）——左缘平切、右尾斜切，字距拉开 */',
    '.dshgal-nameplate{',
    '  position:absolute;top:-11px;left:16px;padding:3px 14px 3px 12px;',
    '  border-radius:2px 14px 14px 2px;',
    '  clip-path:polygon(0 0,100% 0,calc(100% - 6px) 100%,0 100%);',
    '  background:var(--dshgal-theme,var(--dshgal-brand,#4c8dff));color:var(--dsw-alias-label-primary-foreground,#fff);',
    '  border:none;font-size:12px;font-weight:500;letter-spacing:.14em;',
    '  box-shadow:0 2px 6px rgba(0,0,0,.18);}',
    '.dshgal-dialogue[data-noname] .dshgal-nameplate{display:none}',
    '/* 播完自动收起（autoCloseDialogue）；新回合开始时 setStatus 再摘掉 */',
    '.dshgal-dialogue.is-closed{display:none}',
    '/* 长台词在行内滚动封顶（42vh），composer 不会被顶出视口；',
    '   不放在对话框本体上：本体一旦 overflow 就会裁掉跨界在顶边的名字牌 */',
    '.dshgal-line{',
    '  font-size:17px;line-height:1.75;white-space:pre-wrap;word-break:break-word;min-height:30px;',
    '  max-height:min(42vh,320px);overflow-y:auto;color:var(--dshgal-fg);}',
    '.dshgal-line.is-beat{font-style:italic;color:var(--dshgal-fg-2,#8ea6c8);font-size:15px;}',
    '.dshgal-line.is-code{white-space:pre;overflow-x:auto;font:13px/1.6 Consolas,"Courier New",monospace;',
    '  color:var(--dshgal-fg);background:var(--dshgal-code-bg);padding:10px 12px;border-radius:12px;',
    '  border:1px solid var(--dshgal-border-soft);}',
    '.dshgal-line.is-heading{font-size:19px;font-weight:600;color:var(--dshgal-fg);}',
    '.dshgal-line.is-narration{font-style:italic;color:var(--dshgal-fg-2,#9db1cf);font-size:15.5px;}',

    '/* 继续指示器：右下角，缓慢跳动 */',
    '.dshgal-indicator{',
    '  position:absolute;right:16px;bottom:10px;color:var(--dshgal-char,#9ab8ff);',
    '  font-size:14px;opacity:0;pointer-events:none;transition:opacity .25s;}',
    '.dshgal-dialogue[data-state="waiting"] .dshgal-indicator{opacity:.9;',
    '  animation:dshgal-bob 1.6s ease-in-out infinite;}',
    '@keyframes dshgal-bob{0%,100%{transform:translateY(0);opacity:.55}50%{transform:translateY(4px);opacity:1}}',

    '/* thinking 三点 */',
    '.dshgal-dots{display:none;gap:7px;align-items:center;height:30px;}',
    '.dshgal-dialogue[data-state="thinking"] .dshgal-dots{display:inline-flex}',
    '/* DeepGal-E.C.H.O. 扩展（v1.0.0.Prev 思考计时）：省略号旁的秒数，随 dots 显隐联动 */',
    '.dshgal-thinksecs{font-size:11px;color:var(--dshgal-fg-3,#5f7496);letter-spacing:.05em;font-variant-numeric:tabular-nums;user-select:none;}',
    '/* DeepGal-E.C.H.O. 扩展（v0.2.x 土豆服务器）：模型迟迟不回时，10 秒后在省略号下方',
    '   冒一句角色口吻的「正在殴打土豆服务器中…」——干等三点太像卡死，这句至少说明还在等 */',
    '.dshgal-slow{display:none;margin-top:2px;font-size:12.5px;line-height:1.65;',
    '  color:var(--dshgal-fg-2,#a9bcd8);font-style:italic;letter-spacing:.02em;}',
    '.dshgal-dialogue[data-state="thinking"] .dshgal-slow:not(:empty){display:block}',
    '.dshgal-dialogue[data-state="thinking"] .dshgal-line{display:none}',
    '.dshgal-dot{width:7px;height:7px;border-radius:50%;background:var(--dshgal-fg-2,#8ea6c8);',
    '  animation:dshgal-blink 1.2s ease-in-out infinite;}',
    '.dshgal-dot:nth-child(2){animation-delay:.18s}',
    '.dshgal-dot:nth-child(3){animation-delay:.36s}',
    '@keyframes dshgal-blink{0%,100%{opacity:.25;transform:translateY(0)}40%{opacity:1;transform:translateY(-3px)}}',

    '/* ---------- composer ---------- */',
    '/* 0.8.0-preview.2 输入框加大：min-height 44→110px（约 4 行台词的 resting 高度），',
    '   max-height 140px→40vh（JS autoGrow 随内容增高，40vh 防吃满屏）；',
    '   820px 中心线 / composer-row / 选项 / 前情 chip / .is-closed 全部不动 */',
    '.dshgal-composer{position:relative;z-index:3;display:flex;flex-direction:column;',
    '  padding:12px 24px 20px;',
    '  border-top:1px solid var(--dshgal-border-soft);',
    '  box-shadow:inset 0 1px 0 color-mix(in srgb,var(--dshgal-brand,#4c8dff) 10%,transparent);}',
    '.dshgal-composer-row{display:flex;gap:10px;align-items:flex-end;',
    '  max-width:min(820px,92vw);margin:0 auto;width:100%;}',
    '.dshgal-input{',
    '  flex:1;resize:none;min-height:110px;max-height:40vh;border-radius:16px;',
    '  border:1px solid rgba(255,180,200,.16);',
    '  background:color-mix(in srgb,var(--dsw-specific-input-major,#0e1626) 88%,transparent);color:var(--dshgal-fg);',
    '  font-family:inherit;font-size:15px;line-height:1.6;padding:10px 14px;outline:none;',
    '  transition:border-color var(--dshgal-dur) var(--dshgal-ease),background-color var(--dshgal-dur) var(--dshgal-ease);}',
    '.dshgal-input::placeholder{color:var(--dshgal-fg-3,#5f7496)}',
    '.dshgal-input:focus{border-color:rgba(255,157,184,.45)}',
    '/* 发送钮（方案 C 学园手账）：蓝→紫→粉渐变胶囊 + 顶部高光，和侧栏手账皮肤同源 */',
    '.dshgal-send{',
    '  width:68px;height:38px;border-radius:999px;flex:none;cursor:pointer;border:none;',
    '  background:linear-gradient(120deg,#7fb0ff 0%,#b59dff 55%,#ff9db8 100%);',
    '  color:#fff;font-family:inherit;font-size:13px;letter-spacing:.1em;line-height:1;font-weight:500;',
    '  box-shadow:0 8px 20px rgba(180,140,220,.35),inset 0 1px 0 rgba(255,255,255,.45);',
    '  transition:transform var(--dshgal-dur) var(--dshgal-ease),box-shadow var(--dshgal-dur) var(--dshgal-ease);}',
    '.dshgal-send:hover{transform:translateY(-1px);box-shadow:0 12px 26px rgba(200,150,220,.45),inset 0 1px 0 rgba(255,255,255,.45);}',

    '/* 预设浮层：绝对定位浮在输入框上方，随列表开合（输入框加高后同步上移） */',
    '.dshgal-prompts{position:absolute;left:24px;right:24px;bottom:134px;z-index:4;display:none;',
    '  flex-direction:column;gap:6px;padding:8px;border-radius:16px;max-height:40vh;overflow-y:auto;',
    '  background:var(--dshgal-panel-solid);border:1px solid var(--dshgal-border);',
    '  box-shadow:var(--dshgal-shadow);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);}',
    '.dshgal-prompts.is-open{display:flex}',
    '.dshgal-prompt-item{appearance:none;text-align:left;cursor:pointer;',
    '  border:1px solid var(--dshgal-border-soft);border-left:3px solid var(--dshgal-brand,#4c8dff);',
    '  background:transparent;color:var(--dshgal-fg);border-radius:10px;padding:7px 12px;',
    '  font-size:13px;line-height:1.5;transition:background-color .15s,color .15s;}',
    '.dshgal-prompt-item:hover{background:var(--dshgal-hover);color:var(--dshgal-fg)}',
    '/* composer 的一排手账小钮（方案 C）：半透明纸片底 + 淡紫描边，',
    '   每颗钮前面一个发光的彩色小圆点（预设/附件蓝、语音粉、搜索紫），',
    '   悬停转成淡粉描边——和侧栏的学园手账皮肤同源 */',
    '.dshgal-prompts-btn,.dshgal-upload,.dshgal-clip,.dshgal-voice,.dshgal-search,.dshgal-draw{',
    '  display:inline-flex;align-items:center;gap:7px;appearance:none;flex:none;cursor:pointer;',
    '  height:30px;padding:0 14px;border:1px solid rgba(198,178,255,.24);color:#ece6ff;',
    '  background:linear-gradient(180deg,rgba(255,255,255,.10),rgba(255,255,255,.04));',
    '  border-radius:999px;font-size:12.5px;line-height:1;font-family:inherit;letter-spacing:.05em;',
    '  transition:background-color var(--dshgal-dur) var(--dshgal-ease),color var(--dshgal-dur) var(--dshgal-ease),border-color var(--dshgal-dur) var(--dshgal-ease);}',
    '.dshgal-prompts-btn::before,.dshgal-upload::before,.dshgal-clip::before,.dshgal-voice::before,.dshgal-search::before,.dshgal-draw::before{',
    '  content:"";width:6px;height:6px;border-radius:50%;flex:none;background:#7fb0ff;',
    '  box-shadow:0 0 8px rgba(127,176,255,.8);}',
    '.dshgal-voice::before{background:#ff9db8;box-shadow:0 0 8px rgba(255,157,184,.8)}',
    '.dshgal-search::before{background:#b59dff;box-shadow:0 0 8px rgba(181,157,255,.8)}',
    '.dshgal-prompts-btn:hover,.dshgal-upload:hover,.dshgal-clip:hover,.dshgal-voice:hover,.dshgal-search:hover,.dshgal-draw:hover{',
    '  background:rgba(255,157,184,.12);color:#fff;border-color:rgba(255,157,184,.55)}',
    /* 上传按钮（0.5.0）：与预设按钮同款，稳定文字“上传”，不用 emoji（部分环境缺字形） */
    '/* 附件按钮（0.8.0-preview.2）：📎 点开自己的 file input，选中的文件随消息',
    '   一起发（读成 dataURL 描述符，与 0.7.8 立绘同款 {dataUrl,name} 格式）。',
    '   与「上传」（触发站点原生上传入口）并列：一个管发出去的附件，一个管站内传图 */',
    '/* 🌐 搜索开：应用 toggle 选中态（ghost-active 三件套）；🎤 录音脉冲保留语义 */',
    '.dshgal-search.is-on{border-color:rgba(255,157,184,.65);color:#fff;background:rgba(255,157,184,.18);',
    '  box-shadow:0 0 14px rgba(255,157,184,.28);}',
    '.dshgal-search.is-on::before{background:#ffc2d4;box-shadow:0 0 10px rgba(255,194,212,.95)}',
  '.dshgal-ref.is-on{border-color:rgba(120,200,255,.65);color:#fff;background:rgba(120,200,255,.18);}',
  '.dshgal-ref.is-on::before{background:#9ed8ff;box-shadow:0 0 10px rgba(158,216,255,.95)}',
    '.dshgal-voice.is-recording{animation:dshgal-rec 1.2s ease-in-out infinite;',
    '  border-color:var(--dsw-static-red-400,#ff7d99);color:var(--dsw-static-red-400,#ff7d99);}',
    '@keyframes dshgal-rec{0%,100%{opacity:1}50%{opacity:.45}}',
    '/* 回合操作条（DeepGal-E.C.H.O. 扩展 v0.1.4）：每段回复末尾右对齐一行 ghost 小图标——',
    '   🔊 朗读 / 📋 复制 / 🔄 重演（只挂最后一回合）。无边框、极简、默认弱色 */',
    '.dshgal-turnbar{display:flex;gap:2px;justify-content:flex-end;margin:2px 0 6px;}',
    '.dshgal-turnbar button{appearance:none;cursor:pointer;border:none;background:transparent;',
    '  color:rgba(236,220,240,.55);border-radius:8px;padding:3px 8px;',
    '  font-size:12.5px;line-height:1.3;font-family:inherit;letter-spacing:.06em;',
    '  transition:color var(--dshgal-dur),background-color var(--dshgal-dur);}',
    '.dshgal-turnbar button:hover{background:rgba(255,157,184,.12);color:#ffc2d4}',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.6）：分支切换器 ‹ k/n ›——原版聊天 UI 的 BranchSwitcher',
    '   搬进舞台：最后一回合的操作条上左右翻看同一问题的不同回答（重演新增版本',
    '   不覆盖旧回答，旧版本随时切回）。guillemet 字符非 emoji，全平台字形稳定 */',
    '.dshgal-branch{display:inline-flex;align-items:center;gap:2px;margin-right:6px;}',
    '.dshgal-branch button{appearance:none;cursor:pointer;border:none;background:transparent;',
    '  color:rgba(236,220,240,.5);border-radius:8px;padding:3px 8px;',
    '  font-size:12.5px;line-height:1.3;font-family:inherit;',
    '  transition:color var(--dshgal-dur),background-color var(--dshgal-dur);}',
    '.dshgal-branch button:hover{background:var(--dshgal-hover);color:var(--dshgal-fg)}',
    '.dshgal-branch-label{font-size:12px;color:var(--dshgal-fg-3,#5f7496);letter-spacing:.05em;',
    '  -webkit-user-select:none;user-select:none;}',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.7）：来源条——检索路线（DeepSeek 代理/百度/OpenRouter）的',
    '   搜索结果链接，挂在 transcript 与选项之间；只展示最近一回合的命中。',
    '   chip 用实底面板色：来源条悬在场景画面上，半透明底会在亮背景下隐形；',
    '   v0.1.8 补 relative+z1——transcript/对话框/选项都是 positioned(z1~z3)，',
    '   唯独来源条 static 会画在放大后的立绘(z0 定位)层下面（实测踩坑） */',
    '.dshgal-sources{display:none;position:relative;z-index:1;flex-wrap:wrap;gap:4px;align-items:center;margin:0 0 6px;}',
    '.dshgal-sources.is-on{display:flex;}',
    /* DeepGal-E.C.H.O. 扩展：摘要 chip——默认收起时唯一可见的一枚（「搜索了 N 个网页」/
       「检索失败」），对标原版聊天的搜索折叠摘要；复用来源 chip 的实底面板色
       （悬在场景画面上，半透明底会在亮背景下隐形）+ --dshgal-border 描边 */
    '.dshgal-sources-summary{appearance:none;cursor:pointer;font-family:inherit;',
    '  font-size:12px;letter-spacing:.08em;color:var(--dshgal-fg-2,#a9bcd8);',
    '  background:var(--dshgal-panel-solid);border-radius:999px;padding:3px 10px;',
    '  border:1px solid var(--dshgal-border);-webkit-user-select:none;user-select:none;',
    '  transition:color var(--dshgal-dur) var(--dshgal-ease),',
    '  border-color var(--dshgal-dur) var(--dshgal-ease);}',
    '.dshgal-sources-summary:hover{color:var(--dshgal-fg);',
    '  border-color:var(--dshgal-ghost-border);}',
    /* DeepGal-E.C.H.O. 扩展：检索失败 chip——只有 error 项、没有有效链接时出现，不可展开，
       沿用报错 chip 的虚线语言 */
    '.dshgal-sources-summary.is-fail{cursor:default;border-style:dashed;',
    '  color:var(--dshgal-fg-3,#5f7496);}',
    '.dshgal-sources-summary.is-fail:hover{color:var(--dshgal-fg-3,#5f7496);',
    '  border-color:var(--dshgal-border);}',
    /* DeepGal-E.C.H.O. 扩展：来源明细容器——默认 max-height:0 折叠，点摘要后展开。
       只动 max-height/opacity/transform（均可合成器加速，不碰 filter/box-shadow
       这类掉帧大户）；时长走 --dshgal-dur（默认 .2s）；上限 240px 约容 5~6 行
       chip，命中再多就容器内部滚动 */
    '.dshgal-sources-list{display:flex;flex-wrap:wrap;gap:4px;width:100%;',
    '  max-height:0;opacity:0;overflow:hidden;transform:translateY(-4px);',
    '  pointer-events:none;',
    '  transition:max-height var(--dshgal-dur) var(--dshgal-ease),',
    '  opacity var(--dshgal-dur) var(--dshgal-ease),',
    '  transform var(--dshgal-dur) var(--dshgal-ease);}',
    '.dshgal-sources.is-open .dshgal-sources-list{max-height:240px;opacity:1;',
    '  transform:none;pointer-events:auto;overflow-y:auto;}',
    '.dshgal-sources a{appearance:none;cursor:pointer;text-decoration:none;',
    '  color:var(--dshgal-fg-2,#a9bcd8);background:var(--dshgal-panel-solid);border-radius:999px;',
    '  border:1px solid var(--dshgal-border);',
    '  padding:2px 9px;font-size:12px;line-height:1.4;max-width:220px;',
    '  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;',
    '  transition:color var(--dshgal-dur),border-color var(--dshgal-dur);}',
    '.dshgal-sources a:hover{color:var(--dshgal-fg);border-color:var(--dshgal-ghost-border);}',
    '.dshgal-sources-error{font-size:12px;color:var(--dshgal-fg-3,#5f7496);',
    '  background:var(--dshgal-panel-solid);border:1px dashed var(--dshgal-border);',
    '  border-radius:999px;padding:2px 10px;}',
    '/* 已选附件 chip 行（0.8.0-preview.2）：与已附图行（dshgal-attach）同款布局，',
    '   只显示文件名 + ×，窄面板 flex-wrap 不挤 */',
    '.dshgal-filechips{display:none;align-items:center;gap:8px;margin:0 auto 8px;',
    '  max-width:min(820px,92vw);width:100%;flex-wrap:wrap;}',
    '.dshgal-filechips.is-on{display:flex}',
    '.dshgal-filechips-title{flex:none;font-size:12px;letter-spacing:.05em;color:var(--dshgal-fg-2,#8ea6c8);',
    '  padding:2px 8px;border-radius:999px;border:1px solid var(--dshgal-border);',
    '  background:var(--dshgal-panel);}',
    '.dshgal-filechips-list{display:flex;gap:6px;flex-wrap:wrap;min-width:0;}',
    '.dshgal-filechip{display:inline-flex;align-items:center;gap:6px;max-width:220px;',
    '  min-width:0;border:1px solid var(--dshgal-border);border-radius:10px;',
    '  background:var(--dshgal-panel);color:var(--dshgal-fg);font-size:12px;padding:4px 8px;}',
    '.dshgal-filechip-name{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;}',
    '.dshgal-filechip-x{appearance:none;flex:none;border:0;background:transparent;color:var(--dshgal-fg-3,#5f7496);cursor:pointer;',
    '  font-family:inherit;font-size:12px;line-height:1;padding:0;}',
    '.dshgal-filechip-x:hover{color:var(--dsw-alias-state-error-primary,#ff9a9a)}',

    '/* 场景切换浮层（0.7）：HUD「场景」按钮弹出。backdrop 盖满舞台接管「点空白',
    '   关闭」，面板悬浮在 HUD 下方右侧；z-index 7/8 压过预设浮层(4)、胶囊(5)、',
    '   toast(6)，不被其他浮层盖住 */',
    '.dshgal-sceneback{position:absolute;inset:0;z-index:7;display:none;background:rgba(0,0,0,.36)}',
    '.dshgal-sceneback.is-open{display:block}',
    '.dshgal-scenelist{position:absolute;top:46px;right:12px;z-index:8;display:flex;flex-direction:column;',
    '  gap:5px;min-width:148px;max-width:300px;max-height:min(64vh,420px);overflow-y:auto;padding:10px;',
    '  border-radius:16px;background:var(--dshgal-panel-solid);border:1px solid var(--dshgal-border);',
    '  box-shadow:var(--dshgal-shadow);}',
    '.dshgal-scene-title{font-size:11px;letter-spacing:.08em;color:var(--dshgal-fg-3,#5f7496);padding:0 2px 2px;}',
    '.dshgal-scene-item{appearance:none;text-align:left;cursor:pointer;',
    '  border:1px solid var(--dshgal-border-soft);background:transparent;color:var(--dshgal-fg);',
    '  border-radius:10px;padding:7px 11px;font-size:12.5px;line-height:1.4;',
    '  overflow:hidden;text-overflow:ellipsis;white-space:nowrap;transition:background-color .15s,color .15s;}',
    '.dshgal-scene-item:hover{background:var(--dshgal-hover);color:var(--dshgal-fg)}',
    '.dshgal-scene-item.is-current{border-color:var(--dshgal-ghost-border);',
    '  background:var(--dshgal-ghost-fill);color:var(--dshgal-brand-text);}',
    '.dshgal-scene-item.is-none{border-style:dashed}',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：⋯ 菜单面板——HUD 右下弹出，收纳手机端',
    '   放不下的次要操作；z-index 8 与场景浮层同层，条目观感同场景条目 */',
    '.dshgal-moremenu{position:absolute;z-index:8;display:none;flex-direction:column;gap:5px;',
    '  min-width:132px;padding:8px;border-radius:16px;',
    '  background:var(--dshgal-panel-solid);border:1px solid var(--dshgal-border);',
    '  box-shadow:var(--dshgal-shadow);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);}',
    '.dshgal-moremenu.is-open{display:flex}',
    '.dshgal-moreitem{appearance:none;text-align:left;cursor:pointer;',
    '  border:1px solid var(--dshgal-border-soft);background:transparent;color:var(--dshgal-fg);',
    '  border-radius:10px;padding:9px 12px;font-size:13px;line-height:1.4;',
    '  font-family:inherit;transition:background-color .15s,color .15s;}',
    '.dshgal-moreitem:hover{background:var(--dshgal-hover);color:var(--dshgal-fg)}',
    '.dshgal-moreitem[aria-pressed="true"]{border-color:var(--dshgal-ghost-border);',
    '  background:var(--dshgal-ghost-fill);color:var(--dshgal-brand-text)}',
    /* DeepGal-E.C.H.O. 扩展：好感度曲线浮层——点 HUD ♥ pill 弹出本会话可见路径的好感度
       折线（内联 SVG polyline+节点+数值）。挂 stage 下，z-index 8 与场景/⋯菜单
       浮层同层；开合走 is-open + 淡入动画（transform/opacity，非 essential）。
       折线色统一走 --dshgal-aff，面板 data-band 随最新值设色（与 ♥ pill 同一
       套 band 令牌），浅色规则在下面 is-light 区 */
    '.dshgal-affcurve{position:absolute;top:46px;right:12px;z-index:8;width:320px;height:220px;',
    '  display:none;flex-direction:column;padding:12px 14px 10px;border-radius:16px;',
    '  background:var(--dshgal-panel-solid);border:1px solid var(--dshgal-border);',
    '  box-shadow:var(--dshgal-shadow);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);}',
    '.dshgal-affcurve.is-open{display:flex;animation:dshgal-affcurve-in .18s var(--dshgal-ease) both}',
    '@keyframes dshgal-affcurve-in{',
    '  from{opacity:0;transform:translateY(-6px)}to{opacity:1;transform:none}}',
    '.dshgal-affcurve-head{display:flex;align-items:baseline;gap:8px;flex:none;}',
    '.dshgal-affcurve-title{font-size:12px;letter-spacing:.08em;color:var(--dshgal-fg-2,#a9bcd8)}',
    '.dshgal-affcurve-range{margin-left:auto;font-size:11px;color:var(--dshgal-fg-3,#5f7496)}',
    '.dshgal-affcurve-plot{flex:1;min-height:0;display:none;align-items:center;justify-content:center;}',
    '.dshgal-affcurve-plot.is-on{display:flex}',
    '.dshgal-affcurve-plot svg{width:100%;height:100%;display:block}',
    '.dshgal-affcurve-empty{flex:1;display:flex;align-items:center;justify-content:center;',
    '  font-size:12.5px;color:var(--dshgal-fg-3,#5f7496)}',
    /* 折线 SVG 元素配色：全部走现有令牌，深浅主题都成立 */
    '.dshgal-affcurve-line{fill:none;stroke:var(--dshgal-aff,#4c8dff);stroke-width:2;',
    '  stroke-linejoin:round;stroke-linecap:round}',
    '.dshgal-affcurve-dot{fill:var(--dshgal-panel-solid);stroke:var(--dshgal-aff,#4c8dff);stroke-width:2}',
    '.dshgal-affcurve-val{fill:var(--dshgal-fg,#d8e2f2);font-size:11px;font-weight:600}',
    '.dshgal-affcurve-tick{fill:var(--dshgal-fg-3,#5f7496);font-size:10px}',
    '.dshgal-affcurve-axis{stroke:var(--dshgal-border);stroke-width:1}',
    /* band 配色（深色）：照抄 ♥ pill 的 data-band 令牌（浅色修正见 is-light 区） */
    '.dshgal-affcurve[data-band="hate"]{--dshgal-aff:var(--dsw-alias-label-tertiary,#9fb0c8)}',
    '.dshgal-affcurve[data-band="cold"]{--dshgal-aff:var(--dsw-alias-label-secondary,#b6c4da)}',
    '.dshgal-affcurve[data-band="neutral"]{--dshgal-aff:var(--dshgal-brand,#4c8dff)}',
    '.dshgal-affcurve[data-band="warm"]{--dshgal-aff:#ff9db8}',
    '.dshgal-affcurve[data-band="love"]{--dshgal-aff:#ff7d99}',
    '.dshgal-affcurve[data-band="max"]{--dshgal-aff:var(--dsw-static-amber-500,#ffd166)}',

    '/* 前情 chip */',
    '.dshgal-pending{display:none;flex-direction:column;margin:0 auto 10px;max-width:min(820px,92vw);width:100%;',
    '  border:1px solid var(--dshgal-border);border-radius:16px;background:var(--dshgal-panel);',
    '  overflow:hidden;}',
    '.dshgal-pending.is-open{display:flex}',
    '.dshgal-pending-head{display:flex;align-items:center;gap:8px;padding:7px 12px;cursor:pointer;',
    '  font-size:12.5px;color:var(--dshgal-fg-2,#9db1cf);-webkit-user-select:none;user-select:none;}',
    '.dshgal-pending-head:hover{color:var(--dshgal-fg)}',
    '.dshgal-pending-title{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}',
    '.dshgal-pending-arrow{font-size:10px;transition:transform .2s;}',
    '.dshgal-pending.is-expanded .dshgal-pending-arrow{transform:rotate(180deg)}',
    '.dshgal-pending-x{appearance:none;border:0;background:transparent;color:var(--dshgal-fg-3,#5f7496);cursor:pointer;',
    '  font-size:15px;padding:0 4px;line-height:1;}',
    '.dshgal-pending-x:hover{color:var(--dsw-alias-state-error-primary,#ff9a9a)}',
    '.dshgal-pending-body{display:none;max-height:160px;overflow-y:auto;padding:0 14px 10px;',
    '  font-size:12.5px;line-height:1.7;color:var(--dshgal-fg-2,#8ea6c8);white-space:pre-wrap;word-break:break-word;',
    '  border-top:1px solid var(--dshgal-border-soft);}',
    '.dshgal-pending.is-expanded .dshgal-pending-body{display:block}',

    '/* ---------- 胶囊 / toast ---------- */',
    '.dshgal-pill{',
    '  display:none;position:absolute;left:18px;bottom:18px;z-index:5;cursor:pointer;',
    '  border:1px solid var(--dshgal-border);border-radius:999px;padding:7px 16px;',
    '  background:var(--dshgal-panel-solid);color:var(--dshgal-fg-2,#a9bcd8);font-size:13px;letter-spacing:.2em;',
    '  backdrop-filter:blur(8px);transition:color var(--dshgal-dur),border-color var(--dshgal-dur),background-color var(--dshgal-dur);}',
    '.dshgal-pill:hover{color:var(--dshgal-fg);background:var(--dshgal-hover)}',

    '.dshgal-toast{',
    '  position:absolute;left:50%;bottom:96px;transform:translateX(-50%) translateY(8px);z-index:6;',
    '  padding:9px 18px;border-radius:12px;background:var(--dshgal-toast-bg);',
    '  border:none;color:var(--dsw-alias-label-primary-foreground,#dfe9fb);font-size:13.5px;',
    '  box-shadow:var(--dshgal-shadow);',
    '  opacity:0;pointer-events:none;transition:opacity .3s,transform .3s;max-width:80vw;}',
    '.dshgal-toast.is-show{opacity:1;transform:translateX(-50%) translateY(0)}',

    '/* ---------- 有背景图时：关键控件底色加浓，避免亮图吞掉它们 ---------- */',
    '.dshgal-stage.has-bg .dshgal-hud button{background:var(--dshgal-panel-solid)}',
    '.dshgal-stage.has-bg .dshgal-dialogue{background:color-mix(in srgb,var(--dsw-alias-bg-layer-2,#16263e) 92%,transparent)}',
    '.dshgal-stage.has-bg .dshgal-bubble[data-role="assistant"]{background:var(--dshgal-panel-solid)}',
    '.dshgal-stage.has-bg .dshgal-bubble[data-role="user"]{background:color-mix(in srgb,var(--dshgal-user-bubble,#1e283c) 92%,transparent)}',
    '.dshgal-stage.has-bg .dshgal-row-action{background:var(--dshgal-panel);border-radius:10px}',
    '.dshgal-stage.has-bg .dshgal-input{background:var(--dshgal-panel-solid)}',
    '.dshgal-stage.has-bg .dshgal-choice{background:var(--dshgal-panel-solid)}',
    '.dshgal-stage.has-bg .dshgal-pending{background:var(--dshgal-panel-solid)}',
    '.dshgal-stage.has-bg .dshgal-prompts{background:var(--dshgal-panel-solid)}',
    '.dshgal-stage.has-bg .dshgal-prompts-btn,.dshgal-stage.has-bg .dshgal-upload,',
    '.dshgal-stage.has-bg .dshgal-clip,.dshgal-stage.has-bg .dshgal-voice,.dshgal-stage.has-bg .dshgal-search,.dshgal-stage.has-bg .dshgal-draw{',
    '  background:linear-gradient(180deg,rgba(40,32,52,.92),rgba(24,20,32,.92));border-color:rgba(198,178,255,.22)}',
    '.dshgal-stage.has-bg .dshgal-search.is-on{background:rgba(255,157,184,.24)}',
    '.dshgal-stage.has-bg .dshgal-scenelist{background:var(--dshgal-panel-solid)}',
    '.dshgal-stage.has-bg .dshgal-pill{background:var(--dshgal-panel-solid)}',
    '/* 剧场质感（DeepGal-E.C.H.O. 扩展 v0.1.3）：亮背景图上暗角降档，不把图压脏 */',
    '.dshgal-stage.has-bg::before{opacity:.6}',
    '/* 浅色主题：暗角/幕布换成极淡的冷色纱（白底上白纱看不见，深色纱又会发脏） */',
    '.dshgal-stage.is-light::before{',
    '  background:radial-gradient(120% 100% at 50% 46%, transparent 58%, rgba(30,45,80,.07));}',
    '.dshgal-stage.is-light::after{',
    '  background:',
    '    linear-gradient(180deg, rgba(30,45,80,.08) 0%, transparent 6%),',
    '    linear-gradient(0deg, rgba(30,45,80,.08) 0%, transparent 6%);}',

    '/* ---------- 浅色主题（.is-light）：跟随应用主题判定 ----------',
    '   面板/文字/描边/按钮的主色全部走 --dsw-alias-* 令牌继承，深浅自动切换，',
    '   这里只保留令牌覆盖不到的部分：舞台底色光晕、背景图白纱、好感度 band 的',
    '   浅色对比度修正。必须排在 .has-bg 之后（同特异性后写者赢）。',
    '   深色（.is-dark）不写任何规则，走令牌的深色实际值 */',
    '.dshgal-stage.is-light{',
    '  background:',
    '    radial-gradient(1100px 640px at 12% -10%, rgba(255,255,255,.8), transparent 62%),',
    '    radial-gradient(950px 700px at 92% 108%, color-mix(in srgb,var(--dshgal-brand) 6%,transparent), transparent 60%),',
    '    var(--dsw-alias-bg-base,var(--dshgal-page,#f3f6fb));}',
    '.dshgal-stage.is-light .dshgal-bg::after{', /* 背景图上垫白纱而不是黑纱，半透明白面板才不会发灰 */
    '  background:linear-gradient(180deg, rgba(255,255,255,.22), rgba(255,255,255,.38) 44%, rgba(255,255,255,.62) 76%, rgba(255,255,255,.78));}',
    '/* 好感度 band 浅色配色：换更深的同系色，正文级对比度不丢 */',
    '.dshgal-stage.is-light .dshgal-affection[data-band="hate"],',
    '.dshgal-stage.is-light .dshgal-affection[data-band="cold"]{--dshgal-aff:#5b6b83}',
    '.dshgal-stage.is-light .dshgal-affection[data-band="neutral"]{',
    '  --dshgal-aff:color-mix(in srgb,var(--dshgal-brand,#4c8dff) 60%,#1c2740)}',
    '.dshgal-stage.is-light .dshgal-affection[data-band="warm"]{--dshgal-aff:#c2185b}',
    '.dshgal-stage.is-light .dshgal-affection[data-band="love"]{--dshgal-aff:#b3123f}',
    '.dshgal-stage.is-light .dshgal-affection[data-band="max"]{--dshgal-aff:var(--dsw-static-amber-600,#b8860b)}',
    /* DeepGal-E.C.H.O. 扩展：曲线浮层 band 浅色配色（与 ♥ pill 的浅色修正同一套） */
    '.dshgal-stage.is-light .dshgal-affcurve[data-band="hate"],',
    '.dshgal-stage.is-light .dshgal-affcurve[data-band="cold"]{--dshgal-aff:#5b6b83}',
    '.dshgal-stage.is-light .dshgal-affcurve[data-band="neutral"]{',
    '  --dshgal-aff:color-mix(in srgb,var(--dshgal-brand,#4c8dff) 60%,#1c2740)}',
    '.dshgal-stage.is-light .dshgal-affcurve[data-band="warm"]{--dshgal-aff:#c2185b}',
    '.dshgal-stage.is-light .dshgal-affcurve[data-band="love"]{--dshgal-aff:#b3123f}',
    '.dshgal-stage.is-light .dshgal-affcurve[data-band="max"]{--dshgal-aff:var(--dsw-static-amber-600,#b8860b)}',
    '/* ---------- 方案 C（学园手账）浅色主题：同一套控件的「日间纸片」配色 ----------',
    '   order 说明：必须排在 .has-bg 之后——亮壁纸下也要保持纸片底，不能落回深色玻璃 */',
    '.dshgal-stage.is-light .dshgal-prompts-btn,.dshgal-stage.is-light .dshgal-upload,',
    '.dshgal-stage.is-light .dshgal-clip,.dshgal-stage.is-light .dshgal-voice,.dshgal-stage.is-light .dshgal-draw,',
    '.dshgal-stage.is-light .dshgal-search{',
    '  border-color:#cfdff2;color:#4a5a76;background:rgba(255,255,255,.86);}',
    '.dshgal-stage.is-light .dshgal-prompts-btn::before,.dshgal-stage.is-light .dshgal-clip::before{',
    '  background:#5b8ac9;box-shadow:0 0 6px rgba(91,138,201,.55)}',
    '.dshgal-stage.is-light .dshgal-voice::before{background:#d24d6d;box-shadow:0 0 6px rgba(210,77,109,.45)}',
    '.dshgal-stage.is-light .dshgal-search::before{background:#7e6ad6;box-shadow:0 0 6px rgba(126,106,214,.5)}',
    '.dshgal-stage.is-light .dshgal-prompts-btn:hover,.dshgal-stage.is-light .dshgal-upload:hover,',
    '.dshgal-stage.is-light .dshgal-clip:hover,.dshgal-stage.is-light .dshgal-voice:hover,',
    '.dshgal-stage.is-light .dshgal-search:hover{',
    '  background:#fff;border-color:#9db9dd;color:#3d5a85}',
    '.dshgal-stage.is-light .dshgal-search.is-on{',
    '  border-color:#9db9dd;color:#3d5a85;background:rgba(255,255,255,.96);box-shadow:0 0 12px rgba(157,185,221,.35)}',
    '.dshgal-stage.is-light .dshgal-search.is-on::before{background:#7e6ad6;box-shadow:0 0 8px rgba(126,106,214,.6)}',
    '.dshgal-stage.is-light .dshgal-turnbar button{color:#5b6b83}',
    '.dshgal-stage.is-light .dshgal-turnbar button:hover{color:#b3123f;background:rgba(232,167,184,.22)}',
    '.dshgal-stage.is-light .dshgal-branch button{color:#5b6b83}',
    '.dshgal-stage.is-light .dshgal-branch button:hover{color:#b3123f;background:rgba(232,167,184,.22)}',
    '.dshgal-stage.is-light .dshgal-input{border-color:#cfdff2;background:rgba(255,255,255,.92)}',
    '.dshgal-stage.is-light .dshgal-input::placeholder{color:#a9b8d0}',
    '.dshgal-stage.is-light .dshgal-input:focus{border-color:#9db9dd}',
    '.dshgal-stage.is-light .dshgal-dialogue{border-color:var(--dshgal-border)}',

    '/* ---------- 交互修复新增：历史图片缩略图 / lightbox / 已附图行 / 前情编辑 ---------- */',
    '/* 历史消息图片：一排小缩略图，宽随内容，点开进 lightbox */',
    '.dshgal-thumbs{display:flex;flex-wrap:wrap;gap:6px;align-self:flex-start;max-width:78%;}',
    '.dshgal-thumb{width:64px;height:64px;object-fit:cover;border-radius:8px;cursor:zoom-in;',
    '  border:1px solid var(--dshgal-border);background:var(--dshgal-panel);',
    '  transition:transform .15s,border-color .15s;}',
    '.dshgal-thumb:hover{transform:scale(1.05);',
    '  border-color:var(--dshgal-ghost-border)}',
    '/* lightbox：整屏看大图，点任意处关闭（Esc 也关） */',
    '.dshgal-lightbox{position:absolute;inset:0;z-index:9;display:none;cursor:zoom-out;',
    '  align-items:center;justify-content:center;background:rgba(0,0,0,.6);backdrop-filter:blur(4px);}',
    '.dshgal-lightbox.is-on{display:flex}',
    '.dshgal-lightbox img{max-width:86vw;max-height:86vh;border-radius:12px;',
    '  box-shadow:0 18px 60px rgba(0,0,0,.45);object-fit:contain;}',
    '/* 已附图行：站点 composer 附件的只读镜像（轮询回填），有图才亮 */',
    '.dshgal-attach{display:none;align-items:center;gap:8px;margin:0 auto 8px;',
    '  max-width:min(820px,92vw);width:100%;}',
    '.dshgal-attach.is-on{display:flex}',
    '.dshgal-attach-title{flex:none;font-size:12px;letter-spacing:.05em;color:var(--dshgal-fg-2,#8ea6c8);',
    '  padding:2px 8px;border-radius:999px;border:1px solid var(--dshgal-border);',
    '  background:var(--dshgal-panel);}',
    '.dshgal-attach-thumbs{display:flex;gap:6px;flex-wrap:wrap;}',
    '.dshgal-attach-item{position:relative;flex:none;}',
    '.dshgal-attach-x{appearance:none;position:absolute;top:-6px;right:-6px;width:16px;height:16px;',
    '  border-radius:50%;border:1px solid var(--dshgal-border);background:var(--dshgal-panel-solid);color:var(--dshgal-fg-2,#cdd9ec);',
    '  font-family:inherit;font-size:11px;line-height:1;cursor:pointer;display:flex;align-items:center;',
    '  justify-content:center;padding:0;z-index:2;}',
    '.dshgal-attach-x:hover{background:var(--dsw-alias-state-error-primary,#a33);border-color:transparent;color:#fff}',
    '.dshgal-attach-thumb{width:34px;height:34px;object-fit:cover;border-radius:7px;',
    '  border:1px solid var(--dshgal-border);background:var(--dshgal-panel);}',
    '/* 前情 chip 的「编辑」按钮：与 × 同款朴素样式 */',
    '.dshgal-pending-edit{appearance:none;border:0;background:transparent;color:var(--dshgal-fg-2,#8ea6c8);cursor:pointer;',
    '  font-size:12px;padding:0 6px;line-height:1.6;border-radius:6px;}',
    '.dshgal-pending-edit:hover{color:var(--dshgal-fg);background:var(--dshgal-hover)}',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.11）：会话切换抽屉整组删除——会话切换走应用侧栏，',
    '   舞台 HUD 只留「侧栏」按钮（点击开合）；原 .dshgal-sessions-* 全系样式',
    '   （mask/抽屉/搜索/列表/条目/空态，含 dshgal-drawer-in keyframes）一并移除 */',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.11）：.dshgal-session-item/.dshgal-sessions-empty 样式随抽屉一并删除 */',

    '/* ---------- 立绘情绪动画（0.7.1）----------',
    '   挂在 .dshgal-char 上（is-anim-*），只作用于图片模式的 img；',
    '   img 自带 translateX(-50%)，keyframes 里必须带着它，否则会跳回左侧。',
    '   DeepGal-E.C.H.O. v0.1.10：不再被 reduce-motion 全局禁掉（守卫已删，见下）。 */',
    '@keyframes dshgalBounce{',
    '  0%,100%{transform:translateX(-50%) translateY(0)}',
    '  25%{transform:translateX(-50%) translateY(-4.5%)}',
    '  50%{transform:translateX(-50%) translateY(0)}',
    '  70%{transform:translateX(-50%) translateY(-2.4%)}',
    '  85%{transform:translateX(-50%) translateY(0)}}',
    '@keyframes dshgalSink{',
    '  0%{transform:translateX(-50%) translateY(0)}',
    '  35%{transform:translateX(-50%) translateY(2.6%) rotate(-.8deg)}',
    '  100%{transform:translateX(-50%) translateY(0)}}',
    '@keyframes dshgalTremble{',
    '  0%,100%{transform:translateX(-50%)}',
    '  20%{transform:translateX(calc(-50% - .9%))}',
    '  40%{transform:translateX(calc(-50% + .9%))}',
    '  60%{transform:translateX(calc(-50% - .6%))}',
    '  80%{transform:translateX(calc(-50% + .6%))}}',
    '@keyframes dshgalPop{',
    '  0%{transform:translateX(-50%) scale(1)}',
    '  35%{transform:translateX(-50%) scale(1.055) translateY(-1.5%)}',
    '  100%{transform:translateX(-50%) scale(1)}}',
    '@keyframes dshgalSway{',
    '  0%,100%{transform:translateX(-50%) rotate(0)}',
    '  25%{transform:translateX(-50%) rotate(-1.4deg)}',
    '  75%{transform:translateX(-50%) rotate(1.4deg)}}',
    '@keyframes dshgalDrowse{',
    '  0%,100%{transform:translateX(-50%) rotate(0)}',
    '  40%{transform:translateX(-50%) rotate(2deg) translateY(1.6%)}',
    '  70%{transform:translateX(-50%) rotate(1.2deg) translateY(1.2%)}}',
    '/* 0.8.0-preview.3 差分动画补全：得意 → proud（挺胸抬颌）、冷淡 → chill（偏头冷哼，单方向+停拍）；',
    '   一次性播放（时长 < 2800ms 摘类窗口），每帧必须带 translateX(-50%)（同上）。 */',
    '@keyframes dshgalProud{',
    '  0%{transform:translateX(-50%) scale(1)}',
    '  30%{transform:translateX(-50%) scale(1.03) translateY(-1.8%)}',
    '  55%{transform:translateX(-50%) scale(1.02) translateY(-1.4%)}',
    '  100%{transform:translateX(-50%) scale(1)}}',
    '@keyframes dshgalChill{',
    '  0%{transform:translateX(-50%) rotate(0) translateY(0)}',
    '  45%{transform:translateX(-50%) rotate(-1.6deg) translateY(.6%)}',
    '  75%{transform:translateX(-50%) rotate(-1.2deg) translateY(.6%)}',
    '  100%{transform:translateX(-50%) rotate(0) translateY(0)}}',
    '.dshgal-char.is-anim-bounce .dshgal-char-img{animation:dshgalBounce 1.15s ease-in-out 2;transform-origin:50% 100%}',
    '.dshgal-char.is-anim-bounce-lite .dshgal-char-img{animation:dshgalBounce 1.5s ease-in-out 1;transform-origin:50% 100%}',
    '.dshgal-char.is-anim-sink .dshgal-char-img{animation:dshgalSink 1.9s ease-in-out 1;transform-origin:50% 100%}',
    '.dshgal-char.is-anim-tremble .dshgal-char-img{animation:dshgalTremble .12s linear 9;transform-origin:50% 100%}',
    '.dshgal-char.is-anim-pop .dshgal-char-img{animation:dshgalPop .55s cubic-bezier(.34,1.56,.64,1) 1;transform-origin:50% 100%}',
    '.dshgal-char.is-anim-sway .dshgal-char-img{animation:dshgalSway 1.7s ease-in-out 1;transform-origin:50% 100%}',
    '.dshgal-char.is-anim-drowse .dshgal-char-img{animation:dshgalDrowse 2.4s ease-in-out 1;transform-origin:50% 100%}',
    '.dshgal-char.is-anim-proud .dshgal-char-img{animation:dshgalProud 1.5s cubic-bezier(.22,1,.36,1) 1;transform-origin:50% 100%}',
    '.dshgal-char.is-anim-chill .dshgal-char-img{animation:dshgalChill 2.2s ease-in-out 1;transform-origin:50% 100%}',

    '/* ---------- 降级与窄屏 ---------- */',
    '/* DeepGal-E.C.H.O. 扩展（v0.1.10）：删掉 prefers-reduced-motion 全局降级块',
    '   （原为 .dshgal-stage *{animation:none!important;transition:none!important}）——',
    '   用户系统开着"减少动态效果"时，立绘情绪动画/表情光晕/爱心/来源条展开全被',
    '   整体掐死（"界面动画没区别、立绘也是"的元凶）。舞台是刻意的剧场演出，',
    '   动效只听应用内开关（演出卡打字机开关），OS 设置不再越权。 */',
    /* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：≤720px 手游全屏沉浸布局——
       立绘取消左侧保留区、默认居中贴底、向上溢出压 HUD 后面（高度不用 vh：
       键盘弹出时宿主 frame 收缩而 vh 不缩，100% 跟随 scene 才不越界）；
       对话框/transcript/composer 全宽；输入框单行起步（16px 防 WebView
       聚焦自动放大）；HUD 单行精简（次要按钮收进 ⋯ 菜单）；safe-area
       避让刘海/手势条；立绘吃触屏手势（见手势层），22px 手柄在手机上
       点不中且会被裁出屏 → 隐藏，复位走长按/⋯菜单 */
    '@media (max-width:720px){',
    '  /* DeepGal-E.C.H.O. 扩展（v1.1.1 手机适配）：HUD 整体下移（顶 8→12px 叠 safe-area）、',
    '     ♥/⋯/⚙ 等可见按钮触达 38→44px（⋯ 定宽钮同步加宽），右上角按钮明显',
    '     更大更低；下方浮层（场景列表/⋯ 菜单/曲线）top 按新按钮底边（12+44）重算 */',
    '  .dshgal-hud{flex-wrap:nowrap;gap:6px;padding:calc(12px + env(safe-area-inset-top)) 12px 8px}',
    '  .dshgal-hud button{height:44px;padding:0 12px;font-size:12.5px}',
    '  .dshgal-hud .dshgal-more{width:44px}',
    '  .dshgal-hud .dshgal-more{display:inline-flex}',
    '  .dshgal-hud button[data-dshgal="auto"],.dshgal-hud button[data-dshgal="newchat"],',
    '  .dshgal-hud button[data-dshgal="scene"],.dshgal-hud button[data-dshgal="sider"]{display:none}',
    '  .dshgal-affection{height:44px;padding:0 10px;font-size:12px;gap:4px}',
    '  .dshgal-affection .dshgal-aff-delta{display:none!important}',
    '  .dshgal-session{max-width:34vw;font-size:12px}',
    '  .dshgal-scene{--dshgal-char-w:0px;--dshgal-char-gap:0px}',
    '  .dshgal-main{max-width:100%}',
    '  .dshgal-char{',
    '    left:calc(50% - var(--dshgal-char-vw) * var(--dshgal-char-scale,1) / 2);',
    '    height:calc((100% + 170px) * var(--dshgal-char-scale,1));',
    '    pointer-events:auto;touch-action:none;cursor:grab;',
    '    -webkit-user-select:none;user-select:none;}',
    '  .dshgal-stage.is-dragging .dshgal-char{cursor:grabbing}',
    '  .dshgal-char-grip{display:none}',
    '  /* 手机端对话框去 backdrop blur（弱 GPU 逐帧重算模糊是卡顿源）+ 实底保读 */',
    '  .dshgal-dialogue{max-width:100%;min-width:min(240px,70%);border-radius:18px;',
    '    backdrop-filter:none;-webkit-backdrop-filter:none;background:var(--dshgal-panel-solid)}',
    '  .dshgal-line{font-size:15.5px}',
    '  .dshgal-bubble{font-size:13.5px;max-width:88%}',
    '  .dshgal-composer{padding:8px 12px calc(10px + env(safe-area-inset-bottom))}',
    '  /* 手机端两行布局：输入框独占一行（6 个按钮+发送键挤一行会把输入框压到',
    '     32px 宽、placeholder 折 9 行假性撑高 223px），工具钮+发送第二行 */',
    '  .dshgal-composer-row{flex-wrap:wrap;row-gap:8px;gap:8px}',
    '  .dshgal-composer-row,.dshgal-filechips,.dshgal-pending{max-width:100%}',
    '  .dshgal-input{flex:1 1 100%;order:-1;min-width:0;min-height:44px;max-height:34vh;font-size:16px;padding:9px 12px;border-radius:14px;',
    '    scrollbar-width:thin;scrollbar-color:var(--scroll-color,rgba(120,150,200,.3)) transparent}',
    '  .dshgal-send{margin-left:auto}',
    '  .dshgal-prompts{left:12px;right:12px;bottom:96px}',
    '  .dshgal-prompts-btn,.dshgal-upload,.dshgal-clip,.dshgal-voice,.dshgal-search,.dshgal-draw{height:34px;padding:0 12px;font-size:13.5px;gap:6px}',
    '  .dshgal-turnbar{gap:4px}',
    '  /* DeepGal-E.C.H.O. 扩展：来源条手机端加大触达面积 */',
    '  .dshgal-sources{gap:6px;margin-bottom:8px;}',
    '  .dshgal-sources a{padding:6px 12px;font-size:13px;max-width:52vw;}',
    '  /* DeepGal-E.C.H.O. 扩展：摘要 chip 手机端与链接 chip 同款加大触达面积 */',
    '  .dshgal-sources-summary{padding:6px 12px;font-size:13px;}',
    '  /* DeepGal-E.C.H.O. 扩展：手机端明细容器间距、高度上限跟着加大一档 */',
    '  .dshgal-sources-list{gap:6px;}',
    '  .dshgal-sources.is-open .dshgal-sources-list{max-height:280px;}',
    '  .dshgal-turnbar button,.dshgal-branch button{padding:8px 12px;font-size:15px}',
    '  .dshgal-branch-label{font-size:13px}',
    '  .dshgal-filechip{max-width:46vw}',
    '  .dshgal-scenelist{top:calc(env(safe-area-inset-top) + 62px);right:8px;left:auto;max-width:74vw;max-height:min(60vh,420px)}',
    '  .dshgal-thumb{width:52px;height:52px}',
    '  .dshgal-moremenu{top:calc(env(safe-area-inset-top) + 60px);right:10px}',
    '  .dshgal-moreitem{padding:11px 14px;font-size:13.5px}',
    '  /* DeepGal-E.C.H.O. 扩展：曲线浮层手机端收窄避边（位置与 ⋯ 菜单对齐） */',
    '  .dshgal-affcurve{top:calc(env(safe-area-inset-top) + 60px);right:8px;width:min(320px,88vw);height:200px}',
    '  .dshgal-lightbox img{max-width:92vw;max-height:82vh}}'
  ].join('\n');

  /* ---------------------------------------------------------------------------
   * 工具
   * ------------------------------------------------------------------------ */

  function stripBrackets(text) {
    return String(text || '')
      .replace(/^[（(【\[]/, '')
      .replace(/[）)】\]]$/, '')
      .trim();
  }

  /* 历史回放用：整段被括号（中英全半角都算）包住 → 按动作行渲染 */
  function isWrappedAction(text) {
    var t = String(text || '').trim();
    return /^[（(【\[][\s\S]{1,400}[）)】\]]$/.test(t);
  }

  /* 把动作文本映射成立绘的 data-action（自备词表，不依赖 engine） */
  var ACTION_MAP = [
    [/笑|高兴|开心|害羞|脸红/, 'smile'],
    [/叹|叹息|深吸|呼气|沉默/, 'sigh'],
    [/点头/, 'nod'],
    [/摇头|别过脸|摊手|耸肩/, 'shake'],
    [/皱眉|愣|怔|咬唇|垂眼|闭眼|握拳|紧张/, 'frown'],
    [/凑近|伸手|凑过/, 'lean'],
    [/转身|看向|回头|低头|抬头|歪头/, 'turn']
  ];

  function mapAction(inner) {
    var t = String(inner || '');
    for (var i = 0; i < ACTION_MAP.length; i++) {
      if (ACTION_MAP[i][0].test(t)) return ACTION_MAP[i][1];
    }
    return '';
  }

  /* 去掉 code 段首尾的 ``` 围栏和语言标记 */
  function stripFence(text) {
    return String(text || '')
      .replace(/^\s*```[^\n]*\n?/, '')
      .replace(/\n?```\s*$/, '');
  }

  function mk(tag, cls, text) {
    var el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined && text !== null) el.textContent = String(text);
    return el;
  }

  /* ===========================================================================
   * Markdown 渲染（渲染补充 0.2.0）
   * 硬规矩：全文件不把 HTML 字符串塞进 DOM；文本一律 createTextNode/textContent，
   * 行内解析"先切片再建节点"，用户文本永远不可能被当成标签执行。
   * ======================================================================== */

  /* 打字阶段的纯文本投影：engine 在就用它的 plainText，不在就原样（降级） */
  function plainTextOf(text) {
    try {
      if (self.DSHG && typeof self.DSHG.plainText === 'function') {
        return String(self.DSHG.plainText(text));
      }
    } catch (_) { /* engine 异常不能拖垮打字，退回原文 */ }
    return String(text || '');
  }

  /* 立绘图只认 http(s) 与 data:image 两类；其余一律当没有图 */
  function validCharImage(url) {
    var u = String(url || '').trim();
    return (/^https?:\/\//i.test(u) || /^data:image\//i.test(u)) ? u : '';
  }

  /* 表情差分只认这 31 个键（0.7.11 起全部中文）；
     engine 提供了 DSHG.EMOTION_KEYS 就用它，缺失时用这份本地兜底 */
  var EMOTION_KEYS_FALLBACK =   [
    '平静', '微笑', '大笑', '难过', '哭', '生气', '惊讶', '害羞', '脸红', '思考',
    '得意', '眨眼', '犯困', '担忧', '兴奋', '嘟嘴', '认真', '困惑', '冷淡', '警觉',
    '傲娇脸', '无语', '委屈', '心疼', '惊恐', '嫌弃', '疲惫', '羡慕', '爱慕', '忧伤', '想入非非'
  ];

  function emotionKeys() {
    try {
      if (self.DSHG && Array.isArray(self.DSHG.EMOTION_KEYS) && self.DSHG.EMOTION_KEYS.length) {
        var keys = self.DSHG.EMOTION_KEYS.filter(function (k) {
          return typeof k === 'string' && k;
        });
        if (keys.length) return keys;
      }
    } catch (_) { /* engine 异常按兜底处理 */ }
    return EMOTION_KEYS_FALLBACK;
  }

  /* 页面颜色只认 #rrggbb */
  function isHexColor(v) {
    return /^#[0-9a-fA-F]{6}$/.test(String(v || ''));
  }

  /* 相对亮度（简单加权）：>=140 算浅色，#f3f6fb≈246、#070b12≈11 */
  function localIsLightColor(hex) {
    var m = /^#([0-9a-fA-F]{2})([0-9a-fA-F]{2})([0-9a-fA-F]{2})$/.exec(String(hex || ''));
    if (!m) return false;
    var lum = (parseInt(m[1], 16) * 299 + parseInt(m[2], 16) * 587 + parseInt(m[3], 16) * 114) / 1000;
    return lum >= 140;
  }

  /* 亮度判断优先用 engine 的 isLightColor，缺失/异常就本地兜底 */
  function isLightColor(hex) {
    try {
      if (self.DSHG && typeof self.DSHG.isLightColor === 'function') {
        return !!self.DSHG.isLightColor(hex);
      }
    } catch (_) { /* engine 异常按本地兜底 */ }
    return localIsLightColor(hex);
  }

  /* 好感度范围常量（0.6.0）：与 engine 的 AFFECTION_MIN/MAX 同值，
     engine 缺席时 setAffection/getState 兜底用。下限 -100，上限不封顶
     （MAX 只是防失控天花板）；band=max（>100）时 HUD 爱心换金色跳动样式 */
  var AFFECTION_MIN = -100;
  var AFFECTION_MAX = 114514;

  /* charPos 只认 {x,y} 两个有限数，clamp 到 0..1；其余一律 null */
  function normalizeCharPos(p) {
    if (!p || typeof p !== 'object') return null;
    var x = Number(p.x), y = Number(p.y);
    if (!isFinite(x) || !isFinite(y)) return null;
    return { x: Math.min(1, Math.max(0, x)), y: Math.min(1, Math.max(0, y)) };
  }

  /* charScale（0.6.0）只认 0.4..2.5 的正数，两位小数；其余回 1。
     上限变迁：0.6.0 曾从 2.5 收到 1.5（怕大尺寸压主列）；DeepGal-E.C.H.O. v0.1.8 按
     用户要求放宽回 engine 天花板 2.5——立绘本体直接拖/滚轮缩放（v0.1.8 直接
     操作层）加上手柄右上钳位后，大尺寸不再失控。手机端 applyCharScale 里的
     matchMedia 1.5 钳制仍然生效 */
  var CHAR_SCALE_MIN = 0.4;
  var CHAR_SCALE_MAX = 2.5;
  function normalizeCharScale(s) {
    var n = Number(s);
    if (!isFinite(n) || n <= 0) return 1;
    return Math.min(CHAR_SCALE_MAX, Math.max(CHAR_SCALE_MIN, Math.round(n * 100) / 100));
  }

  /* 好感度分段：优先用 engine 的 affectionBand，缺失/异常本地兜底（阈值同契约：
     >=100 max；>=70 love；>=30 warm；>=-30 neutral；>=-70 cold；否则 hate） */
  function affectionBand(value) {
    try {
      if (self.DSHG && typeof self.DSHG.affectionBand === 'function') {
        return String(self.DSHG.affectionBand(value));
      }
    } catch (_) { /* engine 异常按本地兜底 */ }
    var v = Number(value);
    if (!isFinite(v)) return 'neutral';
    if (v >= 100) return 'max';
    if (v >= 70) return 'love';
    if (v >= 30) return 'warm';
    if (v >= -30) return 'neutral';
    if (v >= -70) return 'cold';
    return 'hate';
  }

  /* 行内切片：[{t:'text'|'strong'|'em'|'del'|'code'|'link', v, href}]
     边界规矩（避免把 2*3*4、a_b_c 这类误伤）：
     - 双星号与双下划线优先于单字符；强调内容首尾不能是空白
     - 下划线斜体还要求开闭外侧不是字母数字
     - 链接只认 http/https，其余协议按 plainText 的口径只留文字
     - ![alt](url) 同样只留 alt，和打字投影对齐 */
  function inlineTokens(src) {
    var s = String(src || '');
    var out = [];
    var plain = '';
    var i = 0;
    function flush() { if (plain) { out.push({ t: 'text', v: plain }); plain = ''; } }
    function wordChar(ch) { return !!ch && /[A-Za-z0-9_]/.test(ch); }
    while (i < s.length) {
      var ch = s[i];
      if (ch === '`') {
        var endC = s.indexOf('`', i + 1);
        if (endC > i + 1) { flush(); out.push({ t: 'code', v: s.slice(i + 1, endC) }); i = endC + 1; continue; }
      } else if ((ch === '*' || ch === '_') && s[i + 1] === ch) {
        var endB = s.indexOf(ch + ch, i + 2);
        var inner = endB > i + 2 ? s.slice(i + 2, endB) : '';
        if (inner && !/^\s|\s$/.test(inner)) { flush(); out.push({ t: 'strong', v: inner }); i = endB + 2; continue; }
      } else if (ch === '~' && s[i + 1] === '~') {
        var endD = s.indexOf('~~', i + 2);
        var innerD = endD > i + 2 ? s.slice(i + 2, endD) : '';
        if (innerD && !/^\s|\s$/.test(innerD)) { flush(); out.push({ t: 'del', v: innerD }); i = endD + 2; continue; }
      } else if (ch === '!' && s[i + 1] === '[') {
        var mI = /^!\[([^\]\n]*)\]\(([^)\s]*)\)/.exec(s.slice(i));
        if (mI) { plain += mI[1]; i += mI[0].length; continue; }
      } else if (ch === '[') {
        var mL = /^\[([^\]\n]+)\]\(([^)\s]*)\)/.exec(s.slice(i));
        if (mL) {
          if (/^https?:\/\//i.test(mL[2])) {
            flush();
            out.push({ t: 'link', v: mL[1], href: mL[2] });
          } else {
            plain += mL[1]; // 非 http/https 只留文字，与打字投影一致
          }
          i += mL[0].length;
          continue;
        }
      } else if (ch === '*' || ch === '_') {
        var endE = s.indexOf(ch, i + 1);
        if (endE > i + 1) {
          var vE = s.slice(i + 1, endE);
          var ok = vE && !/^\s|\s$/.test(vE) &&
            (ch !== '_' || (!wordChar(s[i - 1]) && !wordChar(s[endE + 1])));
          if (ok) { flush(); out.push({ t: 'em', v: vE }); i = endE + 1; continue; }
        }
      }
      plain += ch;
      i += 1;
    }
    flush();
    return out;
  }

  /* 切片 → 节点。链接的 href 来自白名单校验，其余属性一个都不多给 */
  function appendInline(el, text) {
    var tokens = inlineTokens(text);
    for (var i = 0; i < tokens.length; i++) {
      var tk = tokens[i];
      if (tk.t === 'text') {
        el.appendChild(document.createTextNode(tk.v));
      } else if (tk.t === 'code') {
        el.appendChild(mk('code', 'dshgal-md-code', tk.v));
      } else if (tk.t === 'strong' || tk.t === 'em' || tk.t === 'del') {
        var w = document.createElement(tk.t === 'strong' ? 'strong' : (tk.t === 'em' ? 'em' : 's'));
        appendInline(w, tk.v);
        el.appendChild(w);
      } else if (tk.t === 'link') {
        var a = document.createElement('a');
        a.className = 'dshgal-md-link';
        a.href = tk.href;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        appendInline(a, tk.v);
        el.appendChild(a);
      }
    }
  }

  /* 表格分隔行：只有 |、-、:、空格，且至少有一个 -；没有 | 的 --- 是分隔线 */
  function isTableSep(line) {
    var t = String(line || '').trim();
    if (t.indexOf('|') < 0) return false;
    return /^[\s|:\-]+$/.test(t) && t.indexOf('-') >= 0;
  }

  function splitTableRow(line) {
    var t = String(line || '').trim();
    if (t.charAt(0) === '|') t = t.slice(1);
    if (t.charAt(t.length - 1) === '|') t = t.slice(0, -1);
    var cells = t.split('|');
    for (var i = 0; i < cells.length; i++) cells[i] = cells[i].trim();
    return cells;
  }

  /* 表格：首行 thead，其余 tbody；分隔行不渲染；列数按表头对齐，缺的补空 */
  function renderTable(el, lines, start) {
    var header = splitTableRow(lines[start]);
    var table = document.createElement('table');
    table.className = 'dshgal-md-table';
    var thead = document.createElement('thead');
    var trh = document.createElement('tr');
    for (var c = 0; c < header.length; c++) {
      var th = document.createElement('th');
      appendInline(th, header[c]);
      trh.appendChild(th);
    }
    thead.appendChild(trh);
    table.appendChild(thead);
    var tbody = document.createElement('tbody');
    var i = start + 2; // 表头行和分隔行都已消费
    while (i < lines.length) {
      var rt = lines[i].trim();
      if (!rt || rt.indexOf('|') < 0) break;
      if (isTableSep(lines[i])) { i += 1; continue; }
      var cells = splitTableRow(lines[i]);
      var tr = document.createElement('tr');
      for (var k = 0; k < header.length; k++) {
        var td = document.createElement('td');
        appendInline(td, cells[k] || '');
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
      i += 1;
    }
    table.appendChild(tbody);
    var wrap = mk('div', 'dshgal-md-scroll');
    wrap.appendChild(table);
    el.appendChild(wrap);
    return i;
  }

  /**
   * 把 markdown 渲染进 el（先清空）。块级：标题/列表/引用/分隔线/表格/围栏代码；
   * 其余非空行各成一段。孤立的分隔行直接跳过——打字投影里它本来就不显示。
   */
  function renderMarkdownInto(el, md) {
    if (!el) return;
    el.replaceChildren();
    var lines = String(md || '').split('\n');
    var i = 0;
    while (i < lines.length) {
      var line = lines[i];
      var t = line.trim();
      if (!t) { i += 1; continue; }
      if (/^\s*```/.test(line)) {
        // 围栏代码块：整段收进 <pre>，沿用现有代码样式
        var fence = [line];
        i += 1;
        while (i < lines.length) {
          fence.push(lines[i]);
          var closed = /^\s*```\s*$/.test(lines[i]);
          i += 1;
          if (closed) break;
        }
        var pre = document.createElement('pre');
        pre.className = 'dshgal-md-pre';
        pre.textContent = stripFence(fence.join('\n'));
        el.appendChild(pre);
        continue;
      }
      if (isTableSep(line)) { i += 1; continue; } // 没有表头在前的孤儿分隔行
      var hm = /^(#{1,6})\s+(.*)$/.exec(t);
      if (hm) {
        // h4 以下按 h3：台词里不需要更小的字号
        var head = mk('div', 'dshgal-md-h' + Math.min(hm[1].length, 3));
        appendInline(head, hm[2]);
        el.appendChild(head);
        i += 1;
        continue;
      }
      if (/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/.test(t)) {
        el.appendChild(mk('hr', 'dshgal-md-hr'));
        i += 1;
        continue;
      }
      if (t.indexOf('|') >= 0 && i + 1 < lines.length && isTableSep(lines[i + 1])) {
        i = renderTable(el, lines, i);
        continue;
      }
      if (/^\s*>\s?/.test(line)) {
        var quote = mk('blockquote', 'dshgal-md-quote');
        while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
          var inner = lines[i].replace(/^\s*>\s?/, '');
          if (inner.trim()) {
            var qp = document.createElement('p');
            qp.className = 'dshgal-md-p';
            appendInline(qp, inner.trim());
            quote.appendChild(qp);
          }
          i += 1;
        }
        el.appendChild(quote);
        continue;
      }
      var ulm = /^\s*[-*+]\s+(.*)$/.exec(line);
      var olm = /^\s*\d+[.)]\s+(.*)$/.exec(line);
      if (ulm || olm) {
        var ordered = !!olm;
        var list = document.createElement(ordered ? 'ol' : 'ul');
        list.className = ordered ? 'dshgal-md-ol' : 'dshgal-md-ul';
        while (i < lines.length) {
          var im = ordered
            ? /^\s*\d+[.)]\s+(.*)$/.exec(lines[i])
            : /^\s*[-*+]\s+(.*)$/.exec(lines[i]);
          if (!im) break;
          var li = document.createElement('li');
          appendInline(li, im[1].trim());
          list.appendChild(li);
          i += 1;
        }
        el.appendChild(list);
        continue;
      }
      var p = document.createElement('p');
      p.className = 'dshgal-md-p';
      appendInline(p, t);
      el.appendChild(p);
      i += 1;
    }
  }

  function editableTarget(t) {
    if (!t) return false;
    if (t.isContentEditable) return true;
    var tag = (t.tagName || '').toLowerCase();
    return tag === 'input' || tag === 'textarea' || tag === 'select';
  }

  /* window（shadow 外）监听看到的 e.target 会被 Shadow DOM 重定向到宿主
     #dshgal-root；用 composedPath() 找回第一位的真实目标，才能判断按键
     是不是来自输入框（0.5.0 空格修复）。拿不到就退回 e.target */
  function realKeyEventTarget(e) {
    var t = e.target;
    try {
      if (typeof e.composedPath === 'function') {
        var path = e.composedPath();
        if (path && path.length && path[0] && path[0].nodeType === 1) t = path[0];
      }
    } catch (_) { /* composedPath 异常按 e.target 兜底 */ }
    return t;
  }

  /* 逐字停顿：基础 1/cps 秒，±25% 抖动；标点后再停 120~260ms；换行后 180ms */
  var PUNCT = '，。！？…；';
  function charDelay(ch, baseMs, scale) {
    var d = baseMs * (0.75 + Math.random() * 0.5);
    if (PUNCT.indexOf(ch) >= 0) d += (120 + Math.random() * 140) * scale;
    else if (ch === '…' || ch === '、' || ch === ',' || ch === '，') d += 90 * scale;
    if (ch === '\n') d += 180 * scale;
    return d * scale;
  }

  /* ---------------------------------------------------------------------------
   * create()
   * ------------------------------------------------------------------------ */
  function create(options) {
    var o = options || {};
    var opts = {
      charName: String(o.charName || '她'),
      charColor: /^#[0-9a-fA-F]{6}$/.test(String(o.charColor || '')) ? o.charColor : '#9ab8ff',
      charMode: ['none', 'silhouette', 'image'].indexOf(o.charMode) >= 0 ? o.charMode : 'none',
      charImage: validCharImage(o.charImage),
      bgImage: validCharImage(o.bgImage),
      // 多背景当前场景 id（0.7，dshgal.bgs.v1 场景库）：'' = 无背景/旧版直填图。
      // HUD「场景」浮层用它高亮当前项；切场景 = 改 settings.bgImage+bgs 走热更
      bgs: String(o.bgs == null ? '' : o.bgs),
      cps: Number(o.cps) > 0 ? Number(o.cps) : 26,
      // DeepGal-E.C.H.O. v0.1.10：打字机开关（默认开）。老版这里跟着 prefers-reduced-motion
      // 走——系统一开"减少动态效果"整段就静默跳过打字，用户永远见不到逐字。
      // 舞台本身就是刻意的剧场演出，开关收进演出卡做唯一权威，OS 设置不再越权
      typewriter: o.typewriter === undefined ? true : !!o.typewriter,
      autoAdvance: o.autoAdvance === undefined ? true : !!o.autoAdvance,
      /* DeepGal-E.C.H.O. v0.2.5：自动朗读（逐句 TTS）。开时每段打完先念，念完才推进下一段；
         真正的播放入口由驱动层 cbs.onAutoRead 提供（无 Key 时驱动层立即回调 done） */
      autoRead: o.autoRead === true,
      /* DeepGal-E.C.H.O. v1.2.2：生图渠道开启时 composer 显示「画图」键（插入 [draw_pic]） */
      imageGenEnabled: o.imageGenEnabled === true,
      autoDelay: Number.isFinite(Number(o.autoDelay)) ? Number(o.autoDelay) : 480,
      // 播完自动收起对话框（undefined 视为开）
      autoCloseDialogue: o.autoCloseDialogue === undefined ? true : !!o.autoCloseDialogue,
      // UI 主色（名字牌/立绘/角色高光仍用 charColor，两者互不覆盖）
      themeColor: /^#[0-9a-fA-F]{6}$/.test(String(o.themeColor || '')) ? o.themeColor : '#4c8dff',
      // image 模式没图/加载失败时，是否亮出照片占位框
      charSlot: o.charSlot === undefined ? true : !!o.charSlot,
      // 页面底色（setMeta({stageColor}) 热更）：--dshgal-page，浅色切 is-light 主题
      stageColor: isHexColor(o.stageColor) ? o.stageColor : '#070b12',
      isLight: false, // 由 applyStageColor 维护，getState 用
      // 表情差分：12 个情绪键（0.7）→ http(s)/data:image；允许缺失/空串
      emotionImages: {},
      emotion: '', // 当前情绪键，setEmotion / setMeta({emotion}) 维护
      // DeepGal-E.C.H.O. 扩展：搜索开关初值
      searchOn: !!o.searchOn
    };
    var cbs = {
      onSend: typeof o.onSend === 'function' ? o.onSend : null,
      onChoice: typeof o.onChoice === 'function' ? o.onChoice : null,
      onRetry: typeof o.onRetry === 'function' ? o.onRetry : null,
      onExit: typeof o.onExit === 'function' ? o.onExit : null,
      onAttachRemove: typeof o.onAttachRemove === 'function' ? o.onAttachRemove : null,
      onNewChat: typeof o.onNewChat === 'function' ? o.onNewChat : null,
      onPrompt: typeof o.onPrompt === 'function' ? o.onPrompt : null,
      onSettings: typeof o.onSettings === 'function' ? o.onSettings : null,
      // 立绘拖动结束回调 onCharMove({x,y}|null)；
      // 0.6.0：onCharScale(scale) 缩放落盘回调；onUpload 是官网原生上传入口回调
      onCharMove: typeof o.onCharMove === 'function' ? o.onCharMove : null,
      onCharScale: typeof o.onCharScale === 'function' ? o.onCharScale : null,
      onUpload: typeof o.onUpload === 'function' ? o.onUpload : null,
      // DeepGal-E.C.H.O. 扩展：HUD「侧栏」按钮 → 应用侧栏开合（会话列表/搜索/导入导出）；
      // v0.1.11：会话切换浮层删除，切换会话统一走应用侧栏
      onSider: typeof o.onSider === 'function' ? o.onSider : null,
      /* DeepGal-E.C.H.O. 扩展（v0.1.6）：分支切换 ‹ k/n ›（delta=-1 上一个 / 1 下一个） */
      onBranchSwitch: typeof o.onBranchSwitch === 'function' ? o.onBranchSwitch : null,
      // 收起舞台（1.0.0）：收起按钮→onCollapse（content 冻结会话）；
      // GALGAME 胶囊从收起恢复→onExpand（content 解冻并对齐当前 URL）
      onCollapse: typeof o.onCollapse === 'function' ? o.onCollapse : null,
      onExpand: typeof o.onExpand === 'function' ? o.onExpand : null,
      // DeepGal-E.C.H.O. 扩展：语音输入 / 搜索开关 / 每回合朗读
      onVoiceClick: typeof o.onVoiceClick === 'function' ? o.onVoiceClick : null,
      onSearchToggle: typeof o.onSearchToggle === 'function' ? o.onSearchToggle : null,
      onSpeak: typeof o.onSpeak === 'function' ? o.onSpeak : null,
      /* DeepGal-E.C.H.O. 扩展（v0.2.5）：自动朗读逐句入口/停止、最后一条回复重播 */
      onAutoRead: typeof o.onAutoRead === 'function' ? o.onAutoRead : null,
      onAutoReadStop: typeof o.onAutoReadStop === 'function' ? o.onAutoReadStop : null,
      onReplay: typeof o.onReplay === 'function' ? o.onReplay : null,
      // DeepGal-E.C.H.O. 扩展：♥ pill 打开好感度曲线浮层时通知宿主——宿主按最新 store
      // 重算可见路径曲线后调 setAffectionCurve 回推（onSpeak 同款接线模式）
      onAffectionCurve: typeof o.onAffectionCurve === 'function' ? o.onAffectionCurve : null,
      /* DeepGal-E.C.H.O. 扩展：场景浮层点选回写 onScenePick(item|null)——item 为推入的
         场景项 {id,name,src}，null=选了「无背景」项。老插件在这里是改 settings
         storage 走热更；DeepGal-E.C.H.O. 无 chrome.storage，改为回调宿主落盘（onSpeak
         同款接线模式），vendor 内部不写任何 storage */
      onScenePick: typeof o.onScenePick === 'function' ? o.onScenePick : null,
      /* DeepGal-E.C.H.O. 扩展（v0.2.0 测试模式）：⋯ 菜单「测试模式」开关 → 通知宿主切换。
         开关状态（localStorage chatbox:gal-testmode）由驱动层持有，vendor 只负责
         菜单文案与勾选标记（宿主切换后经 setTestMode 回推同步） */
      onTestMode: typeof o.onTestMode === 'function' ? o.onTestMode : null
    };

    /* ---- 运行时状态 ---- */
    var host = null, shadow = null;
    var els = {};                 // 关键节点引用
    var mounted = false;
    var hidden = false;
    var hiddenByCollapse = false; // 收起按钮置位：区分上传流程的临时 hide，胶囊恢复时只在这一路通知 onExpand
    var status = 'idle';          // idle | thinking | playing | waiting
    var queue = [];
    var current = null;           // { seg, text, shown, done, scheduled, codeTimer, raf, lastT, acc }
    var pendingChoices = null;
    var pendingSpeak = '';
    var lastRow = null;           // 末句留在对话框；下一段开始/收起对话框时才归档
    var overflowBackup = null;
    var winHandler = null;
    var toastTimer = null;
    var afterTimer = null;
    var prompts = [];             // 预制提示词 {id,label,text}
    /* DeepGal-E.C.H.O. 扩展：驱动层经 setBgScenes 推入的场景库 {id,name,src}[]——
       老插件 dshgal.bgs.v1 storage 场景库的替代数据源（详见场景切换浮层区） */
    var bgScenes = [];
    var charImgFailed = false;    // 立绘图加载失败后整个退回 none，换图才重试
    var emotionImgFailed = {};    // 差分图按 URL 记失败：一张差分挂了不能连坐整个角色
    var appliedCharSrc = '';      // img 当前实际挂的 src（onerror 时判定这次失败记在谁头上）
    var tableAnchor = null;       // 流式表格逐行到达，记着上一张可续排的表
    var charPos = normalizeCharPos(o.charPos); // 立绘归一化位置 null|{x,y}（0.5.0）
    var charScale = normalizeCharScale(o.charScale); // 立绘缩放 0.4~2.5（0.6.0）
    var dragState = null;         // 立绘拖动进行中的 pointer 状态
    var resizeState = null;       // 立绘缩放拖动进行中的 pointer 状态（0.6.0）
    var scaleTimer = null;        // 缩放落盘防抖计时
    var lastDragMovedAt = 0;      // 最近一次真拖动/缩放的时间：短暂窗口内吞掉误触 dblclick
    var altDrag = false;          // 按住 Alt：立绘临时可直拖
    /* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：触屏手势层状态——见 els.char 的
       pointerdown 接线与 onTouchMove/onTouchUp */
    var touchPts = new Map();     // pointerId -> {x,y,sx,sy}（当前/起点）
    var pinchBase = null;         // 捏合基线 {dist, scale}
    var touchPressTimer = 0;      // 长按复位计时器（650ms）
    var resizeObserver = null;    // scene 尺寸变化时重铺 charPos
    var themeObserver = null;     // 跟随应用主题：body 的 dark 类 / data-ds-dark-theme 变化时重判 is-light
    var winKeyUpHandler = null;   // Alt 松开
    var winBlurHandler = null;    // 失焦兜底清 Alt
    var affection = null;         // 好感度 HUD 状态 {value,min,max}（null=隐藏）
    var affTimer = null;          // delta 短暂显示计时
    var affCurvePoints = null;    // DeepGal-E.C.H.O. 扩展：曲线数据 number[]|null（setAffectionCurve 维护）
    var userFiles = [];           // 舞台 composer 已选附件 {dataUrl,name}（0.8.0-preview.2）

    var reduceMotion = false;
    try {
      reduceMotion = window.matchMedia &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    } catch (_) { /* 老环境无 matchMedia，按不降级处理 */ }

    /* 追赶判定（DeepGal-E.C.H.O. v0.1.10 调曲线 / v1.0.0.Prev 精简）：流式到达快于打字机时
       queue 会积压（一段在打、后面的段落排队），不加速观众就得干等。
       老版积压 > 2 段就一口三倍速，快 API 下积压几乎常驻，打字全程 78 字/秒，
       肉眼根本读不出"逐字"；现在积压 > 4 段才起步 2 倍速，之后每多 1 段 +0.5 倍、
       封顶 5 倍，段落间停顿同步压到 50%——积压深了确实要赶，但底线是先让人看得见
       在打字。原来 HUD 的「追赶:关/开」手动开关（恒 4 倍 + 停顿压 30%）已删：
       它和这里的自动判定语义重复，且一开就永久加速、刷新又悄悄复位，用户既看不懂
       「追赶」在追什么，也感知不到当前倍速，只剩两个互相打架的加速通道。
       只留自动追赶后，5 倍封顶保证流再快也终会被追平（流结束后队列仍在消耗）。 */
    function effCps() {
      var q = queue.length;
      if (q <= 4) return opts.cps;
      return opts.cps * Math.min(2 + (q - 4) * 0.5, 5);
    }
    function pauseScale() { return queue.length > 4 ? 0.5 : 1; }

    /* =========================================================================
     * DOM 构建
     * ====================================================================== */
    function buildDom() {
      var stage = mk('div', 'dshgal-stage');
      stage.style.setProperty('--dshgal-char', opts.charColor);
      stage.style.setProperty('--dshgal-theme', opts.themeColor);
      els.stage = stage; // 先记下引用：applyCharMode 要靠它切换 no-char 列宽
      applyStageColor(); // --dshgal-page + is-light/is-dark 主题类（默认深色，观感不变）

      /* 背景图层：stage 第一个子节点，垫在所有控件之下（applyBg 负责点亮） */
      els.bg = mk('div', 'dshgal-bg');
      stage.appendChild(els.bg);

      /* HUD */
      var hud = mk('div', 'dshgal-hud');
      els.session = mk('div', 'dshgal-session', '');
      hud.appendChild(els.session);
      /* 好感度 pill（0.5.0）：session 有 margin-right:auto，pill 靠右贴在按钮排前 */
      els.affection = mk('div', 'dshgal-affection');
      els.affection.setAttribute('data-band', 'neutral');
      els.affection.title = '好感度';
      /* DeepGal-E.C.H.O. 扩展（v0.1.6）：♥ 后跟 VS15（U+FE0E）强制文本字形呈现——
         部分平台默认把它渲染成 emoji，与「UI 不用 emoji」要求冲突 */
      els.affHeart = mk('span', 'dshgal-aff-heart', '♥\uFE0E');
      els.affValue = mk('span', 'dshgal-aff-value', '');
      els.affDelta = mk('span', 'dshgal-aff-delta', '');
      els.affection.appendChild(els.affHeart);
      els.affection.appendChild(els.affValue);
      els.affection.appendChild(els.affDelta);
      hud.appendChild(els.affection); // setAffection 之前保持隐藏
      var bAuto = mk('button', null, '自动:开');
      bAuto.setAttribute('data-dshgal', 'auto');
      bAuto.setAttribute('aria-pressed', opts.autoAdvance ? 'true' : 'false');
      bAuto.title = '自动推进到下一段';
      var bNew = mk('button', null, '新对话');
      bNew.setAttribute('data-dshgal', 'newchat');
      bNew.title = '结束当前演出，开一轮新对话';
      /* 场景切换按钮（0.7）：弹出多背景场景浮层（toggleBgScene） */
      var bScene = mk('button', null, '场景');
      bScene.setAttribute('data-dshgal', 'scene');
      bScene.title = '切换场景背景（无背景 / 多张命名场景）';
      /* DeepGal-E.C.H.O. 扩展（v0.1.11）：原「会话」按钮（会话切换浮层）整组删除——
         切换会话统一走应用侧栏；HUD 只留「侧栏」按钮，点击开/关切换 */
      /* DeepGal-E.C.H.O. 扩展：侧栏开关（☰）。Gal 模式下应用侧栏没有常驻入口
         （移动端抽屉、桌面收起态都开不出来），这里补一个；
         onSider 由驱动层决定开桌面侧栏还是移动端抽屉 */
      /* DeepGal-E.C.H.O. 扩展（v0.1.6）：☰/⚙ 改文字「侧栏/设置」——几何符号在部分平台
         会被字体渲染成 emoji 形态，按用户要求舞台 UI 全部去 emoji 化 */
      var bSider = mk('button', 'dshgal-sider', '侧栏');
      bSider.setAttribute('data-dshgal', 'sider');
      bSider.title = '打开/关闭侧栏';
      /* 收起舞台（1.0.0）：0.7.2 曾以「鸡肋」移除主动收起，这次语义明确——
         收起后网页恢复正常使用，插件钉在当前会话继续同步（冻结由 content
         在 onCollapse 里做）；点 GALGAME 胶囊展开。 */
      var bGear = mk('button', 'dshgal-gear', '设置');
      bGear.setAttribute('data-dshgal', 'settings');
      bGear.title = '设置';
      /* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：⋯ 收纳菜单——手机端 HUD 单行放不下
         6 个按钮，次要操作（自动/新对话/场景/侧栏）全部收进来；
         桌面按钮照旧直排（CSS 隐藏本按钮与菜单）。条目动作复用对应按钮/回调
         的语义，自动的文案与按压态跟 HUD 按钮保持一致（syncMoreMenu） */
      var bMore = mk('button', 'dshgal-more', '⋯');
      bMore.setAttribute('data-dshgal', 'more');
      bMore.title = '更多操作';
      bMore.setAttribute('aria-haspopup', 'menu');
      bMore.setAttribute('aria-expanded', 'false');
      var moreMenu = mk('div', 'dshgal-moremenu');
      var mAuto = mk('button', 'dshgal-moreitem', '自动:开');
      var mNew = mk('button', 'dshgal-moreitem', '新对话');
      var mScene = mk('button', 'dshgal-moreitem', '场景');
      /* DeepGal-E.C.H.O. 扩展（v0.1.11）：⋯ 菜单里的「会话」条目随浮层一并删除 */
      var mSider = mk('button', 'dshgal-moreitem', '侧栏');
      /* DeepGal-E.C.H.O. 扩展（v0.2.0 测试模式）：⋯ 菜单「测试模式」开关条目。开态文案带
         ✓ 勾选标记（aria-pressed 驱动菜单条目的高亮样式，与「自动」同款）；
         开关状态由驱动层持有（localStorage chatbox:gal-testmode），点条目走
         onTestMode 回调，宿主切换后经 setTestMode 回推同步文案 */
      var mTest = mk('button', 'dshgal-moreitem', '测试模式');
      mTest.setAttribute('aria-pressed', 'false');
      mAuto.setAttribute('aria-pressed', opts.autoAdvance ? 'true' : 'false');
      moreMenu.appendChild(mAuto); moreMenu.appendChild(mNew);
      moreMenu.appendChild(mScene); moreMenu.appendChild(mSider); moreMenu.appendChild(mTest);
      els.bMore = bMore; els.moreMenu = moreMenu; els.mAuto = mAuto;
      els.mTest = mTest;
      hud.appendChild(bAuto); hud.appendChild(bNew);
      hud.appendChild(bScene);
      hud.appendChild(bSider);
      hud.appendChild(bMore); hud.appendChild(bGear); // ⋯ 在 ⚙ 左边（手机端常驻）
      stage.appendChild(hud);

      /* 场景 */
      var scene = mk('div', 'dshgal-scene');
      els.scene = scene; // charPos/拖动都要按 scene 的可用区域归一化
      els.char = mk('div', 'dshgal-char');
      // data-action 是表情接口：silhouette 靠它换姿势，以后接表情图也按它换 src
      els.char.setAttribute('data-action', '');
      /* DeepGal-E.C.H.O. 扩展（v0.1.8 表情光晕层）：老插件 data-action 的 filter 表情变体
         在 v0.1.6 被整体删除（容器 filter 过渡=逐帧重光栅化，卡顿元凶），剪影
         模式的表情只剩位移差、观感僵硬。这里给 char 垫一层独立光晕节点，静态
         radial-gradient 底、表情只切它的 opacity（合成器动画，零重绘）——
         老插件四档光晕强弱的近似复刻，规则见 CSS 里 .dshgal-char-glow 一节；
         image/slot 模式该层由 CSS display:none 收起（image 模式走 img 的
         filter 变体），不新增任何 JS 状态，char 的几何/手势/缩放逻辑全不涉及 */
      els.char.appendChild(mk('div', 'dshgal-char-glow'));
      // 照片位占位框：真实节点（伪元素被剪影占用），image 模式没图/失败时显示
      els.charSlotBox = mk('div', 'dshgal-char-slot');
      els.charSlotBox.appendChild(mk('div', 'dshgal-char-slot-title', '角色照片位'));
      els.charSlotBox.appendChild(mk('div', 'dshgal-char-slot-hint', '在设置里上传图片'));
      els.char.appendChild(els.charSlotBox);
      /* 拖动/缩放手柄（0.6.0）：挂 scene 而不是 char——char 的 z-index:0 会把
         子树里的手柄一起压到主列之下（「只能拖一次」的根因）。位置由
         syncGrips() 按 char 几何回写；右上拖动、右下缩放，双击复位 */
      els.grip = mk('button', 'dshgal-char-grip', '⠿');
      els.grip.type = 'button';
      els.grip.setAttribute('aria-label', '拖动立绘');
      els.grip.title = '拖动立绘（双击复位位置和大小）';
      scene.appendChild(els.grip);
      els.rszGrip = mk('button', 'dshgal-char-grip dshgal-char-rsz', '⤢');
      els.rszGrip.type = 'button';
      els.rszGrip.setAttribute('aria-label', '调整立绘大小');
      els.rszGrip.title = '往右下拖=放大、往左上拖=缩小（滚轮微调；双击恢复原始大小）';
      scene.appendChild(els.rszGrip);
      scene.appendChild(els.char);
      applyCharScale(charScale); // 初始缩放写进 scene 变量（手柄位置在 mount 后 sync）
      applyCharMode(); // 初始是 none 时直接 display:none，不占位

      /* main 列：transcript + 选项 + 对话框都住进来，钉在 scene 里（char 之后）。
         对话框/选项出现或消失只在这一列内部挤压 transcript；scene 高度只由
         HUD/composer 决定，立绘（scene 内绝对定位）完全不动 */
      els.main = mk('div', 'dshgal-main');
      scene.appendChild(els.main);
      els.transcript = mk('div', 'dshgal-transcript');
      els.main.appendChild(els.transcript);
      /* DeepGal-E.C.H.O. 扩展：来源条（检索结果链接），transcript 与选项之间 */
      els.sources = mk('div', 'dshgal-sources');
      els.main.appendChild(els.sources);
      stage.appendChild(scene);

      /* 选项 */
      els.choices = mk('div', 'dshgal-choices');
      els.choices.style.display = 'none';
      els.main.appendChild(els.choices);

      /* 对话框 */
      var dlg = mk('div', 'dshgal-dialogue');
      dlg.setAttribute('data-state', 'idle');
      els.nameplate = mk('div', 'dshgal-nameplate', opts.charName);
      dlg.appendChild(els.nameplate);
      els.line = mk('div', 'dshgal-line', '');
      dlg.appendChild(els.line);
      var dots = mk('span', 'dshgal-dots');
      dots.appendChild(mk('span', 'dshgal-dot'));
      dots.appendChild(mk('span', 'dshgal-dot'));
      dots.appendChild(mk('span', 'dshgal-dot'));
      /* DeepGal-E.C.H.O. 扩展（v1.0.0.Prev 思考计时）：thinking 状态秒数（setStatus 驱动）。
         放进 dots 容器=随其显隐联动（playing/idle 时 dots display:none 自动收起） */
      els.thinksecs = mk('span', 'dshgal-thinksecs', '');
      dots.appendChild(els.thinksecs);
      dlg.appendChild(dots);
      /* DeepGal-E.C.H.O. 扩展（v0.2.x）：思考超时提示（10s 起显示），文案由 setStatus 的计时器填 */
      els.slow = mk('div', 'dshgal-slow', '');
      dlg.appendChild(els.slow);
      els.indicator = mk('span', 'dshgal-indicator', '▼');
      dlg.appendChild(els.indicator);
      els.dialogue = dlg;
      els.main.appendChild(dlg);

      /* composer */
      var composer = mk('div', 'dshgal-composer');
      /* 预设浮层：绝对定位，DOM 上放最前，避免挤进输入行的 flex 布局 */
      els.prompts = mk('div', 'dshgal-prompts');
      composer.appendChild(els.prompts);
      els.pending = mk('div', 'dshgal-pending');
      var pHead = mk('div', 'dshgal-pending-head');
      els.pendingTitle = mk('span', 'dshgal-pending-title', '');
      var pArrow = mk('span', 'dshgal-pending-arrow', '▾');
      /* 编辑按钮（交互修复）：把前情文本填回舞台输入框自己改，清掉待发前情 */
      var pEdit = mk('button', 'dshgal-pending-edit', '编辑');
      pEdit.type = 'button';
      pEdit.title = '把前情文本填回输入框，改完自己发';
      var pX = mk('button', 'dshgal-pending-x', '×');
      pX.type = 'button';
      pX.title = '移除前情';
      pHead.appendChild(els.pendingTitle);
      pHead.appendChild(pArrow);
      pHead.appendChild(pEdit);
      pHead.appendChild(pX);
      els.pendingBody = mk('div', 'dshgal-pending-body', '');
      els.pending.appendChild(pHead);
      els.pending.appendChild(els.pendingBody);
      composer.appendChild(els.pending);

      /* 已附图行（交互修复）：站点 composer 的附件缩略图镜像，content 轮询回填 */
      els.attach = mk('div', 'dshgal-attach');
      els.attachTitle = mk('span', 'dshgal-attach-title', '');
      els.attachThumbs = mk('div', 'dshgal-attach-thumbs');
      els.attach.appendChild(els.attachTitle);
      els.attach.appendChild(els.attachThumbs);
      composer.appendChild(els.attach);

      /* 已选附件 chip 行（0.8.0-preview.2）：用户通过 📎 选的文件，发送时随消息
         一起交 bridge 上传；与已附图行同款布局（标题 + 列表，flex-wrap） */
      els.filechips = mk('div', 'dshgal-filechips');
      els.filechipTitle = mk('span', 'dshgal-filechips-title', '');
      els.filechipList = mk('div', 'dshgal-filechips-list');
      els.filechips.appendChild(els.filechipTitle);
      els.filechips.appendChild(els.filechipList);
      composer.appendChild(els.filechips);

      var row = mk('div', 'dshgal-composer-row');
      els.promptsBtn = mk('button', 'dshgal-prompts-btn', '预设');
      els.promptsBtn.type = 'button';
      els.promptsBtn.setAttribute('data-dshgal', 'prompts');
      els.promptsBtn.title = '常用台词，点一条填进输入框';
      els.promptsBtn.style.display = 'none'; // setPrompts 之前没有列表，先藏着
      /* DeepGal-E.C.H.O. v0.1.12：旧「上传」按钮已删除——它和「附件」功能重叠且宿主没有
         真实上传入口（onUpload 空实现）。文件统一从下面的「附件」按钮选。 */
      /* 附件按钮（0.8.0-preview.2）：📎 开自己的隐藏 file input（multiple，不限
         类型——站点自身的 accept/大小限制会兜）。只读用户选的文件，站点 DOM 只碰
         input[type=file] + 发送按钮，与 bridge.attachFiles 同口径 */
      els.clipBtn = mk('button', 'dshgal-clip', '附件');
      els.clipBtn.type = 'button';
      els.clipBtn.setAttribute('data-dshgal', 'clip');
      els.clipBtn.setAttribute('aria-label', '附带文件');
      els.clipBtn.title = '附带文件（随消息一起发送）';
      els.fileInput = document.createElement('input');
      els.fileInput.type = 'file';
      els.fileInput.multiple = true;
      els.fileInput.style.display = 'none';
      els.fileInput.setAttribute('data-dshgal', 'file-input');
      els.fileInput.addEventListener('change', function () {
        try { addUserFiles(els.fileInput.files); } catch (_) { /* 忽略 */ }
        els.fileInput.value = ''; // 清空原生值：允许同一文件再次选择
      });
      els.clipBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        try { els.fileInput.click(); } catch (_) { /* 忽略 */ }
      });
      composer.appendChild(els.fileInput); // 隐藏 input 住在 composer 里，随舞台生死
      /* 参考图开关（v1.2.3）：PIC 模式里选择本轮是否把附件/立绘送给生图模型。
         默认关——部分生图模型不支持图片输入。开关只改输入框里的标记，发送端
         仍只认 [draw_pic] / [draw_pic_ref] 一条解析路径。 */
      els.refBtn = mk('button', 'dshgal-draw dshgal-ref', '参考图');
      els.refBtn.type = 'button';
      els.refBtn.setAttribute('data-dshgal', 'draw-ref');
      els.refBtn.setAttribute('aria-label', '生图参考图');
      els.refBtn.setAttribute('aria-pressed', 'false');
      els.refBtn.title = '本轮生图把当前附件/角色立绘作为参考图（默认关闭；模型不支持图片输入时请保持关闭）';
      els.refBtn.style.display = opts.imageGenEnabled ? '' : 'none';
      els.refBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var on = !els.refBtn.classList.contains('is-on');
        els.refBtn.classList.toggle('is-on', on);
        els.refBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
        var value = els.input.value;
        var re = /\[[ \t]*draw_pic(?:[ \t]*:[ \t]*(?:ref|reference)|_ref)?[ \t]*\]/gi;
        if (re.test(value)) {
          els.input.value = value.replace(re, on ? '[draw_pic_ref]' : '[draw_pic]');
          els.input.dispatchEvent(new Event('input', { bubbles: true }));
        }
        els.input.focus();
      });
      /* 画图按钮（v1.2.2）：与输入区的 [draw_pic] 同一条解析路径——只把标记插进
         输入框，发不发、画不画由用户按发送决定；不另做状态机 */
      els.drawBtn = mk('button', 'dshgal-draw', '画图');
      els.drawBtn.type = 'button';
      els.drawBtn.setAttribute('data-dshgal', 'draw');
      els.drawBtn.setAttribute('aria-label', '画图');
      els.drawBtn.title = '插入 [draw_pic]：本回合让角色画一张当前场景；可先点「参考图」决定是否带图';
      els.drawBtn.style.display = opts.imageGenEnabled ? '' : 'none';
      els.drawBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var value = els.input.value;
        var marker = els.refBtn && els.refBtn.classList.contains('is-on') ? '[draw_pic_ref]' : '[draw_pic]';
        els.input.value = value.trim()
          ? value.replace(/\s+$/, '') + ' ' + marker
          : marker;
        els.input.dispatchEvent(new Event('input', { bubbles: true }));
        els.input.focus();
      });
      /* 语音输入按钮（DeepGal-E.C.H.O.）：🎤 录音与 ASR 都在驱动层，舞台只报回调 */
      els.voiceBtn = mk('button', 'dshgal-voice', '语音');
      els.voiceBtn.type = 'button';
      els.voiceBtn.setAttribute('data-dshgal', 'voice');
      els.voiceBtn.setAttribute('aria-label', '语音输入');
      els.voiceBtn.title = '语音输入（DeepSeek ASR）';
      els.voiceBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        if (cbs.onVoiceClick) cbs.onVoiceClick();
      });
      /* 网页搜索开关（DeepGal-E.C.H.O.）：🌐 开关状态自持，回调驱动层写设置 */
      els.searchBtn = mk('button', 'dshgal-search', '搜索');
      els.searchBtn.type = 'button';
      els.searchBtn.setAttribute('data-dshgal', 'search');
      els.searchBtn.setAttribute('aria-label', '网页搜索');
      els.searchBtn.title = '网页搜索开关（DeepSeek 智能搜索）';
      els.searchBtn.classList.toggle('is-on', !!opts.searchOn);
      els.searchBtn.setAttribute('aria-pressed', opts.searchOn ? 'true' : 'false');
      els.searchBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        var next = !els.searchBtn.classList.contains('is-on');
        setSearchOn(next);
        if (cbs.onSearchToggle) cbs.onSearchToggle(next);
      });
      els.input = document.createElement('textarea');
      els.input.className = 'dshgal-input';
      els.input.rows = 1;
      els.input.placeholder = '说点什么……（Enter 发送 / Shift+Enter 换行）';
      var send = mk('button', 'dshgal-send', '发送');
      send.type = 'button';
      send.setAttribute('data-dshgal', 'send');
      send.title = '发送';
      row.appendChild(els.promptsBtn);
      row.appendChild(els.clipBtn);
      row.appendChild(els.refBtn);
      row.appendChild(els.drawBtn);
      row.appendChild(els.voiceBtn);
      row.appendChild(els.input);
      row.appendChild(els.searchBtn);
      row.appendChild(send);
      composer.appendChild(row);
      stage.appendChild(composer);

      /* 胶囊与 toast */
      els.pill = mk('button', 'dshgal-pill', 'GALGAME');
      els.pill.type = 'button';
      stage.appendChild(els.pill);
      els.toast = mk('div', 'dshgal-toast', '');
      stage.appendChild(els.toast);

      /* 历史图片放大浮层（交互修复）：点历史缩略图整屏看大图，点任意处关闭 */
      els.lightbox = mk('div', 'dshgal-lightbox');
      els.lightboxImg = document.createElement('img');
      els.lightboxImg.alt = '';
      els.lightboxImg.decoding = 'async'; /* DeepGal-E.C.H.O. 补丁（内存优化）：大图解码不阻塞主线程 */
      els.lightbox.appendChild(els.lightboxImg);
      stage.appendChild(els.lightbox);
      els.lightbox.addEventListener('click', function (e) {
        e.stopPropagation();
        closeLightbox();
      });

      /* DeepGal-E.C.H.O. 扩展（v0.1.11）：会话切换浮层的 DOM（mask/抽屉/搜索框/列表）
         整组删除——切换会话统一走应用侧栏 */

      /* 场景切换浮层（0.7）：半透明 backdrop 盖满舞台（点空白=关闭），
         面板挂在 backdrop 里悬浮 HUD 下方；z-index 7/8 压过其他浮层 */
      els.sceneBack = mk('div', 'dshgal-sceneback');
      els.sceneList = mk('div', 'dshgal-scenelist');
      els.sceneBack.appendChild(els.sceneList);
      stage.appendChild(els.sceneBack);
      /* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：⋯ 菜单面板挂在 stage 下（z8，与场景
         浮层同层；场景浮层开着时菜单被 backdrop 盖住，点 backdrop 先关菜单） */
      stage.appendChild(els.moreMenu);

      /* DeepGal-E.C.H.O. 扩展：好感度曲线浮层——实底面板挂 stage 下（z8，与场景/⋯菜单
         同层）。head(标题+回合统计) / plot(内联 SVG 折线) / empty(空数据提示)
         三段；内容由 setAffectionCurve → renderAffCurve 重建，开合只切 is-open */
      els.affCurve = mk('div', 'dshgal-affcurve');
      els.affCurve.setAttribute('data-band', 'neutral');
      var affCurveHead = mk('div', 'dshgal-affcurve-head');
      els.affCurveTitle = mk('span', 'dshgal-affcurve-title', '好感度曲线');
      els.affCurveRange = mk('span', 'dshgal-affcurve-range', '');
      affCurveHead.appendChild(els.affCurveTitle);
      affCurveHead.appendChild(els.affCurveRange);
      els.affCurvePlot = mk('div', 'dshgal-affcurve-plot');
      els.affCurveEmpty = mk('div', 'dshgal-affcurve-empty', '暂无数据——先聊几轮');
      els.affCurve.appendChild(affCurveHead);
      els.affCurve.appendChild(els.affCurvePlot);
      els.affCurve.appendChild(els.affCurveEmpty);
      stage.appendChild(els.affCurve);

      /* 事件（都在 shadow 内，随宿主一起销毁，无需解绑） */
      dlg.addEventListener('click', function () { userAdvance(); });
      bAuto.addEventListener('click', function () {
        opts.autoAdvance = !opts.autoAdvance;
        bAuto.setAttribute('aria-pressed', opts.autoAdvance ? 'true' : 'false');
        bAuto.textContent = opts.autoAdvance ? '自动:开' : '自动:关';
      });
      /* DeepGal-E.C.H.O. 扩展：☰ 开/关应用侧栏（桌面=展开收起的 Sider；移动端=抽屉）；
         v0.1.11 起为切换开关——开着就关、关着就开（驱动层决定当前态） */
      bSider.addEventListener('click', function (e) {
        e.stopPropagation();
        if (cbs.onSider) cbs.onSider();
      });
      /* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：⋯ 菜单开合与条目。outside 关闭挂
         stage 捕获段（shadow 卸载即销毁，不泄漏）；打开时先同步一次文案，
         自动条目直接触发对应 HUD 按钮的 click，再回同步菜单文案 */
      function syncMoreMenu() {
        if (!els.mAuto) return;
        els.mAuto.textContent = bAuto.textContent;
        els.mAuto.setAttribute('aria-pressed', bAuto.getAttribute('aria-pressed') || 'false');
      }
      function toggleMoreMenu(force) {
        if (!els.moreMenu || !els.bMore) return;
        var open = typeof force === 'boolean'
          ? force
          : !els.moreMenu.classList.contains('is-open');
        if (open) syncMoreMenu();
        els.moreMenu.classList.toggle('is-open', open);
        els.bMore.setAttribute('aria-expanded', open ? 'true' : 'false');
      }
      bMore.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      bMore.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleMoreMenu();
      });
      els.moreMenu.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      els.stage.addEventListener('pointerdown', function (e) {
        // 菜单开着时点在面板/按钮之外 → 关（stage 捕获段，先于推进处理）
        if (!els.moreMenu.classList.contains('is-open')) return;
        if (els.moreMenu.contains(e.target) || e.target === bMore) return;
        toggleMoreMenu(false);
      }, true);
      /* DeepGal-E.C.H.O. 扩展：♥ pill 开/关好感度曲线浮层。pointerdown stopPropagation
         与 bMore 同款防误触；无数据（affection 为 null/pill 隐藏）点了给 toast。
         面板同款外点关闭：stage 捕获段，点在面板/♥ 之外 → 收起（♥ 自己的
         click 再点一次=关闭，与 ⋯ 菜单开合语义一致） */
      els.affection.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      els.affection.addEventListener('click', function (e) {
        e.stopPropagation();
        if (!affection) { toast('好感度还没开哦，打开才能看到心情变化'); return; }
        toggleAffCurve();
      });
      els.affCurve.addEventListener('pointerdown', function (e) { e.stopPropagation(); });
      els.stage.addEventListener('pointerdown', function (e) {
        if (!els.affCurve.classList.contains('is-open')) return;
        /* ♥ 是 pill（含心形/数值子节点），用 contains 判定——点在子节点上
           不算「面板外」，否则会先关再被 click 重开、淡入动画每点重放 */
        if (els.affCurve.contains(e.target) || els.affection.contains(e.target)) return;
        toggleAffCurve(false);
      }, true);
      function runMoreItem(item, action) {
        item.addEventListener('click', function (e) {
          e.stopPropagation();
          action();
          toggleMoreMenu(false);
        });
      }
      runMoreItem(mAuto, function () { bAuto.click(); syncMoreMenu(); });
      runMoreItem(mNew, function () { if (cbs.onNewChat) cbs.onNewChat(); });
      runMoreItem(mScene, function () { toggleBgScene(); });
      runMoreItem(mSider, function () { if (cbs.onSider) cbs.onSider(); });
      /* DeepGal-E.C.H.O. 扩展（v0.2.0 测试模式）：⋯ 菜单「测试模式」条目 → 通知宿主切换；
         开/关文案与勾选标记由 setTestMode 同步（宿主持有状态并回推） */
      runMoreItem(mTest, function () { if (cbs.onTestMode) cbs.onTestMode(); });
      syncMoreMenu();
      /* DeepGal-E.C.H.O. 扩展（v0.2.0 测试模式）：「测试模式」菜单条目。开态文案/勾选标记
         由 setTestMode（create 层，挂载点在返回 API 对象上）同步；状态本体
         （localStorage chatbox:gal-testmode）由驱动层持有，这里只渲染。
         观察态（舞台半透明）与数据面板都在驱动层实现，vendor 不感知 */
      /* 收起按钮（1.0.0）：舞台自己先收（GALGAME 胶囊待命），会话冻结交给
         content 在 onCollapse 里做——就算 content 侧出错，舞台也照常收起 */
      bNew.addEventListener('click', function () { if (cbs.onNewChat) cbs.onNewChat(); });
      /* 场景按钮：开合浮层。浮层开着时按钮被 backdrop 盖住，点它会先落到
         backdrop 的 click（关闭浮层），自然形成「再点一次按钮也关闭」 */
      bScene.addEventListener('click', function (e) {
        e.stopPropagation();
        toggleBgScene();
      });
      els.sceneBack.addEventListener('click', function (e) {
        // 点在 backdrop 空白（面板外）→ 关闭；点在场景项上由项自己处理
        if (e.target !== els.sceneBack) return;
        e.stopPropagation();
        toggleBgScene(false);
      });
      bGear.addEventListener('click', function () { if (cbs.onSettings) cbs.onSettings(); });
      els.pill.addEventListener('click', function () { show(); }); // 收起恢复也走 show（show 里区分来源并通知 onExpand）
      els.promptsBtn.addEventListener('click', function (e) {
        e.stopPropagation();
        togglePrompts();
      });
      /* DeepGal-E.C.H.O. v0.1.12：旧「上传」按钮的 click 监听随按钮一起删除 */
      /* 立绘拖动/缩放（0.6.0）：手柄挂 scene（层序修复），右上拖动、右下缩放，
         滚轮微调大小，双击复位；按住 Alt 时立绘本体可直拖。全程
         preventDefault+stopPropagation，绝不会触发舞台推进。
         真拖动/缩放刚结束的 600ms 内吞掉 dblclick，防「拖完弹回」误复位 */
      els.grip.addEventListener('pointerdown', function (e) {
        e.stopPropagation(); // 不 preventDefault：保住后续 click/dblclick 序列
        startCharDrag(e);
      });
      els.grip.addEventListener('wheel', onGripWheel, { passive: false });
      els.grip.addEventListener('dblclick', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() - lastDragMovedAt < 600) return; // 拖完的尾随双击不算
        resetCharAll(); // 双击复位位置+大小（charPos=null、scale=1）
      });
      els.grip.addEventListener('click', function (e) { e.stopPropagation(); });
      els.grip.addEventListener('keydown', function (e) { e.stopPropagation(); });
      els.rszGrip.addEventListener('pointerdown', function (e) {
        e.stopPropagation(); // 不 preventDefault：保住后续 click/dblclick 序列
        startCharResize(e);
      });
      els.rszGrip.addEventListener('wheel', onGripWheel, { passive: false });
      els.rszGrip.addEventListener('dblclick', function (e) {
        e.preventDefault();
        e.stopPropagation();
        if (Date.now() - lastDragMovedAt < 600) return; // 拖完的尾随双击不算
        applyCharScale(1);
        persistCharScale(0); // 双击恢复原始大小，立即回写
      });
      els.rszGrip.addEventListener('click', function (e) { e.stopPropagation(); });
      els.rszGrip.addEventListener('keydown', function (e) { e.stopPropagation(); });
      els.char.addEventListener('pointerdown', function (e) {
        /* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：触屏手势——单指拖/双指捏合/长按
           复位/轻点推进（见手势层）。指针捕获保证手指滑出立绘照样跟手 */
        if (e.pointerType === 'touch') {
          if (resizeState) return; // 缩放手柄进行中不叠加
          e.preventDefault();      // 压掉原生拖拽/选择/合成 click
          e.stopPropagation();
          touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY });
          try { els.char.setPointerCapture(e.pointerId); } catch (_) { /* 老内核无捕获 */ }
          if (touchPts.size === 1) {
            startCharDrag(e);
            /* move/up 必须挂 window 捕获段：onDragMove/onDragEnd 也在 window
               捕获段且会 stopPropagation——事件到不了 char 层（同节点监听
               按 registration 顺序都执行，stopPropagation 只拦向下的传播）。
               挂 char 层是插桩实测出来的真机必踩坑 */
            window.addEventListener('pointermove', onTouchMove, true);
            window.addEventListener('pointerup', onTouchUp, true);
            window.addEventListener('pointercancel', onTouchUp, true);
            startTouchLongPress(); // 单指按住 650ms 不动 = 复位立绘
          } else if (touchPts.size === 2) {
            // 第二根手指落下 → 切捏合：拆单指拖（已发生的位移保留），以当前
            // 比例为基线，双指张合直接映射缩放
            cancelCharDrag();
            cancelTouchPress();
            pinchBase = { dist: pinchDist(), scale: charScale };
          }
          return;
        }
        /* DeepGal-E.C.H.O. 扩展（v0.1.8）：桌面鼠标直接操作——按住立绘本体即拖（不再
           需要 Alt/手柄），preventDefault 压掉图片原生拖拽与文本选中；推进
           统一在 onDragEnd 的原点分支判定（fromChar），与手机轻点同语义。
           pointerdown preventDefault 的合成 click 行为跨浏览器不一致，
           click 监听因此只拦穿透不再推进，不会双触发 */
        if (dragState || resizeState) return; // 手柄/触摸手势进行中不叠加
        e.preventDefault();
        e.stopPropagation();
        startCharDrag(e, true);
      });
      /* 原地点击不再在这里推进（v0.1.8 起统一走 onDragEnd 的 fromChar 原点
         分支）；只拦穿透到页面委托。触屏路径的合成 click 已被 pointerdown
         preventDefault 压掉 */
      els.char.addEventListener('click', function (e) {
        e.stopPropagation();
      });
      /* DeepGal-E.C.H.O. 扩展（v0.1.8）：滚轮悬在立绘上直接缩放（原来只有手柄能滚） */
      els.char.addEventListener('wheel', onGripWheel, { passive: false });
      /* 长按复位会被系统手势（上下文菜单/选择）抢走，先拦掉 */
      els.char.addEventListener('contextmenu', function (e) { e.preventDefault(); });
      send.addEventListener('click', function () { doSend(); });
      els.input.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
          e.preventDefault();
          e.stopPropagation();
          doSend();
        }
        e.stopPropagation(); // 输入框里的按键不进全局快捷键
      });
      els.input.addEventListener('keyup', function (e) { e.stopPropagation(); });
      els.input.addEventListener('input', function () {
        autoGrowInput(); // 0.8.0-preview.2 自适应增高
        /* v1.2.3：手动输入/删除 [draw_pic_ref] 时同步参考图按钮的选中态，
           避免按钮显示关、实际标记却带参考图 */
        if (!els.refBtn) return;
        var m = /\[[ \t]*draw_pic(?:[ \t]*:[ \t]*(?:ref|reference)|_ref)?[ \t]*\]/i.exec(els.input.value);
        if (!m) return;
        var on = /(?:ref|reference)/i.test(m[0]);
        els.refBtn.classList.toggle('is-on', on);
        els.refBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
      pHead.addEventListener('click', function (e) {
        if (e.target === pX || e.target === pEdit) return; // 按钮自己处理
        els.pending.classList.toggle('is-expanded');
      });
      pEdit.addEventListener('click', function (e) {
        e.stopPropagation();
        var cb = els.pendingOnEdit; // hidePending 会清掉引用，先取
        hidePending();
        if (cb) { try { cb(); } catch (_) { /* 忽略 */ } }
      });
      pX.addEventListener('click', function (e) {
        e.stopPropagation();
        var cb = els.pendingOnRemove; // hidePending 会清掉引用，先取（0.6.0 修：
        hidePending();                // 原来 hidePending 之后永远判空，onRemove 从不触发）
        if (cb) { try { cb(); } catch (_) { /* 忽略 */ } }
      });

      renderPrompts(); // remount 时把 create 之后才 setPrompts 的列表补上
      return stage;
    }

    /* =========================================================================
     * 立绘三态
     * ====================================================================== */

    /* img 懒创建：只有真用到 image 模式才进 DOM */
    function ensureCharImg() {
      if (els.charImg) return els.charImg;
      var img = document.createElement('img');
      img.className = 'dshgal-char-img';
      img.alt = '';
      /* DeepGal-E.C.H.O. 补丁（内存优化）：解码移出主线程——大尺寸 dataURL 立绘同步解码
         会卡打字机动画；async 与绘制管线并行，观感不变 */
      img.decoding = 'async';
      els.char.appendChild(img);
      els.charImg = img;
      return img;
    }

    /* 0.6.0 修：error 监听改成随每次赋值挂/摘。原来用常驻监听读
       img.getAttribute('src') + 当前 emotion 归因——慢网下 A 图在途时切到
       B，A 的 error 后到，会把失败记到 B 头上，健康差分被拉黑到下次换图。
       现在赋值那一刻就把「这次是谁的源」闭包进监听器；成功（load）摘掉 */
    function setCharImgSrc(img, src, isEmotionSrc) {
      var onErr = function () {
        img.removeEventListener('error', onErr);
        if (isEmotionSrc) emotionImgFailed[src] = true; // 差分挂了只记这张
        else charImgFailed = true;                      // 主图挂了整个退回
        appliedCharSrc = '';
        applyCharMode();
      };
      var onOk = function () { img.removeEventListener('error', onErr); };
      img.addEventListener('error', onErr);
      img.addEventListener('load', onOk, { once: true });
      img.setAttribute('src', src);
    }

    /* ---- 表情差分（0.4.0+）：image 模式下按当前情绪键换 img 源 ---- */

    function normalizeEmotionImages(src) {
      var out = {};
      if (!src || typeof src !== 'object' || Array.isArray(src)) return out;
      var keys = emotionKeys();
      for (var i = 0; i < keys.length; i++) {
        var k = keys[i];
        // 只收白名单键；非法/空串存成空串，允许缺失
        if (Object.prototype.hasOwnProperty.call(src, k)) {
          out[k] = validCharImage(src[k]);
        }
      }
      return out;
    }

    function emotionImageFor(name) {
      if (!name || !opts.emotionImages) return '';
      if (!Object.prototype.hasOwnProperty.call(opts.emotionImages, name)) return '';
      return validCharImage(opts.emotionImages[name]);
    }

    function emotionCountValid() {
      var keys = emotionKeys();
      var n = 0;
      for (var i = 0; i < keys.length; i++) {
        if (opts.emotionImages && opts.emotionImages[keys[i]]) n += 1;
      }
      return n;
    }

    /* setEmotion：只认 6 个键，非法忽略；只重算 img 源，
       char 容器几何（top/left/width/height）与 data-action 姿势动画都不动 */
    /* 0.7.1 立绘情绪动画：emotion 键 → 动画类（挂 .dshgal-char，作用于 img）。
       0.8.0-preview.3 起补全至 31 键全覆盖：得意 → proud（挺胸抬颌）、冷淡 → chill（偏头冷哼）。
       「平静」刻意不配动画——『不动』即平静的表达，也是其他动画的对照基准（0.8.0-preview.3 定）；
       没映射的键不播。reduced-motion 下被全局降级规则禁掉。 */
    var EMOTION_ANIMS = {
      '大笑': 'bounce', '兴奋': 'bounce', '微笑': 'bounce-lite',
      '难过': 'sink', '哭': 'sink', '担忧': 'sink', '委屈': 'sink', '羡慕': 'sink', '忧伤': 'sink',
      '生气': 'tremble', '嘟嘴': 'tremble', '嫌弃': 'tremble', '警觉': 'tremble',
      '惊讶': 'pop', '眨眼': 'pop', '惊恐': 'pop',
      '得意': 'proud', '冷淡': 'chill',
      '害羞': 'sway', '脸红': 'sway', '心疼': 'sway', '困惑': 'sway', '傲娇脸': 'sway', '爱慕': 'sway',
      '犯困': 'drowse', '思考': 'drowse', '无语': 'drowse', '疲惫': 'drowse', '认真': 'drowse', '想入非非': 'drowse'
    };
    var animTimer = null;

    function playEmotionAnim(key) {
      if (!els.char) return;
      var cls = els.char.classList;
      for (var i = cls.length - 1; i >= 0; i--) {
        if (cls[i].indexOf('is-anim-') === 0) cls.remove(cls[i]);
      }
      var anim = EMOTION_ANIMS[String(key || '')];
      if (!anim) return;
      void els.char.offsetWidth; // 强制 reflow，连续切表情时动画每次都重放
      cls.add('is-anim-' + anim);
      if (animTimer) clearTimeout(animTimer);
      animTimer = setTimeout(function () {
        if (els.char) els.char.classList.remove('is-anim-' + anim);
        animTimer = null;
      }, 2800);
    }

    function setEmotion(name) {
      var key = String(name || '');
      if (!key || emotionKeys().indexOf(key) < 0) return;
      var changed = opts.emotion !== key;
      opts.emotion = key;
      applyCharMode();
      if (changed) {
        playEmotionAnim(key); // 同键重设不重播（历史导入会连发同键）
        // 0.7.6：把「真正切上的表情」回告 content，队列里的 emotion 段切完后
        // 镜像 state.emotion 仍准确（settings 热更/重挂舞台补发时不会用旧值）。
        if (typeof opts.onEmotion === 'function') {
          try { opts.onEmotion(key); } catch (e) { /* 忽略 */ }
        }
      }
    }

    /* 页面底色与浅/深主题：DeepGal-E.C.H.O. 集成改为跟随应用主题——读 body 的 dark 类
       与 data-ds-dark-theme 属性决定 is-light/is-dark（只读类名，不碰其他逻辑）；
       --dshgal-page 仅作应用令牌缺失时的兜底底色（深色态沿用 stageColor，
       浅色态铺浅底），面板/文字实际颜色由 --dsw-alias-* 继承自动切换 */
    function applyStageColor() {
      if (!els.stage) return;
      var appDark = false;
      try {
        var b = document.body;
        appDark = !!(b && (b.classList.contains('dark') || b.hasAttribute('data-ds-dark-theme')));
      } catch (_) { appDark = false; }
      opts.isLight = !appDark;
      els.stage.style.setProperty('--dshgal-page', appDark ? opts.stageColor : '#f3f6fb');
      els.stage.classList.toggle('is-light', opts.isLight);
      els.stage.classList.toggle('is-dark', !opts.isLight);
    }

    function applyCharMode() {
      if (!els.char) return;
      var mode = opts.charMode;
      var cls = els.char.classList;
      var hidden = false;
      if (mode === 'image') {
        // 图片源优先级：差分 emotionImages[emotion] → charImage → 照片位/none
        var eSrc = emotionImageFor(opts.emotion);
        var eOk = eSrc && !emotionImgFailed[eSrc];
        var cOk = opts.charImage && !charImgFailed;
        if (eOk || cOk) {
          // 图片模式：显示立绘图（差分优先），照片位收起
          var src = eOk ? eSrc : opts.charImage;
          cls.add('is-image');
          cls.remove('is-slot');
          els.char.style.display = '';
          var img = ensureCharImg();
          img.style.display = 'block';
          appliedCharSrc = src; // onerror 靠闭包归因（setCharImgSrc），这里留作状态记录
          if (img.getAttribute('src') !== src) setCharImgSrc(img, src, eOk);
        } else if (opts.charSlot) {
          // image 模式但没图（或差分+主图都加载失败）：亮出照片占位框，剪影不许出现
          cls.remove('is-image');
          cls.add('is-slot');
          els.char.style.display = '';
          appliedCharSrc = '';
          if (els.charImg) els.charImg.style.display = 'none';
        } else {
          // image 但关了照片位又没图/失败：整个收掉，与旧行为一致
          cls.remove('is-image');
          cls.remove('is-slot');
          els.char.style.display = 'none';
          appliedCharSrc = '';
          if (els.charImg) els.charImg.style.display = 'none';
          hidden = true;
        }
      } else if (mode === 'silhouette') {
        // 剪影模式照旧，照片位收起
        cls.remove('is-image');
        cls.remove('is-slot');
        els.char.style.display = '';
        appliedCharSrc = '';
        if (els.charImg) els.charImg.style.display = 'none';
      } else {
        // none：整个收掉，与旧行为一致（image 模式的无图/失败分支已在上面处理）
        cls.remove('is-image');
        cls.remove('is-slot');
        els.char.style.display = 'none';
        appliedCharSrc = '';
        if (els.charImg) els.charImg.style.display = 'none';
        hidden = true;
      }
      // 没有立绘/照片位时整列放宽一档（.no-char），transcript 仍然居中
      if (els.stage) els.stage.classList.toggle('no-char', hidden);
      // 重新显示/隐藏后按当前几何重铺 charPos（隐藏时 layoutCharPos 自己跳过）
      layoutCharPos();
    }

    /* 背景图走独立图层 .dshgal-bg：不再整段覆盖舞台 background，
       底色/噪点/暗角全保留，控件 z-index 都在图层之上，不会被图吞掉 */
    function applyBg() {
      if (!els.bg || !els.stage) return;
      var src = opts.bgImage;
      if (!src) {
        els.bg.style.backgroundImage = '';
        els.bg.classList.remove('is-on');
        els.stage.classList.remove('has-bg');
        if (bgSceneOpen()) renderSceneList(); // 场景浮层开着：高亮跟着切到「无背景」
        return;
      }
      var safe = String(src).replace(/\\/g, '').replace(/"/g, '%22');
      els.bg.style.backgroundImage = 'url("' + safe + '")';
      els.bg.classList.add('is-on');
      els.stage.classList.add('has-bg');
      if (bgSceneOpen()) renderSceneList(); // 场景浮层开着：高亮跟着切到新场景
    }

    /* =========================================================================
     * 立绘位置 / 自由拖动 / 好感度 HUD（0.5.0）
     * ====================================================================== */

    /* charPos 归一化几何：left = x * (sceneW - charW)，top 同理。
       只写 style.left/top，绝不碰 transform（那是 data-action 姿势动画的）。
       DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：差值不再钳到 ≥0——手机上立绘比 scene
       宽/高是常态（480px 盒 + 向上溢出），maxL/maxT 为负时 0..1 映射
       「右/下贴边 ↔ 左/上贴边」，拖完仍能回到居中默认位（x=1/y=1）；
       旧语义（负值钳 0）会让拖过一次就永远回不了居中 */
    function charMaxOffsets() {
      if (!els.scene || !els.char) return null;
      return {
        maxL: els.scene.clientWidth - els.char.offsetWidth,
        maxT: els.scene.clientHeight - els.char.offsetHeight
      };
    }

    /* 当前 scene 高度允许的最大缩放：立绘底边必须留在 scene 内——
       composer（输入行/上传按钮）在 scene 之外的下缘，底边越界就会盖住它。
       基准高 = offsetHeight / charScale（CSS 是 min(62vh,520px)*scale）。
       隐藏/未挂载/没几何时返回上限，等挂载/展开后 layoutCharPos 再收敛 */
    function sceneScaleCap() {
      if (!els.scene || !els.char || hidden || !els.scene.isConnected) return CHAR_SCALE_MAX;
      var h = els.scene.clientHeight;
      var ch = els.char.offsetHeight;
      if (!h || !ch || !charScale) return CHAR_SCALE_MAX;
      var base = ch / charScale;
      if (!isFinite(base) || base <= 0) return CHAR_SCALE_MAX;
      var cap = Math.floor(((h - 4) / base) * 100) / 100; // 留 4px 余量，两位小数
      return Math.max(CHAR_SCALE_MIN, Math.min(CHAR_SCALE_MAX, cap));
    }

    function layoutCharPos() {
      syncGrips(); // 无论铺不铺，手柄都要跟住 char 当前几何（0.6.0）
      if (!els.char || !els.scene) return;
      // 0.6.0 修：舞台收起（hidden）时 scene 的 rect 是 0，原来会照铺不误，
      // 把立绘位置写成 (0,0)，展开后停在左上角——现在隐藏态一律跳过
      if (hidden) return;
      if (els.char.style.display === 'none') return; // 隐藏时没几何，显示后再铺
      if (!els.scene.isConnected) return;            // 未挂载时 rect 不可信
      // DeepGal-E.C.H.O. v0.1.4：立绘 bottom 锚定、允许向上溢出后，老的「按 scene 上限
      // 收缩」不再适用（会把立绘压小且在布局瞬间误存 0.4~0.8 的缩放）——去掉
      // 收敛，缩放只由用户手柄/滚轮和设置决定
      if (!charPos) return;
      var m = charMaxOffsets();
      if (!m) return;
      els.char.style.left = (charPos.x * m.maxL) + 'px';
      els.char.style.top = (charPos.y * m.maxT) + 'px';
    }

    /* 手柄跟随（0.6.0）：手柄挂 scene 下，位置按 char 的布局盒回写。
       offsetLeft/Top 不含 data-action 的 transform，手柄钉在布局盒的右上下角，
       姿势动画时立绘微动手柄不动。char 隐藏（none/未挂载/舞台收起）时一起藏 */
    function syncGrips() {
      if (!els.grip || !els.rszGrip || !els.char) return;
      /* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：手机端手势替代手柄——22px 点不中
         （44px 触控标准），且立绘居中溢出布局下手柄会被裁出屏外 */
      if (window.matchMedia('(max-width:720px)').matches) {
        els.grip.style.display = 'none';
        els.rszGrip.style.display = 'none';
        return;
      }
      if (hidden || els.char.style.display === 'none' || !els.char.offsetWidth) {
        els.grip.style.display = 'none';
        els.rszGrip.style.display = 'none';
        return;
      }
      els.grip.style.display = '';
      els.rszGrip.style.display = '';
      var cl = els.char.offsetLeft, ct = els.char.offsetTop;
      var cw = els.char.offsetWidth;
      /* DeepGal-E.C.H.O. 扩展（v0.1.8）：两枚手柄并排钉在立绘可见区右上角——缩放键原来
         钉右下角，大尺寸立绘会压住对话框；top/left 按立绘盒钳进 scene 可视范围，
         立绘放大溢出屏幕顶后手柄仍点得到（直接操作层之外的第二重保险） */
      var gx = Math.min(cl + cw - 52, els.scene.clientWidth - 58);
      var gy = Math.min(Math.max(ct + 6, 8), Math.max(8, els.scene.clientHeight - 32));
      els.grip.style.left = gx + 'px';   // 左：拖动
      els.grip.style.top = gy + 'px';
      els.rszGrip.style.left = (gx + 26) + 'px'; // 右：缩放
      els.rszGrip.style.top = gy + 'px';
    }

    /* 缩放（0.6.0）：只写 scene 的 --dshgal-char-scale（char 视觉尺寸吃它，
       主列保留位固定不动——交互修复），再按新几何重铺 charPos + 手柄。
       DeepGal-E.C.H.O. v0.1.4：立绘改 bottom 锚定、允许向上溢出（压 HUD 后面）后，
       老的 sceneScaleCap（底边不许越过 scene 下缘）失去意义且会在小场景
       测量瞬间把缩放压到 0.4——移除，normalizeCharScale 的 0.4~2.5 兜底还在。
       不触发 onCharScale，持久化由事件层在拖动结束/滚轮防抖后走 persistCharScale */
    function applyCharScale(s) {
      charScale = normalizeCharScale(s);
      /* DeepGal-E.C.H.O. 扩展（v0.1.6 手机适配）：手机基准立绘已是满屏，缩放上限收紧到
         1.5（可调但有界——再大就糊满出屏）；桌面 0.4~2.5 不变 */
      if (window.matchMedia && window.matchMedia('(max-width:720px)').matches) {
        charScale = Math.min(1.5, charScale);
      }
      if (els.scene) els.scene.style.setProperty('--dshgal-char-scale', String(charScale));
      layoutCharPos();
    }

    function persistCharScale(delay) {
      if (scaleTimer) clearTimeout(scaleTimer);
      scaleTimer = setTimeout(function () {
        scaleTimer = null;
        if (cbs.onCharScale) cbs.onCharScale(charScale);
      }, delay || 0);
    }

    /* 交互修复（位置刷新保持）：滚轮缩放走 500ms 防抖落盘——用户滚完立刻
       F5 的话，防抖计时器和 content script 一起被杀，最后那次缩放就丢了。
       pagehide 时若还有未落盘的缩放，立刻同步冲一次（chrome.storage 的写
       已经出仓，页面卸载不影响提交） */
    function onPageHideFlush() {
      if (!scaleTimer) return;
      clearTimeout(scaleTimer);
      scaleTimer = null;
      if (cbs.onCharScale) {
        try { cbs.onCharScale(charScale); } catch (_) { /* 忽略 */ }
      }
    }

    /* 设置 charPos（null 复位到 CSS 默认位置）；只改状态，不触发 onCharMove */
    function applyCharPos(pos) {
      charPos = normalizeCharPos(pos);
      if (!els.char) return;
      if (!charPos) {
        els.char.style.left = '';
        els.char.style.top = '';
        syncGrips(); // 复位后手柄跟随 CSS 默认位置
        return;
      }
      layoutCharPos();
    }

    function resetCharPos() {
      applyCharPos(null);
      if (cbs.onCharMove) cbs.onCharMove(null); // 双击复位回调
    }

    /* 双击拖动手柄：位置和大小一起复位（0.6.0） */
    function resetCharAll() {
      resetCharPos(); // 位置复位（含 onCharMove(null) 回写）
      applyCharScale(1);
      persistCharScale(0);
    }

    function setAltDrag(on) {
      altDrag = !!on;
      if (els.stage) els.stage.classList.toggle('is-alt', altDrag);
    }

    /* 拖动：从手柄开始，或从立绘本体开始（v0.1.8 起鼠标直拖，Alt 不再需要）。
       fromChar 标记立绘本体起手：原地点击（没动）= 推进剧情。
       起点用 getComputedStyle 的 left/top（不含 data-action 的 transform 偏移），
       过程挂在 window 捕获段，指针移出 shadow 也照样跟手 */
    function startCharDrag(e, fromChar) {
      if (dragState || resizeState || !mounted || hidden) return;
      if (!els.char || !els.scene || !els.scene.isConnected) return;
      if (els.char.style.display === 'none') return;
      var cs = window.getComputedStyle(els.char);
      var startLeft = parseFloat(cs.left);
      var startTop = parseFloat(cs.top);
      if (!isFinite(startLeft)) startLeft = 0;
      if (!isFinite(startTop)) startTop = 0;
      dragState = {
        pid: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startLeft: startLeft,
        startTop: startTop,
        lastLeft: startLeft,
        lastTop: startTop,
        moved: false,
        fromChar: !!fromChar
      };
      if (els.stage) els.stage.classList.add('is-dragging');
      window.addEventListener('pointermove', onDragMove, true);
      window.addEventListener('pointerup', onDragEnd, true);
      window.addEventListener('pointercancel', onDragEnd, true);
    }

    /* 缩放手柄拖动（0.6.0；方向按交互修复改为右下=放大、左上=缩小）：
       以起始 scale 为基，往右下拖放大、往左上拖缩小，合计 260px 折一档。
       过程只改 scene 变量，松手才走 persistCharScale 落盘 */
    function startCharResize(e) {
      if (resizeState || dragState || !mounted || hidden) return;
      if (!els.char || !els.scene || !els.scene.isConnected) return;
      if (els.char.style.display === 'none') return;
      resizeState = {
        pid: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        startScale: charScale
      };
      if (els.stage) els.stage.classList.add('is-resizing');
      window.addEventListener('pointermove', onResizeMove, true);
      window.addEventListener('pointerup', onResizeEnd, true);
      window.addEventListener('pointercancel', onResizeEnd, true);
    }

    function onResizeMove(e) {
      if (!resizeState || e.pointerId !== resizeState.pid) return;
      e.preventDefault();   // 不选中文本、不滚动页面
      e.stopPropagation();  // 缩放绝不变成舞台推进
      // 右（dx>0）、下（dy>0）都放大；左上缩小——与窗口右下角拉伸的直觉一致
      var d = (e.clientX - resizeState.startX) + (e.clientY - resizeState.startY);
      applyCharScale(resizeState.startScale + d / 260);
    }

    function onResizeEnd(e) {
      if (!resizeState) return;
      if (e && e.pointerId !== undefined && e.pointerId !== resizeState.pid) return;
      window.removeEventListener('pointermove', onResizeMove, true);
      window.removeEventListener('pointerup', onResizeEnd, true);
      window.removeEventListener('pointercancel', onResizeEnd, true);
      if (els.stage) els.stage.classList.remove('is-resizing');
      resizeState = null;
      if (e) {
        // 收尾事件也吞掉，防尾随 click 误触页面
        e.preventDefault();
        e.stopPropagation();
      }
      lastDragMovedAt = Date.now(); // 紧跟的 dblclick 不许把刚调好的大小复位掉
      persistCharScale(0);
    }

    /* 滚轮微调缩放（0.6.0）：上滚放大、下滚缩小，0.1 一档；
       落盘走防抖，连续滚动不刷 storage，卸载时冲掉 */
    function onGripWheel(e) {
      e.preventDefault();
      e.stopPropagation();
      applyCharScale(charScale + (e.deltaY < 0 ? 0.1 : -0.1));
      persistCharScale(500);
    }

    function onDragMove(e) {
      if (!dragState || e.pointerId !== dragState.pid) return;
      if (!els.char || !els.scene) return;
      e.preventDefault();    // 不选中文本、不触发原生拖拽
      e.stopPropagation();   // 拖动绝不变成舞台推进
      var m = charMaxOffsets();
      if (!m) return;
      var left = dragState.startLeft + (e.clientX - dragState.startX);
      var top = dragState.startTop + (e.clientY - dragState.startY);
      /* DeepGal-E.C.H.O. 扩展（v0.1.5）：maxL/maxT 可为负（立绘溢出），钳制区间取
         [min(0,max), max(0,max)]——正负两个语义都正确 */
      left = Math.min(Math.max(0, m.maxL), Math.max(Math.min(0, m.maxL), left));
      top = Math.min(Math.max(0, m.maxT), Math.max(Math.min(0, m.maxT), top));
      if (left !== dragState.lastLeft || top !== dragState.lastTop) dragState.moved = true;
      dragState.lastLeft = left;
      dragState.lastTop = top;
      els.char.style.left = left + 'px';
      els.char.style.top = top + 'px';
    }

    function onDragEnd(e) {
      if (!dragState) return;
      if (e && e.pointerId !== undefined && e.pointerId !== dragState.pid) return;
      window.removeEventListener('pointermove', onDragMove, true);
      window.removeEventListener('pointerup', onDragEnd, true);
      window.removeEventListener('pointercancel', onDragEnd, true);
      if (els.stage) els.stage.classList.remove('is-dragging');
      var st = dragState;
      dragState = null;
      if (st.moved) {
        lastDragMovedAt = Date.now(); // 紧跟的 dblclick 不许把刚拖到的位置复位掉
        if (e) {
          // 真拖动过的收尾事件也吞掉，防尾随 click 误触页面
          e.preventDefault();
          e.stopPropagation();
        }
      }
      if (!st.moved) {
        /* DeepGal-E.C.H.O. 扩展（v0.1.8）：立绘本体起手的原地点击 = 推进剧情
           （手机轻点同款语义；手柄起手的原地按下仍是静默 no-op） */
        if (st.fromChar) userAdvance();
        return;
      }
      var m = charMaxOffsets();
      /* DeepGal-E.C.H.O. 扩展（v0.1.5）：maxL/maxT 可为负，非 0 即可归一化（负区间下
         x=1 对应居中/上贴边默认位，x=0 对应右/下贴边） */
      var x = m && m.maxL !== 0 ? st.lastLeft / m.maxL : 0;
      var y = m && m.maxT !== 0 ? st.lastTop / m.maxT : 0;
      applyCharPos({ x: x, y: y }); // 归一化再铺回，抹掉亚像素漂移
      if (cbs.onCharMove) cbs.onCharMove({ x: charPos.x, y: charPos.y });
    }

    /* =========================================================================
     * DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：立绘触屏手势层
     *   单指拖动（>6px 才算拖，落盘位置）、双指捏合缩放（松手落盘）、
     *   长按 650ms 复位（位置+大小）、原地轻点=推进剧情（与点对话框同语义）。
     *   桌面 Alt+拖 语义不变；手柄在手机端隐藏（syncGrips 分支）。
     *   pointerdown 已 preventDefault：合成 click 不再触发，推进只走
     *   pointerup 判定，不存在「轻点推进 + click 再推进」双触发。
     *   指针捕获（setPointerCapture）让手指滑出立绘照样跟手。 */
    function cancelCharDrag() {
      // 转捏合/长按复位时拆掉单指拖：window 监听摘除、状态清零（位移保留）
      if (!dragState) return;
      window.removeEventListener('pointermove', onDragMove, true);
      window.removeEventListener('pointerup', onDragEnd, true);
      window.removeEventListener('pointercancel', onDragEnd, true);
      if (els.stage) els.stage.classList.remove('is-dragging');
      dragState = null;
    }

    function cancelTouchPress() {
      if (!touchPressTimer) return;
      clearTimeout(touchPressTimer);
      touchPressTimer = 0;
    }

    function pinchDist() {
      var pts = [];
      touchPts.forEach(function (p) { pts.push(p); });
      return Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
    }

    function onTouchMove(e) {
      if (!touchPts.has(e.pointerId)) return;
      e.preventDefault();
      e.stopPropagation();
      const prev = touchPts.get(e.pointerId);
      touchPts.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: prev.sx, sy: prev.sy });
      // 单指拖出 8px 就不再是「按住」：取消长按复位，避免慢速拖动被误判
      if (Math.hypot(e.clientX - prev.sx, e.clientY - prev.sy) > 8) cancelTouchPress();
      // 捏合中：双指张合直接映射缩放（单指位移交给 startCharDrag 的 window 机制）
      if (pinchBase && touchPts.size >= 2) {
        applyCharScale(pinchBase.scale * pinchDist() / pinchBase.dist);
      }
    }

    function onTouchUp(e) {
      var p = touchPts.get(e.pointerId);
      if (!p) return;
      var wasPinch = !!pinchBase;
      var drift = Math.hypot(e.clientX - p.sx, e.clientY - p.sy);
      touchPts.delete(e.pointerId);
      cancelTouchPress();
      if (wasPinch && touchPts.size < 2) {
        pinchBase = null;
        persistCharScale(300); // 捏合结束落盘（与滚轮同款防抖）
      }
      if (!touchPts.size) {
        window.removeEventListener('pointermove', onTouchMove, true);
        window.removeEventListener('pointerup', onTouchUp, true);
        window.removeEventListener('pointercancel', onTouchUp, true);
        try { els.char.releasePointerCapture(e.pointerId); } catch (_) { /* 无捕获 */ }
      }
      if (wasPinch) return;                 // 捏合后的抬起不再触发推进
      if (touchPts.size) return;            // 还有手指按着（捏合余指）不推进
      if (drift < 6) userAdvance();         // 轻点立绘=推进剧情
    }

    function startTouchLongPress() {
      cancelTouchPress();
      touchPressTimer = setTimeout(function () {
        touchPressTimer = 0;
        cancelCharDrag(); // 手指还按着：先拆拖动，防止复位后继续拖把位置写回去
        resetCharAll();   // 复位位置+大小（含 onCharMove(null)/onCharScale 落盘）
        toast('立绘摆回原位啦');
      }, 650);
    }

    /* ---- 好感度 HUD ----
       setAffection({value,min,max,delta})；setAffection(null) 或 {value:null}
       隐藏 pill（关闭好感度模式时用）。value=0 是合法值，显示 ♥0 */
    function setAffection(info) {
      // 0.6.0 修：数值直调（setAffection(0)）先归一成 {value:0}——原实现
      // !info 会把它吞掉、只加 typeof 判定又会栽在 Number(undefined)=NaN 的
      // 「非法值忽略」分支上（真浏览器冒烟抓出来的），入口归一最干净
      if (typeof info === 'number') info = { value: info };
      if (info == null ||
          (typeof info === 'object' && (info.value === null || info.value === undefined))) {
        affection = null;
        if (affTimer) { clearTimeout(affTimer); affTimer = null; }
        if (els.affection) {
          els.affection.classList.remove('is-on', 'is-pulse');
          if (els.affDelta) els.affDelta.classList.remove('is-show');
        }
        return;
      }
      var v = Number(info.value);
      if (!isFinite(v)) return; // 其它非法值忽略，保持现状
      var min = Number(info.min);
      var max = Number(info.max);
      affection = {
        value: Math.round(v),
        min: isFinite(min) ? Math.round(min) : AFFECTION_MIN,
        max: isFinite(max) ? Math.round(max) : AFFECTION_MAX
      };
      if (!els.affection) return;
      els.affValue.textContent = String(affection.value);
      els.affection.setAttribute('data-band', affectionBand(affection.value));
      els.affection.classList.add('is-on');
      var delta = Number(info.delta);
      if (isFinite(delta) && delta !== 0) {
        els.affDelta.textContent = (delta > 0 ? '+' : '') + Math.round(delta);
        els.affDelta.classList.add('is-show');
        els.affection.classList.remove('is-pulse');
        void els.affection.offsetWidth; // 强制 reflow，让闪烁动画每次都重放
        els.affection.classList.add('is-pulse');
        if (affTimer) clearTimeout(affTimer);
        affTimer = setTimeout(function () {
          if (els.affDelta) els.affDelta.classList.remove('is-show');
          if (els.affection) els.affection.classList.remove('is-pulse');
          affTimer = null;
        }, 1400);
      } else if (els.affDelta) {
        // 无增减的刷新（导入恢复/热更）：顺手收掉上一次可能还挂着的 +N
        els.affDelta.classList.remove('is-show');
      }
    }

    /* ---- DeepGal-E.C.H.O. 扩展：好感度曲线浮层 ----
       setAffectionCurve(points)：points 为本会话当前可见路径的回合好感度序列
       （number[]，每回合一个值；数据维护权在宿主，舞台只渲染），null=清空并
       收起浮层。空数组=开启好感度但还没聊：显示「暂无数据」。折线/节点/数值
       全部内联 SVG 绘制（createElementNS，数值只来自宿主与本地计算） */
    function setAffectionCurve(points) {
      if (points == null) {
        affCurvePoints = null;
        if (els.affCurve && els.affCurve.classList.contains('is-open')) {
          els.affCurve.classList.remove('is-open'); // null 语义=清空并收起
        }
        return;
      }
      var list = [];
      if (Array.isArray(points)) {
        for (var i = 0; i < points.length; i++) {
          var n = Number(points[i]);
          if (isFinite(n)) list.push(Math.round(n));
        }
      }
      affCurvePoints = list;
      if (els.affCurve && els.affCurve.classList.contains('is-open')) {
        renderAffCurve(); // 浮层开着时热更（回合结算/分支切换都会推新数据）
      }
    }

    /* 开/关浮层。打开时先回调 cbs.onAffectionCurve 让宿主按最新 store 重算
       曲线（宿主在回调里 setAffectionCurve 回推），随后按当前数据兜底渲染
       （宿主没接回调或回调异常时也能出图） */
    function toggleAffCurve(force) {
      if (!els.affCurve) return;
      var open = typeof force === 'boolean'
        ? force
        : !els.affCurve.classList.contains('is-open');
      els.affCurve.classList.toggle('is-open', open);
      if (open) {
        if (cbs.onAffectionCurve) {
          try { cbs.onAffectionCurve(); } catch (_) { /* 宿主回调异常不阻塞浮层 */ }
        }
        renderAffCurve();
      }
    }

    /* 按 affCurvePoints 重建 SVG：Y 轴按数据 min/max 各留 12% padding 自适应
       （全部相同值时给 ±2 假带宽，单点也有图形感）；X 轴回合 1..n，点少全标
       刻度、点多标首/中/末。折线色走 --dshgal-aff，面板 data-band 随最新值 */
    function renderAffCurve() {
      if (!els.affCurve || !els.affCurvePlot || !els.affCurveEmpty || !els.affCurveRange) return;
      var pts = Array.isArray(affCurvePoints) ? affCurvePoints : [];
      var has = pts.length > 0;
      els.affCurvePlot.classList.toggle('is-on', has);
      els.affCurveEmpty.style.display = has ? 'none' : '';
      if (!has) {
        els.affCurveRange.textContent = '';
        els.affCurve.setAttribute('data-band', 'neutral');
        els.affCurvePlot.replaceChildren();
        return;
      }
      var last = pts[pts.length - 1];
      els.affCurve.setAttribute('data-band', affectionBand(last));
      els.affCurveRange.textContent = '回合 1..' + pts.length + ' · 最新 ' + last;
      els.affCurvePlot.replaceChildren();

      var NS = 'http://www.w3.org/2000/svg';
      var W = 292, H = 150;             // viewBox 尺寸（面板内区近似），meet 等比铺
      var padL = 10, padR = 38, padT = 16, padB = 20;
      var plotW = W - padL - padR;
      var plotH = H - padT - padB;
      var lo = pts[0], hi = pts[0];
      for (var i = 1; i < pts.length; i++) {
        if (pts[i] < lo) lo = pts[i];
        if (pts[i] > hi) hi = pts[i];
      }
      var pad = Math.max((hi - lo) * 0.12, 2); // 全同值时 hi-lo=0，±2 假带宽
      lo -= pad; hi += pad;
      var span = hi - lo;
      function px(idx) {
        return padL + (pts.length === 1 ? plotW / 2 : (idx * plotW) / (pts.length - 1));
      }
      function py(v) { return padT + ((hi - v) / span) * plotH; }
      function svgEl(tag, cls) {
        var el = document.createElementNS(NS, tag);
        if (cls) el.setAttribute('class', cls);
        return el;
      }

      var svg = svgEl('svg');
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      svg.setAttribute('preserveAspectRatio', 'xMidYMid meet');
      svg.setAttribute('role', 'img');

      /* 回合轴刻度（可选装饰）：细线 + 序号 */
      var axis = svgEl('line', 'dshgal-affcurve-axis');
      axis.setAttribute('x1', padL);
      axis.setAttribute('x2', padL + plotW);
      axis.setAttribute('y1', H - padB + 6);
      axis.setAttribute('y2', H - padB + 6);
      svg.appendChild(axis);
      var tickIdx = [];
      if (pts.length <= 8) {
        for (var t = 0; t < pts.length; t++) tickIdx.push(t);
      } else {
        tickIdx = [0, Math.floor((pts.length - 1) / 2), pts.length - 1];
      }
      for (var k = 0; k < tickIdx.length; k++) {
        var tick = svgEl('text', 'dshgal-affcurve-tick');
        tick.setAttribute('x', px(tickIdx[k]));
        tick.setAttribute('y', H - padB + 16);
        tick.setAttribute('text-anchor', 'middle');
        tick.textContent = String(tickIdx[k] + 1);
        svg.appendChild(tick);
      }

      /* 折线（单点画不出 polyline，只落节点+数值） */
      if (pts.length > 1) {
        var ptStr = '';
        for (i = 0; i < pts.length; i++) ptStr += px(i) + ',' + py(pts[i]) + ' ';
        var line = svgEl('polyline', 'dshgal-affcurve-line');
        line.setAttribute('points', ptStr);
        svg.appendChild(line);
      }

      /* 节点 + 首末数值文字（顶到绘图区上缘时改标在点下方） */
      for (i = 0; i < pts.length; i++) {
        var dot = svgEl('circle', 'dshgal-affcurve-dot');
        dot.setAttribute('cx', px(i));
        dot.setAttribute('cy', py(pts[i]));
        dot.setAttribute('r', '3');
        svg.appendChild(dot);
        if (i === 0 || i === pts.length - 1) {
          var val = svgEl('text', 'dshgal-affcurve-val');
          var vx = px(i);
          var vy = py(pts[i]) - 7;
          if (vy < 10) vy = py(pts[i]) + 14;
          val.setAttribute('x', vx);
          val.setAttribute('y', vy);
          /* 首点右对齐展开、末点左对齐展开（都朝绘图区内收） */
          val.setAttribute('text-anchor', i === pts.length - 1 && pts.length > 1 ? 'end' : 'start');
          val.textContent = String(pts[i]);
          svg.appendChild(val);
        }
      }
      els.affCurvePlot.appendChild(svg);
    }

    /* =========================================================================
     * 历史图片 lightbox / 已附图行（交互修复）
     * DeepGal-E.C.H.O. 扩展（v0.1.11）：会话切换浮层三函数（showSessions/closeSessions/
     * renderSessionList）随整套浮层一并删除——切换会话统一走应用侧栏
     * ====================================================================== */

    function openLightbox(src) {
      if (!els.lightbox || !els.lightboxImg) return;
      els.lightboxImg.src = String(src || '');
      els.lightbox.classList.add('is-on');
    }

    function closeLightbox() {
      if (!els.lightbox) return;
      els.lightbox.classList.remove('is-on');
      if (els.lightboxImg) els.lightboxImg.removeAttribute('src');
    }

    /* 历史图片缩略图行：一排小图，点任一张进 lightbox 放大 */
    function renderThumbRow(srcs) {
      var row = mk('div', 'dshgal-thumbs');
      var list = Array.isArray(srcs) ? srcs : [];
      for (var i = 0; i < list.length && i < 6; i++) {
        (function (src) {
          if (!src) return;
          var img = document.createElement('img');
          img.className = 'dshgal-thumb';
          img.alt = '历史图片';
          img.loading = 'lazy';
          img.src = src;
          img.addEventListener('click', function (e) {
            e.stopPropagation();
            openLightbox(src);
          });
          row.appendChild(img);
        })(list[i]);
      }
      return row;
    }

    /* 已附图行：镜像站点 composer 当前的附件缩略图（content 轮询回填，只读） */
    function setAttachments(list) {
      if (!els.attach || !els.attachThumbs) return;
      var items = Array.isArray(list) ? list : [];
      els.attachThumbs.replaceChildren();
      for (var i = 0; i < items.length && i < 6; i++) {
        var src = String(items[i] || '');
        if (!src) continue;
        // 0.7.2：缩略图包一层，右上角 × 点掉这张附件（业务在 content 的
        // onAttachRemove——bridge 去点站点自己的删除按钮）
        var wrap = mk('div', 'dshgal-attach-item');
        var img = document.createElement('img');
        img.className = 'dshgal-attach-thumb';
        img.alt = '已附图';
        img.src = src;
        wrap.appendChild(img);
        var x = mk('button', 'dshgal-attach-x', '×');
        x.type = 'button';
        x.title = '移除这张图';
        (function (idx) {
          x.addEventListener('click', function (e) {
            e.stopPropagation();
            if (cbs.onAttachRemove) cbs.onAttachRemove(idx);
          });
        })(i);
        wrap.appendChild(x);
        els.attachThumbs.appendChild(wrap);
      }
      var n = els.attachThumbs.children.length;
      els.attach.classList.toggle('is-on', n > 0);
      els.attachTitle.textContent = n ? '已附图 ' + n + '（点 × 移除）' : '';
    }

    /* ------- 舞台 composer 附件（0.8.0-preview.2） -------
       用户选的 File 在选择时就地读成 dataURL 描述符 {dataUrl,name}（与 0.7.8
       立绘同款格式，bridge.send 零改动兼容），存 userFiles；发送时经
       doSend → cbs.onSend(text, files) 交给 content 并进 bridge.send 的 files
       （与立绘共存：首条 = [charFile, ...userFiles]）。发送成功后由 content 调
       clearUserFiles() 清 chips（对齐 clearAttachRow 时机）；清台也清。
       单文件 >8MB 拒绝（防 dataURL 爆内存），类型/数量限制由站点自身兜。 */
    var USER_FILE_MAX = 8 * 1024 * 1024;

    function addUserFiles(fileList) {
      var files = Array.prototype.slice.call(fileList || []);
      for (var i = 0; i < files.length; i++) {
        (function (f) {
          if (!f) return;
          if (f.size > USER_FILE_MAX) {
            toast('「' + (f.name || '文件') + '」太重了（超过 8MB），背不动…');
            return;
          }
          var rd = new FileReader();
          rd.onload = function () {
            var dataUrl = String(rd.result || '');
            if (!dataUrl) {
              toast('「' + (f.name || '文件') + '」打不开，换一个试试？');
              return;
            }
            userFiles.push({ dataUrl: dataUrl, name: String(f.name || '文件') });
            renderFileChips();
          };
          rd.onerror = function () {
            toast('「' + (f.name || '文件') + '」打不开，换一个试试？');
          };
          try { rd.readAsDataURL(f); } catch (_) {
            toast('「' + (f.name || '文件') + '」打不开，换一个试试？');
          }
        })(files[i]);
      }
    }

    function renderFileChips() {
      if (!els.filechips || !els.filechipList) return;
      els.filechipList.replaceChildren();
      for (var i = 0; i < userFiles.length; i++) {
        var chip = mk('span', 'dshgal-filechip');
        var nm = mk('span', 'dshgal-filechip-name', userFiles[i].name || '文件');
        nm.title = userFiles[i].name || '';
        var x = mk('button', 'dshgal-filechip-x', '×');
        x.type = 'button';
        x.title = '移除这个附件';
        (function (idx) {
          x.addEventListener('click', function (e) {
            e.stopPropagation();
            userFiles.splice(idx, 1);
            renderFileChips();
          });
        })(i);
        chip.appendChild(nm);
        chip.appendChild(x);
        els.filechipList.appendChild(chip);
      }
      els.filechips.classList.toggle('is-on', userFiles.length > 0);
      els.filechipTitle.textContent = userFiles.length ? '附件 ' + userFiles.length : '';
    }

    function clearUserFiles() {
      userFiles = [];
      renderFileChips();
      if (els.fileInput) els.fileInput.value = '';
    }

    function getUserFiles() { return userFiles.slice(); }

    /* =========================================================================
     * transcript / 渲染工具
     * ====================================================================== */
    var MAX_TRANSCRIPT = 400;

    function trimTranscript() {
      var t = els.transcript;
      while (t.children.length > MAX_TRANSCRIPT) t.removeChild(t.firstChild);
    }

    function scrollTranscript() {
      requestAnimationFrame(function () {
        if (!els.transcript) return;
        els.transcript.scrollTop = els.transcript.scrollHeight;
      });
    }

    /* ------- 流式表格续排 -------
       老口径下表格可能被按换行拆成一行一段；不把相邻的单行 |…| 段续到
       同一张表上，<table> 就永远拼不出来。新 engine 会把整块表格作为
       type:'table' 段发来（多行），那种直接走 markdown 渲染，不能当单行。 */
    function isRowShape(t) { return t.indexOf('\n') < 0 && /^\|.*\|$/.test(t); }
    function rowCells(t) {
      var s = t.replace(/^\|/, '').replace(/\|$/, '');
      var cells = s.split('|');
      for (var i = 0; i < cells.length; i++) cells[i] = cells[i].trim();
      return cells;
    }

    function extendTranscriptTable(t) {
      if (!tableAnchor) return false;
      var tr = els.transcript;
      // 只有上一条 transcript 子节点还是这张表的气泡时才能续；中间插了别的内容就断
      if (!tr || tr.lastElementChild !== tableAnchor.bubble ||
          !tr.contains(tableAnchor.table)) {
        tableAnchor = null;
        return false;
      }
      var cells = rowCells(t);
      var row = document.createElement('tr');
      for (var i = 0; i < tableAnchor.cols; i++) {
        var td = document.createElement('td');
        appendInline(td, cells[i] || '');
        row.appendChild(td);
      }
      tableAnchor.tbody.appendChild(row);
      scrollTranscript();
      return true;
    }

    /* 静态追加一条已完成行：动作行纯文本，code 用 pre，其余按 markdown 渲染 */
    function appendRow(kind, text) {
      var t = String(text || '').trim();
      var node;
      if (kind === 'action') {
        tableAnchor = null;
        node = mk('div', 'dshgal-row-action', text);
      } else if (kind === 'code') {
        tableAnchor = null;
        node = mk('div', 'dshgal-row-code');
        var pre = document.createElement('pre');
        pre.textContent = stripFence(text);
        node.appendChild(pre);
      } else if (t && isRowShape(t) && isTableSep(t)) {
        return; // 表格分隔行：不渲染，也不打断正在续排的表
      } else if (t && isRowShape(t) && extendTranscriptTable(t)) {
        return; // 续上了上一张表
      } else if (t && isRowShape(t)) {
        // 开新表：第一行只能先当表头（流式里它总是先到）
        tableAnchor = null;
        node = mk('div', 'dshgal-bubble');
        node.setAttribute('data-role', 'assistant');
        node.appendChild(mk('span', 'dshgal-who', opts.charName));
        var wrap = mk('div', 'dshgal-md-scroll');
        var table = document.createElement('table');
        table.className = 'dshgal-md-table';
        var thead = document.createElement('thead');
        var trh = document.createElement('tr');
        var cells = rowCells(t);
        for (var i = 0; i < cells.length; i++) {
          var th = document.createElement('th');
          appendInline(th, cells[i]);
          trh.appendChild(th);
        }
        thead.appendChild(trh);
        var tbody = document.createElement('tbody');
        table.appendChild(thead);
        table.appendChild(tbody);
        wrap.appendChild(table);
        node.appendChild(wrap);
        tableAnchor = { bubble: node, table: table, cols: cells.length, tbody: tbody };
      } else {
        tableAnchor = null;
        node = mk('div', 'dshgal-bubble');
        node.setAttribute('data-role', 'assistant');
        var who = mk('span', 'dshgal-who', opts.charName);
        node.appendChild(who);
        renderMarkdownInto(node, text);
      }
      els.transcript.appendChild(node);
      trimTranscript();
      scrollTranscript();
    }

    function clearChoices() {
      pendingChoices = null;
      if (els.choices) {
        els.choices.replaceChildren();
        els.choices.style.display = 'none';
      }
    }

    /* 最后一句先留在对话框里；下一段开始（startSegment）、回合收尾自动收起
       对话框（onQueueEmpty）或 setStatus('idle') 时才归档进 transcript——
       对话框还开着就归档，会出现"上方气泡 + 对话箱"同句重复。 */
    function pushRow(row) {
      if (!row) return;
      if (row.type === 'action') appendRow('action', row.inner || row.text);
      else appendRow(row.type === 'code' ? 'code' : row.type, row.text);
    }

    function flushLastRow() {
      if (!lastRow) return;
      var row = lastRow;
      lastRow = null;
      pushRow(row);
    }

    function renderChoices(list) {
      if (!list || !list.length) return;
      els.choices.replaceChildren();
      list.slice(0, 6).forEach(function (choice) {
        var b = mk('button', 'dshgal-choice', choice && choice.label ? choice.label : String(choice));
        b.type = 'button';
        b.addEventListener('click', function () {
          clearChoices();
          if (cbs.onChoice) cbs.onChoice(choice);
        });
        els.choices.appendChild(b);
      });
      els.choices.style.display = 'flex';
    }

    /* =========================================================================
     * 播放器
     * ====================================================================== */

    /* 对话框收起/恢复（autoCloseDialogue）：收起后 scene 的 flex:1 让 transcript 自然铺开 */
    function openDialogue() {
      if (els.dialogue) els.dialogue.classList.remove('is-closed');
    }
    function closeDialogue() {
      if (els.dialogue) els.dialogue.classList.add('is-closed');
    }

    /* DeepGal-E.C.H.O. 扩展（v1.0.0.Prev 思考计时）：thinking 状态期间在省略号旁显示
       「思考中… Ns」（1s 步进；进入其他状态即清定时器收起）。
       v1.0.1：显示可关——galThinkSeconds 设置经 setThinkSeconds 推过来，关掉时
       计时文字清空且不再起定时器（省略号动画不受影响） */
    var thinkTimer = null;
    var thinkStartedAt = 0;
    var thinkSecondsOn = true;
    function setStatus(s) {
      status = s;
      if (s === 'thinking') {
        if (!thinkTimer) {
          thinkStartedAt = Date.now();
          if (els.thinksecs) els.thinksecs.textContent = thinkSecondsOn ? '思考中… 0s' : '';
          if (els.slow) els.slow.textContent = '';
          /* 计时器不跟「思考计时」开关走：秒数只在开关打开时显示，
             10 秒后的土豆服务器提示无论开关都要生效 */
          thinkTimer = setInterval(function () {
            var secs = Math.floor((Date.now() - thinkStartedAt) / 1000);
            if (els.thinksecs) {
              els.thinksecs.textContent = thinkSecondsOn ? '思考中… ' + secs + 's' : '';
            }
            if (els.slow) {
              els.slow.textContent = secs >= 10 ? opts.charName + '正在殴打土豆服务器中…' : '';
            }
          }, 1000);
        }
      } else if (thinkTimer) {
        clearInterval(thinkTimer);
        thinkTimer = null;
        if (els.slow) els.slow.textContent = '';
      }
      if (!els.dialogue) return;
      els.dialogue.setAttribute('data-state', s);
      // 新回合开始（thinking/playing）一律先把对话框恢复出来
      if (s === 'thinking' || s === 'playing') openDialogue();
      if (s === 'idle') {
        // 空闲：清当前行，回到"无台词"状态
        if (current) {
          if (current.done) {
            advance(); // 收尾残段，避免丢行（onQueueEmpty 有 idle 守卫，不会翻回 waiting）
          } else {
            // 0.6.0 修：打字中途转 idle 要停掉打字循环，否则行清空后 typeTick
            // 还会往里写，播完还会把全文重灌回来
            if (current.raf) cancelAnimationFrame(current.raf);
            if (current.codeTimer) { clearTimeout(current.codeTimer); current.codeTimer = null; }
            current = null;
          }
        }
        cancelAfter();
        flushLastRow();
        els.line.replaceChildren();
        els.line.className = 'dshgal-line';
      }
      if (s === 'thinking') {
        els.line.replaceChildren();
        els.line.className = 'dshgal-line';
      }
    }

    function setCharacter(inner) {
      if (!els.char) return;
      els.char.setAttribute('data-action', mapAction(inner) || '');
    }

    /* 从队列取下一段开始播。0.7.6：emotion 段在队列里按顺序执行——
       轮到它时立刻切表情（不占打字时间、不喘气），然后马上取下一段。 */
    function pump() {
      if (current) return;
      var seg = queue.shift();
      if (!seg) { onQueueEmpty(); return; }
      if (seg.type === 'emotion') {
        setEmotion(seg.text);
        pump();
        return;
      }
      startSegment(seg);
    }

    function startSegment(seg) {
      cancelAfter();
      flushLastRow(); // 上一段如果是"最后一句"，这时才归档
      var text = String(seg.text || '');
      current = {
        seg: seg,
        // 逐字显示用纯文本投影，** ## 之类不逐字蹦出来；归档与最终渲染仍用 seg.text
        text: (seg.type === 'action' || seg.type === 'code') ? text : plainTextOf(text),
        shown: 0,
        done: false,
        scheduled: false,
        codeTimer: null,
        raf: 0,
        lastT: 0,
        acc: 0
      };
      setStatus('playing');
      els.line.replaceChildren();
      els.line.className = 'dshgal-line';

      var type = seg.type || 'dialogue';
      if (type === 'action') {
        els.line.className = 'dshgal-line';
        els.dialogue.setAttribute('data-noname', ''); // 动作行无名字牌
        setCharacter(seg.inner || stripBrackets(text));
      } else {
        els.dialogue.removeAttribute('data-noname');
        if (type === 'heading') els.line.className = 'dshgal-line is-heading';
        else if (type === 'narration') els.line.className = 'dshgal-line is-narration';
        else if (type === 'list') els.line.className = 'dshgal-line is-list';
      }

      if (type === 'code') { startCode(seg); return; }
      if (type === 'table') {
        // 表格逐字打出来只会是一串竖线，直接成表
        current.text = text;
        current.shown = text.length;
        current.done = true;
        finishRenderCurrent();
        scheduleAfter();
        return;
      }

      if (!opts.typewriter) {
        // DeepGal-E.C.H.O. v0.1.10：旁路只听演出卡的打字机开关（默认开）。老版这里还叠加
        // prefers-reduced-motion 判定，系统"减少动态效果"开着时打字机全程哑火
        // ——正是"完全没体会到打字机"的元凶。关掉开关才是：整段直出，停顿照旧
        current.shown = current.text.length;
        current.done = true;
        finishRenderCurrent();
        scheduleAfter();
        return;
      }
      current.lastT = performance.now();
      current.raf = requestAnimationFrame(typeTick);
    }

    /* 一段显示完的最终形态：code 用 pre，动作行纯文本，其余按 markdown 渲染 */
    function finishRenderCurrent() {
      if (!current || !els.line) return;
      var seg = current.seg;
      var type = seg.type || 'dialogue';
      els.line.replaceChildren();
      if (type === 'code') {
        var pre = document.createElement('pre');
        pre.textContent = stripFence(seg.text);
        els.line.appendChild(pre);
      } else if (type === 'action') {
        els.line.textContent = seg.text;
      } else {
        renderMarkdownInto(els.line, seg.text);
      }
    }

    /* code 段：260ms "递纸" 节拍 → 整段 <pre>，不进打字机 */
    function startCode(seg) {
      els.line.className = 'dshgal-line is-beat';
      els.line.textContent = '（递过来一张纸）';
      current.codeTimer = setTimeout(function () {
        if (!current || current.seg !== seg) return;
        els.line.className = 'dshgal-line is-code';
        finishRenderCurrent();
        current.done = true;
        scheduleAfter();
      }, 260);
    }

    /* 打字机主循环：rAF 驱动，按字符延时消耗时间片 */
    function typeTick(now) {
      if (!current || current.done) return;
      var dt = now - current.lastT;
      current.lastT = now;
      /* DeepGal-E.C.H.O. v0.2.5 性能：后台标签页 rAF 暂停，切回来第一帧的 dt 可能几秒——
         逐字补帧会把整段一次性写几百次 DOM（用户实测切走再回来卡顿）。超过 600ms
         直接跳到本段结尾，视觉上等于"回来时正好打完"，不补动画。 */
      if (dt > 600) {
        current.shown = current.text.length;
        current.done = true;
        finishRenderCurrent();
        scheduleAfter();
        return;
      }
      current.acc += dt;
      var base = 1000 / effCps();
      var scale = pauseScale();
      while (current.acc >= 0 && !current.done) {
        var ch = current.text[current.shown];
        if (ch === undefined) { current.done = true; break; }
        current.shown += 1;
        // 代理对：把低位一并吃掉
        if (/[\uD800-\uDBFF]/.test(ch) && current.shown < current.text.length) {
          current.shown += 1;
        }
        els.line.textContent = current.text.slice(0, current.shown);
        var d = charDelay(current.text[current.shown - 1] || ch, base, scale);
        if (current.acc < d) { current.acc -= d; break; }
        current.acc -= d;
        if (current.shown >= current.text.length) { current.done = true; break; }
      }
      if (!current) return;
      if (current.done) { finishRenderCurrent(); scheduleAfter(); return; }
      current.raf = requestAnimationFrame(typeTick);
    }

    /* 用户点击/空格：立即显示完当前段 */
    function finishCurrent() {
      if (!current || current.done) return;
      if (current.raf) cancelAnimationFrame(current.raf);
      if (current.codeTimer) { clearTimeout(current.codeTimer); current.codeTimer = null; }
      var seg = current.seg;
      els.line.className = seg.type === 'code' ? 'dshgal-line is-code'
        : (seg.type === 'heading' ? 'dshgal-line is-heading'
          : seg.type === 'narration' ? 'dshgal-line is-narration' : 'dshgal-line');
      finishRenderCurrent();
      current.shown = current.text.length;
      current.done = true;
      scheduleAfter();
    }

    /* 一段播完：等 pause + autoDelay；autoAdvance 则自动推进，否则等用户。
       DeepGal-E.C.H.O. v0.2.5：autoRead 时先交给驱动层朗读本段（页面上已显示的全部文字），
       念完再推进——「念完才能切下一句」。 */
    function scheduleAfter() {
      if (!current || current.scheduled) return;
      current.scheduled = true;
      setStatus('waiting');
      if (afterTimer) clearTimeout(afterTimer);
      var seg = current.seg;
      var wait = (Number(current.seg.pause) > 0 ? Number(current.seg.pause) : 500)
        * pauseScale() + opts.autoDelay;
      if (opts.autoRead && cbs.onAutoRead) {
        var spokenText = els.line ? String(els.line.textContent || '').trim() : '';
        if (spokenText) {
          var resumed = false;
          var resume = function () {
            if (resumed) return;
            resumed = true;
            // 朗读期间用户可能已经手动推进（current 换成别的段）：这时不要再抢跑
            if (!current || current.seg !== seg) return;
            if (afterTimer) clearTimeout(afterTimer);
            afterTimer = setTimeout(function () {
              afterTimer = null;
              if (opts.autoAdvance || opts.autoRead) advance();
            }, Math.max(120, opts.autoDelay * 0.5));
          };
          cbs.onAutoRead(spokenText, resume, resume);
          return;
        }
      }
      afterTimer = setTimeout(function () {
        afterTimer = null;
        if (opts.autoAdvance) advance();
      }, Math.max(60, wait));
    }

    function cancelAfter() {
      if (afterTimer) { clearTimeout(afterTimer); afterTimer = null; }
    }

    /* 推进：当前行归档进 transcript，播下一段 */
    function advance() {
      cancelAfter();
      // 用户点击/自动推进都要先停掉本段朗读，避免和下一句叠音
      if (cbs.onAutoReadStop) cbs.onAutoReadStop();
      if (!current) { pump(); return; }
      var seg = current.seg;
      var type = seg.type || 'dialogue';
      // 归档用原始文本，markdown 语法还在，怎么渲染由 appendRow 决定；
      // current.text 只是打字投影，存档会丢格式
      var text = String(seg.text || '');
      var row = { type: type, text: text, inner: seg.inner || stripBrackets(text) };
      var isLast = queue.length === 0;
      if (isLast) {
        // 留在对话框里，等下一段/下一回合开始时再归档
        lastRow = row;
      } else {
        flushLastRow();
        pushRow(row);
      }
      current = null;
      if (!isLast) {
        els.line.replaceChildren();
        els.line.className = 'dshgal-line';
      }
      pump();
    }

    /* 队列排空：渲染挂起的选项，进入 waiting；
       autoCloseDialogue 开着、且本回合真正播完（不在打字、无积压、非 thinking）
       时，先把末句归档再把对话框收起 */
    function onQueueEmpty() {
      var willClose = opts.autoCloseDialogue &&
        (status === 'playing' || status === 'waiting') &&
        !current && !queue.length;
      if (willClose) flushLastRow(); // 收起前归档，否则末句会跟着对话框一起消失
      if (pendingChoices && pendingChoices.length) {
        var list = pendingChoices;
        pendingChoices = null;
        renderChoices(list);
      }
      if (pendingSpeak) {
        var speakText = pendingSpeak;
        pendingSpeak = null;
        appendTurnActions(speakText, true);
      }
      if (status !== 'thinking' && status !== 'idle') setStatus('waiting');
      // 0.6.0 修：idle 收尾残段触发的重入不再把刚设的 idle 翻回 waiting
      // （原条件只挡 thinking，setStatus('idle')→advance→pump→这里会把
      //  ▼ 指示器误点亮）
      if (willClose) closeDialogue();
    }

    function userAdvance() {
      if (!mounted || hidden) return;
      if (status === 'thinking') return;
      if (current) {
        if (!current.done) finishCurrent();
        else advance();
        return;
      }
      if (queue.length) pump();
    }

    /* =========================================================================
     * 交互
     * ====================================================================== */

    /* 0.8.0-preview.2 输入框加大：随内容自适应增高（CSS min-height:110px 托底、
       max-height:40vh 封顶，内容超出后输入框内部滚动）。清空/回填后也走一遍，
       保证高度始终跟内容走 */
    function autoGrowInput() {
      var el = els.input;
      if (!el) return;
      el.style.height = 'auto';
      el.style.height = el.scrollHeight + 'px';
    }

    function doSend() {
      var text = els.input.value.trim();
      var files = getUserFiles();
      /* DeepGal-E.C.H.O. 修复（v1.1.1）：只有附件也能发送——原版这里要求文字非空，
         Gal 模式选完附件点发送毫无反应（web/APK 共同问题） */
      if (!text && !files.length) return;
      els.input.value = '';
      autoGrowInput();
      /* 参考图是每轮选择：发送后回到默认关，避免下一轮无声带上图片 */
      if (els.refBtn) {
        els.refBtn.classList.remove('is-on');
        els.refBtn.setAttribute('aria-pressed', 'false');
      }
      if (cbs.onSend) cbs.onSend(text, files);
    }

    /* ------- 预设提示词浮层 ------- */

    function togglePrompts(force) {
      if (!els.prompts) return;
      var open = typeof force === 'boolean'
        ? force
        : !els.prompts.classList.contains('is-open');
      els.prompts.classList.toggle('is-open', open);
    }

    function mkPromptItem(label, value) {
      var b = mk('button', 'dshgal-prompt-item', label);
      b.type = 'button';
      b.title = value;
      b.addEventListener('click', function () {
        togglePrompts(false);
        if (cbs.onPrompt) cbs.onPrompt(value);
      });
      return b;
    }

    function renderPrompts() {
      if (!els.prompts || !els.promptsBtn) return;
      els.promptsBtn.style.display = prompts.length ? '' : 'none';
      els.prompts.replaceChildren();
      var list = prompts.slice(0, 6); // 浮层最多 6 条，再多输入区就被顶没了
      for (var i = 0; i < list.length; i++) {
        var item = list[i] && typeof list[i] === 'object' ? list[i] : { text: String(list[i] || '') };
        var label = String(item.label || item.text || '').trim();
        var value = String(item.text || label);
        if (!label) continue;
        els.prompts.appendChild(mkPromptItem(label, value));
      }
    }

    /* ------- 场景切换浮层（0.7 多背景）-------
       老插件：场景库在独立 storage 键 dshgal.bgs.v1（{version:1,items:[{id,name,src}]}，
       popup 负责增删改名上传），舞台开浮层时现读 storage，点选改 settings 的
       bgImage+bgs 走 storage.onChanged 热更。
       DeepGal-E.C.H.O. 扩展：DeepGal-E.C.H.O. 架构里没有 chrome.storage，上面的读取/落盘
       路径必然失败——这正是「人设导入场景后浮层一直显示无场景」的根因，已整体
       移除这两条 storage 路径，改为：
       1. 场景库由驱动层用 setBgScenes(items) 推入（items 为 {id,name,src}[]），
          存模块状态 bgScenes，renderSceneList/toggleBgScene 只读这份推入数据；
       2. 点选不再写任何 storage，改回调 cbs.onScenePick(item|null)（null=选
          「无背景」项）交宿主落盘，落盘后宿主经 setMeta({bgImage,bgs}) 热更回来；
       3. setMeta 的 bgs 字段照旧支持（浮层当前场景 id 高亮用）。 */

    function bgSceneOpen() {
      return !!(els.sceneBack && els.sceneBack.classList.contains('is-open'));
    }

    function toggleBgScene(force) {
      if (!els.sceneBack) return;
      var open = typeof force === 'boolean'
        ? force
        : !els.sceneBack.classList.contains('is-open');
      /* DeepGal-E.C.H.O. 扩展：每次打开照旧重渲染，数据源已是推入的 bgScenes（宿主
         人设改过场景库后经 setBgScenes 热更，这里渲染的就是最新数据） */
      if (open) renderSceneList();
      els.sceneBack.classList.toggle('is-open', open);
    }

    /* DeepGal-E.C.H.O. 扩展（v0.2.0 测试模式）：「测试模式」菜单条目的文案同步。开态带
       ✓ 勾选标记 + aria-pressed 高亮（与「自动」条目同款样式钩子）。
       必须定义在 create 层——挂载点 setTestMode: setTestMode 在返回 API 对象上，
       定义进 buildDom 的嵌套作用域会让挂载点 ReferenceError（运行时炸过的坑）。
       els.mTest 由 buildDom 创建，这里只读；驱动层 mount 后回推真实开关态 */
    var testModeOn = false;
    function setTestMode(on) {
      testModeOn = !!on;
      if (els.mTest) {
        els.mTest.textContent = testModeOn ? '测试模式 ✓' : '测试模式';
        els.mTest.setAttribute('aria-pressed', testModeOn ? 'true' : 'false');
      }
    }

    /* DeepGal-E.C.H.O. 扩展（v1.0.1 思考计时开关）：同 setTestMode 一样必须定义在 create 层
       ——挂载点 setThinkSeconds: setThinkSeconds 在返回 API 对象上。关=只清空秒数
       文字；定时器保留给 10 秒后的土豆服务器提示（v0.2.x）继续计时 */
    function setThinkSeconds(on) {
      thinkSecondsOn = !!on;
      if (els.thinksecs) els.thinksecs.textContent = '';
    }

    /* DeepGal-E.C.H.O. 扩展：驱动层推入场景库（老插件 popup 写 dshgal.bgs.v1 的替代通路）。
       items 为 {id,name,src}[]，只做浅拷贝与字段归一（src 过 validCharImage，
       非法图当场清空，渲染态与点选态口径一致）；浮层开着时立即重渲染 */
    function setBgScenes(items) {
      var list = Array.isArray(items) ? items : [];
      var next = [];
      for (var i = 0; i < list.length; i++) {
        var it = list[i] && typeof list[i] === 'object' ? list[i] : {};
        next.push({
          id: String(it.id || ''),
          name: String(it.name || ''),
          src: validCharImage(it.src)
        });
      }
      bgScenes = next;
      if (bgSceneOpen()) renderSceneList();
    }

    /* 当前高亮口径：优先场景 id（setMeta 传来的 opts.bgs）；旧数据/还没走过
       setMeta 时退回 src 比对（opts.bgImage 就是当前显示的那张） */
    function sceneIsCurrent(item) {
      if (opts.bgs) return String(item.id || '') === opts.bgs;
      var src = String(item.src || '');
      return !!src && src === opts.bgImage;
    }

    /* DeepGal-E.C.H.O. 扩展：列表渲染改为同步读推入的 bgScenes——原「现读
       dshgal.bgs.v1 storage」路径在 DeepGal-E.C.H.O. 必然失败（无 chrome.storage），
       已移除 loadSceneLibrary/stageStorageGet，浮层从此永远有场景可列 */
    function renderSceneList() {
      if (!els.sceneList) return;
      els.sceneList.replaceChildren();
      els.sceneList.appendChild(mk('div', 'dshgal-scene-title', '场景'));
      var none = mk('button', 'dshgal-scene-item is-none', '无背景');
      none.type = 'button';
      none.title = '清除背景图，回到纯色舞台';
      if (!opts.bgs && !opts.bgImage) none.classList.add('is-current');
      none.addEventListener('click', function (e) {
        e.stopPropagation();
        switchScene(null);
      });
      els.sceneList.appendChild(none);
      for (var i = 0; i < bgScenes.length; i++) {
        (function (item) {
          var label = String(item.name || item.id || '场景');
          var b = mk('button', 'dshgal-scene-item', label);
          b.type = 'button';
          b.title = item.src ? label + '（点击切换到这个场景）' : label + '（还没上传背景图）';
          if (sceneIsCurrent(item)) b.classList.add('is-current');
          b.addEventListener('click', function (e) {
            e.stopPropagation();
            switchScene(item);
          });
          els.sceneList.appendChild(b);
        })(bgScenes[i]);
      }
    }

    /* 点选场景。老插件：先取盘上 settings 再浅拷贝只改 bgImage/bgs 两字段落盘，
       storage.onChanged 走热更回路。
       DeepGal-E.C.H.O. 扩展：无 chrome.storage，落盘路径已移除，本地先把画面切过去
       （bgImage+bgs 同步更新，applyBg 在浮层开着时会顺带刷新高亮），再回调
       cbs.onScenePick(item|null) 交宿主写入 persona.background，宿主落盘后经
       setMeta({bgImage,bgs}) 热更回来。item 的 src 非法（推入时已归一为空）视同
       选「无背景」回 null，避免宿主把空图存成当前场景。宿主回调异常不阻塞浮层 */
    function switchScene(item) {
      var nextBg = item ? validCharImage(item.src) : '';
      var nextId = nextBg && item ? String(item.id || '') : '';
      opts.bgImage = nextBg;
      opts.bgs = nextId;
      applyBg();
      if (cbs.onScenePick) {
        try {
          cbs.onScenePick(nextBg ? item : null);
        } catch (_) { /* 宿主回调异常不阻塞浮层 */ }
      }
    }

    /* Alt 松开/失焦时撤掉立绘的临时直拖（.is-alt） */
    function onWinKeyUp(e) {
      if (e.key === 'Alt') setAltDrag(false);
    }
    function onWinBlur() { setAltDrag(false); }
    function onWinResize() {
      // 0.6.0 修：拖动/缩放进行中不抢铺，否则旧 charPos 会把立绘拽回去一帧
      if (dragState || resizeState) return;
      layoutCharPos(); // 窗口变了就按新几何重铺 charPos
    }

    function onWinKey(e) {
      if (e.key === 'Alt') setAltDrag(true); // 按住 Alt：立绘临时可直拖
      var realTarget = realKeyEventTarget(e);
      if (e.key === 'Escape') {
        // 0.6.0 修：Escape 先过可编辑目标判定——原来它抢在 editableTarget
        // 之前，在舞台输入框里打字按 Esc 会把整个舞台收起来
        if (editableTarget(realTarget)) return;
        // 交互修复：浮层开着时 Esc 只关浮层，不收整个舞台
        if (els.lightbox && els.lightbox.classList.contains('is-on')) {
          closeLightbox();
          return;
        }
        /* DeepGal-E.C.H.O. 扩展：好感度曲线浮层开着时 Esc 只关它（lightbox 同款语义，
           editableTarget 判定在前，输入框里的 Esc 照旧不归这里管） */
        if (els.affCurve && els.affCurve.classList.contains('is-open')) {
          toggleAffCurve(false);
          return;
        }
        if (cbs.onExit) { cbs.onExit(); }
        return;
      }
      /* 0.5.0 空格修复：Shadow DOM 会把 window 上看到的 e.target 重定向到
         #dshgal-root，必须用 composedPath() 找真实目标。舞台输入框、站点
         输入框/textarea/contenteditable 里的空格、方向键、退格等一律不拦截；
         输入框自己的 keydown 仍 stopPropagation，但从不 preventDefault 空格 */
      if (editableTarget(realTarget)) return;
      // 焦点在按钮/链接上时长按空格应激活控件，不抢去推进台词
      var realTag = String((realTarget && realTarget.tagName) || '').toLowerCase();
      if (realTag === 'button' || realTag === 'a') return;
      if (e.key === ' ' || e.code === 'Space') {
        if (!mounted || hidden) return;
        if (status === 'thinking') return;
        e.preventDefault();
        userAdvance();
      }
    }

    /* =========================================================================
     * 对外 API
     * ====================================================================== */

    function mount() {
      if (mounted && host && host.isConnected) return;
      if (mounted) unmount(); // 理论到不了，防御半挂状态

      var existed = document.getElementById('dshgal-root');
      if (existed) existed.remove(); // 只可能是本模块的残留，清掉防重复

      // INTERFACE 约定宿主 id 固定为 dshgal-root，探针依赖它，不能改名
      host = document.createElement('div');
      host.id = 'dshgal-root';
      shadow = host.attachShadow({ mode: 'open' });
      var style = document.createElement('style');
      style.textContent = CSS;
      shadow.appendChild(style);
      shadow.appendChild(buildDom());
      if (self.DSHG_STAGE_MOUNT_TARGET) {
        self.DSHG_STAGE_MOUNT_TARGET.appendChild(host);
      } else {
        document.documentElement.appendChild(host);
        overflowBackup = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';
      }

      winHandler = onWinKey;
      window.addEventListener('keydown', winHandler, true);
      winKeyUpHandler = onWinKeyUp;
      window.addEventListener('keyup', winKeyUpHandler, true);
      winBlurHandler = onWinBlur;
      window.addEventListener('blur', winBlurHandler);
      window.addEventListener('resize', onWinResize);
      window.addEventListener('pagehide', onPageHideFlush);
      if (typeof ResizeObserver === 'function') {
        try {
          // scene 尺寸变化（窗口/控件热更）时按新几何重铺 charPos
          resizeObserver = new ResizeObserver(function () {
            // 0.6.0 修：拖动/缩放进行中不抢铺，否则旧 charPos 会拽回一帧
            if (dragState || resizeState) return;
            layoutCharPos();
          });
          resizeObserver.observe(els.scene);
        } catch (_) { resizeObserver = null; /* 老环境不支持就靠 resize 事件 */ }
      }
      if (typeof MutationObserver === 'function') {
        try {
          // 应用后续切主题（body.dark / data-ds-dark-theme 变化）时重判 is-light/is-dark
          themeObserver = new MutationObserver(function () { applyStageColor(); });
          themeObserver.observe(document.body, { attributes: true, attributeFilter: ['class', 'data-ds-dark-theme'] });
        } catch (_) { themeObserver = null; }
      }
      layoutCharPos(); // 挂载后才有几何：把持久化的立绘位置铺上

      mounted = true;
      hidden = false;
      els.stage.hidden = false;
      applyBg(); // 挂载后把背景图铺上（setMeta 热更时也会走这里）
      setStatus(status === 'idle' ? 'idle' : status);
      // 关闭期间 push 进来的段落（比如刚 boot 就错过 start）在挂载后补播
      if (!current && queue.length) pump();
    }

    function unmount() {
      if (cbs.onAutoReadStop) cbs.onAutoReadStop();
      if (current) {
        if (current.raf) cancelAnimationFrame(current.raf);
        if (current.codeTimer) clearTimeout(current.codeTimer);
      }
      current = null;
      queue = [];
      cancelAfter();
      if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
      /* DeepGal-E.C.H.O. 扩展（v1.0.0.Prev 思考计时）：卸载清秒数定时器 */
      if (thinkTimer) { clearInterval(thinkTimer); thinkTimer = null; }
      /* DeepGal-E.C.H.O. 扩展（v0.1.5 手机适配）：手势层收尾——长按计时器与触点表 */
      cancelTouchPress();
      touchPts.clear();
      pinchBase = null;
      /* DeepGal-E.C.H.O. 扩展（v0.1.7）：来源条状态一并清掉 */
      lastSources = [];
      if (winHandler) {
        window.removeEventListener('keydown', winHandler, true);
        winHandler = null;
      }
      if (winKeyUpHandler) {
        window.removeEventListener('keyup', winKeyUpHandler, true);
        winKeyUpHandler = null;
      }
      if (winBlurHandler) {
        window.removeEventListener('blur', winBlurHandler);
        winBlurHandler = null;
      }
      window.removeEventListener('resize', onWinResize);
      window.removeEventListener('pagehide', onPageHideFlush);
      if (resizeObserver) {
        try { resizeObserver.disconnect(); } catch (_) { /* 忽略 */ }
        resizeObserver = null;
      }
      if (themeObserver) {
        try { themeObserver.disconnect(); } catch (_) { /* 忽略 */ }
        themeObserver = null;
      }
      if (dragState) { // 拖到一半卸载：先撤 window 上的拖动监听
        window.removeEventListener('pointermove', onDragMove, true);
        window.removeEventListener('pointerup', onDragEnd, true);
        window.removeEventListener('pointercancel', onDragEnd, true);
        dragState = null;
      }
      if (resizeState) { // 缩放到一半卸载：同样先撤监听（0.6.0）
        window.removeEventListener('pointermove', onResizeMove, true);
        window.removeEventListener('pointerup', onResizeEnd, true);
        window.removeEventListener('pointercancel', onResizeEnd, true);
        resizeState = null;
      }
      if (scaleTimer) { // 卸载前冲掉未落盘的缩放，别丢用户最后调的大小（0.6.0）
        clearTimeout(scaleTimer);
        scaleTimer = null;
        if (cbs.onCharScale) { try { cbs.onCharScale(charScale); } catch (_) { /* 忽略 */ } }
      }
      if (affTimer) { clearTimeout(affTimer); affTimer = null; }
      altDrag = false;
      if (host && host.parentNode) host.parentNode.removeChild(host);
      host = null; shadow = null; els = {};
      tableAnchor = null;
      mounted = false;
      if (overflowBackup !== null) {
        document.documentElement.style.overflow = overflowBackup;
        overflowBackup = null;
      }
    }

    function isMounted() { return !!mounted; }
    function isHidden() { return !!hidden; }

    function hide() {
      if (!mounted) return;
      closeLightbox();
      /* DeepGal-E.C.H.O. 扩展：收起/临时隐藏时顺手收起曲线浮层（lightbox 同款收尾，
         数据 affCurvePoints 保留，展开重开后照常渲染） */
      if (els.affCurve) els.affCurve.classList.remove('is-open');
      hidden = true;
      els.stage.hidden = true;
      // 1.0.0：隐藏期间把页面滚动锁还回去（mount 时锁的，show 再锁回）——
      // 否则收起后网页滚不动，「正常操作」只做了一半
      if (overflowBackup !== null) {
        document.documentElement.style.overflow = overflowBackup;
        overflowBackup = null;
      }
    }

    /* 主动收起（1.0.0）：与上传流程的临时 hide() 区分开——标记来源，胶囊
       恢复时只在这一路通知 content onExpand（解冻会话跟随） */
    function collapse() {
      if (!mounted) return;
      hiddenByCollapse = true;
      hide();
    }

    function show() {
      if (!mounted) return;
      var fromCollapse = hiddenByCollapse;
      hiddenByCollapse = false;
      hidden = false;
      els.stage.hidden = false;
      if (overflowBackup === null) {
        overflowBackup = document.documentElement.style.overflow;
        document.documentElement.style.overflow = 'hidden';
      }
      layoutCharPos(); // 收起期间 geometry 可能变过：重铺位置+手柄（0.6.0 修）
      if (fromCollapse && cbs.onExpand) cbs.onExpand();
    }

    function setMeta(meta) {
      var m = meta || {};
      if (m.charName !== undefined) {
        opts.charName = String(m.charName || opts.charName);
        if (els.nameplate) els.nameplate.textContent = opts.charName;
      }
      if (m.charColor !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(m.charColor))) {
        opts.charColor = m.charColor;
        if (els.stage) els.stage.style.setProperty('--dshgal-char', opts.charColor);
      }
      if (m.charMode !== undefined) {
        if (['none', 'silhouette', 'image'].indexOf(m.charMode) >= 0) opts.charMode = m.charMode;
        applyCharMode();
      }
      if (m.charImage !== undefined) {
        var next = validCharImage(m.charImage);
        if (next !== opts.charImage) charImgFailed = false; // 换了图才再给一次机会
        opts.charImage = next;
        applyCharMode();
      }
      if (m.bgImage !== undefined) {
        var bg = validCharImage(m.bgImage);
        if (bg !== opts.bgImage) {
          opts.bgImage = bg;
          applyBg(); // 场景浮层开着时里面会顺带刷新高亮
        }
      }
      if (m.bgs !== undefined) {
        // 多背景当前场景 id 热更（0.7）：只影响场景浮层的高亮项
        var nextBgs = String(m.bgs == null ? '' : m.bgs);
        if (nextBgs !== opts.bgs) {
          opts.bgs = nextBgs;
          if (bgSceneOpen()) renderSceneList();
        }
      }
      if (m.themeColor !== undefined && /^#[0-9a-fA-F]{6}$/.test(String(m.themeColor))) {
        // UI 主色热更：只动 --dshgal-theme，角色色 --dshgal-char 不受影响
        opts.themeColor = m.themeColor;
        if (els.stage) els.stage.style.setProperty('--dshgal-theme', opts.themeColor);
      }
      if (m.charSlot !== undefined) {
        opts.charSlot = !!m.charSlot;
        applyCharMode();
      }
      if (m.charPos !== undefined) {
        // 立绘位置热更（0.5.0）：null 复位到 CSS 默认位置；{x,y} 归一化 clamp 后铺上
        applyCharPos(m.charPos);
      }
      if (m.charScale !== undefined) {
        // 立绘缩放热更（0.6.0）：归一化 clamp 后重铺（layoutCharPos 会带 syncGrips）
        applyCharScale(m.charScale);
      }
      if (m.stageColor !== undefined && isHexColor(m.stageColor)) {
        // 页面底色热更：只认 #rrggbb，非法值保持现状（默认 #070b12）
        opts.stageColor = m.stageColor;
        applyStageColor();
      }
      if (m.emotionImages !== undefined) {
        // 差分整组替换；旧失败记录全部作废；当前情绪若配了图立刻切过去
        opts.emotionImages = normalizeEmotionImages(m.emotionImages);
        emotionImgFailed = {};
        applyCharMode();
      }
      if (m.emotion !== undefined) {
        setEmotion(m.emotion); // 等价于 stage.setEmotion
      }
      if (m.sessionLabel !== undefined && els.session) {
        els.session.textContent = String(m.sessionLabel || '');
      }
    }

    function setOptions(patch) {
      var p = patch || {};
      if (p.cps !== undefined && Number(p.cps) > 0) opts.cps = Number(p.cps);
      if (p.autoAdvance !== undefined) opts.autoAdvance = !!p.autoAdvance;
      /* DeepGal-E.C.H.O. v0.2.5：自动朗读开关热更（演出卡勾选即时生效；重播会临时强开再恢复） */
      if (p.autoRead !== undefined) opts.autoRead = !!p.autoRead;
      /* v1.2.2：生图渠道开关热更 composer 的「画图」键；v1.2.3 同步「参考图」键 */
      if (p.imageGenEnabled !== undefined) {
        opts.imageGenEnabled = !!p.imageGenEnabled;
        if (els.drawBtn) els.drawBtn.style.display = opts.imageGenEnabled ? '' : 'none';
        if (els.refBtn) els.refBtn.style.display = opts.imageGenEnabled ? '' : 'none';
      }
      if (p.autoDelay !== undefined && Number.isFinite(Number(p.autoDelay))) {
        opts.autoDelay = Number(p.autoDelay);
      }
      if (p.autoCloseDialogue !== undefined) opts.autoCloseDialogue = !!p.autoCloseDialogue;
      /* DeepGal-E.C.H.O. v0.1.10：打字机开关热更（演出卡勾选即时生效） */
      if (p.typewriter !== undefined) opts.typewriter = !!p.typewriter;
    }

    /* 预制提示词：只存列表、渲染浮层；发不发请求由 onPrompt 回调方决定 */
    /* DeepGal-E.C.H.O.：同步搜索开关视觉状态（驱动层落盘 setSearch） */
    function setSearchOn(on) {
      if (!els.searchBtn) return;
      els.searchBtn.classList.toggle('is-on', !!on);
      els.searchBtn.setAttribute('aria-pressed', on ? 'true' : 'false');
    }

    /* DeepGal-E.C.H.O.：录音中的呼吸态（驱动层起停录音时调用） */
    function setVoiceRecording(recording) {
      if (!els.voiceBtn) return;
      els.voiceBtn.classList.toggle('is-recording', !!recording);
    }

    /* DeepGal-E.C.H.O.：每段回复块（assistant 回合）末尾的朗读按钮。
       DeepGal-E.C.H.O. v0.1.6：UI 去 emoji——按钮一律文字标签（与预设/上传同款观感） */
    function mkSpeakButton(text) {
      var b = mk('button', 'dshgal-speak', '朗读');
      b.type = 'button';
      b.setAttribute('aria-label', '朗读这段回复');
      b.title = '朗读这段回复（DeepSeek TTS）';
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        if (cbs.onSpeak) cbs.onSpeak(String(text || ''));
      });
      return b;
    }

    /* DeepGal-E.C.H.O. 扩展（v0.1.4）：复制/重演钮。复制带 execCommand 兜底（非安全上下文） */
    function fallbackCopy(value, done) {
      try {
        var ta = document.createElement('textarea');
        ta.value = value;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        done();
      } catch (_) { toast('没复制上，再点一次？'); }
    }

    function mkCopyButton(text) {
      var b = mk('button', 'dshgal-copy', '复制');
      b.type = 'button';
      b.setAttribute('aria-label', '复制这段回复');
      b.title = '复制这段回复';
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        var value = String(text || '');
        var done = function () { toast('复制好啦'); };
        try {
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(value).then(done, function () { fallbackCopy(value, done); });
          } else fallbackCopy(value, done);
        } catch (_) { fallbackCopy(value, done); }
      });
      return b;
    }

    /* DeepGal-E.C.H.O. 扩展（v0.2.5）：重播最后一条回复——驱动层按 setHistory+重新推段 实现，
       打字机与语音都会再走一遍；只挂在最后一回合的操作条上 */
    function mkReplayButton() {
      var b = mk('button', 'dshgal-replay', '重播');
      b.type = 'button';
      b.setAttribute('aria-label', '重播最后一条回复');
      b.title = '重播最后一条回复（打字机 + 语音）';
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        if (cbs.onReplay) cbs.onReplay();
      });
      return b;
    }

    function mkRetryButton() {
      var b = mk('button', 'dshgal-retry', '重演');
      b.type = 'button';
      b.setAttribute('aria-label', '重新生成最后这段回复');
      b.title = '重新生成最后这段回复';
      b.addEventListener('click', function (e) {
        e.stopPropagation();
        if (cbs.onRetry) cbs.onRetry();
      });
      return b;
    }

    /* DeepGal-E.C.H.O. 扩展（v0.1.6）：分支切换器 ‹ k/n ›——驱动层经 setBranchInfo 告知
       最后一条回答有几个版本、当前是第几，重演新增版本后可翻回旧版本。
       状态由驱动层在重演/回合结束时整体刷新，舞台只管渲染 */
    var lastBranchInfo = null; // {index, count} | null
    function setBranchInfo(info) {
      lastBranchInfo =
        info && Number(info.count) > 1 && Number(info.index) >= 0 && Number(info.index) < Number(info.count)
          ? { index: Math.round(Number(info.index)), count: Math.round(Number(info.count)) }
          : null;
    }

    function mkBranchSwitcher(info) {
      var box = mk('span', 'dshgal-branch');
      var bPrev = mk('button', 'dshgal-branch-prev', '‹');
      var bNext = mk('button', 'dshgal-branch-next', '›');
      var label = mk('span', 'dshgal-branch-label', (info.index + 1) + '/' + info.count);
      bPrev.type = 'button';
      bNext.type = 'button';
      bPrev.setAttribute('aria-label', '上一个回答版本');
      bNext.setAttribute('aria-label', '下一个回答版本');
      bPrev.title = '查看上一个回答';
      bNext.title = '查看下一个回答';
      bPrev.addEventListener('click', function (e) {
        e.stopPropagation();
        if (cbs.onBranchSwitch) cbs.onBranchSwitch(-1);
      });
      bNext.addEventListener('click', function (e) {
        e.stopPropagation();
        if (cbs.onBranchSwitch) cbs.onBranchSwitch(1);
      });
      box.appendChild(bPrev);
      box.appendChild(label);
      box.appendChild(bNext);
      return box;
    }

    /* 回合末尾挂操作条：isLast 才给「重演」（重演只作用于最后一段回复）；
       isLast 且有多版本时加 ‹ k/n › 分支切换器 */
    function appendTurnActions(text, isLast) {
      if (!els.transcript) return;
      var value = String(text || '').trim();
      var bar = mk('div', 'dshgal-turnbar');
      if (isLast && lastBranchInfo && cbs.onBranchSwitch) {
        bar.appendChild(mkBranchSwitcher(lastBranchInfo));
      }
      if (value && cbs.onSpeak) bar.appendChild(mkSpeakButton(value));
      if (value) bar.appendChild(mkCopyButton(value));
      if (isLast && cbs.onReplay) bar.appendChild(mkReplayButton());
      if (isLast && cbs.onRetry) bar.appendChild(mkRetryButton());
      if (!bar.childNodes.length) return;
      els.transcript.appendChild(bar);
      trimTranscript();
      scrollTranscript();
    }

    /* DeepGal-E.C.H.O. 扩展（v0.1.7）：最近一回合的检索来源条。list 项为 {title,url} 或
       {error:'…'}；只认 http(s) 链接（javascript: 等一律拒掉）。
       DeepGal-E.C.H.O. 扩展：折叠交互照搬原版聊天的搜索摘要——默认收起，只露一枚
       「搜索了 N 个网页」chip（N 只数有效 http(s) 链接，不数 error 项），点击
       在收起/展开间切换，展开后显示明细容器。原版明细面板不设条数上限，这里
       同样放开 v0.1.7 的 6 条限制，超出部分由明细容器内部滚动兜住；混在列表里
       的 error 项随明细一起展开（纯 error 列表则只给一枚「检索失败」chip，
       不可展开）。sourcesOpen 只在 setSearchSources 清数据时重置为收起态，
       beginAssistant/setHistory 清来源条走 renderSources 的空分支同样复位 */
    var lastSources = [];
    var sourcesOpen = false;
    function renderSources() {
      if (!els.sources) return;
      var list = Array.isArray(lastSources) ? lastSources : [];
      var valid = [];
      var errors = [];
      for (var i = 0; i < list.length; i++) {
        var item = list[i] || {};
        if (item.error) {
          errors.push(String(item.error));
          continue;
        }
        var url = String(item.url || '');
        if (/^https?:\/\//i.test(url)) valid.push({ title: String(item.title || url), url: url });
      }
      /* 空数据（beginAssistant/setHistory 清场）：整条隐藏并复位展开态 */
      if (!valid.length && !errors.length) {
        sourcesOpen = false;
        els.sources.replaceChildren();
        els.sources.classList.remove('is-on');
        els.sources.classList.remove('is-open');
        return;
      }
      els.sources.replaceChildren();
      if (!valid.length) {
        /* 只有 error 项：一枚「检索失败」chip 收场，无明细可展开 */
        sourcesOpen = false;
        els.sources.appendChild(mk('span', 'dshgal-sources-summary is-fail', '检索失败'));
        els.sources.classList.add('is-on');
        els.sources.classList.remove('is-open');
        return;
      }
      /* 摘要 chip：默认收起，点击切换展开态（新回合由 setSearchSources 复位） */
      var summary = mk('button', 'dshgal-sources-summary', '搜索了 ' + valid.length + ' 个网页');
      summary.type = 'button';
      summary.setAttribute('aria-expanded', sourcesOpen ? 'true' : 'false');
      summary.addEventListener('click', function (e) {
        e.stopPropagation(); // 别触发舞台推进
        sourcesOpen = !sourcesOpen;
        els.sources.classList.toggle('is-open', sourcesOpen);
        summary.setAttribute('aria-expanded', sourcesOpen ? 'true' : 'false');
      });
      els.sources.appendChild(summary);
      /* 明细容器：链接 chip +（若有）路线报错 chip，随展开态一起显现 */
      var listBox = mk('div', 'dshgal-sources-list');
      for (var j = 0; j < valid.length; j++) {
        var a = document.createElement('a');
        a.href = valid[j].url;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        var title = valid[j].title;
        a.textContent = title.length > 40 ? title.slice(0, 40) + '…' : title;
        a.title = title;
        a.addEventListener('click', function (e) { e.stopPropagation(); }); // 别触发舞台推进
        listBox.appendChild(a);
      }
      for (var k = 0; k < errors.length; k++) {
        listBox.appendChild(mk('span', 'dshgal-sources-error', errors[k].slice(0, 60)));
      }
      els.sources.appendChild(listBox);
      els.sources.classList.add('is-on');
      els.sources.classList.toggle('is-open', sourcesOpen);
    }
    function setSearchSources(list) {
      lastSources = Array.isArray(list) ? list : [];
      /* DeepGal-E.C.H.O. 扩展：换新数据（新回合结束）一律从收起态开始 */
      sourcesOpen = false;
      renderSources();
    }

    function setPrompts(list) {
      prompts = Array.isArray(list) ? list : [];
      renderPrompts();
    }

    /* 把文字填进舞台输入框并聚焦，不自动发送——发送权在用户手里 */
    function fillInput(text) {
      if (!els.input) return;
      els.input.value = String(text || '');
      autoGrowInput();
      try { els.input.focus(); } catch (_) { /* 页面焦点策略不允许时静默 */ }
      try {
        var n = els.input.value.length;
        els.input.setSelectionRange(n, n); // 光标到末尾
      } catch (_) { /* 个别输入类型不支持选区，忽略 */ }
    }

    function setHistory(turns) {
      if (!els.transcript) return;
      lastRow = null;
      tableAnchor = null;
      clearChoices(); // 换会话/换回答版本时，上一分支的选项按钮不能留着
      /* DeepGal-E.C.H.O. 扩展：换会话先清来源条，驱动层随后按末回合重新挂 */
      lastSources = [];
      renderSources();
      els.transcript.replaceChildren();
      var list = Array.isArray(turns) ? turns : [];
      for (var i = 0; i < list.length; i++) {
        var t = list[i] || {};
        var text = String(t.text || '');
        // images 是 0.6.0 交互修复新增的可选字段（历史消息里的图片）；
        // 只有图没有正文的行也渲染缩略图行，不丢图
        var imgs = Array.isArray(t.images) ? t.images.filter(Boolean).slice(0, 6) : [];
        if (!text.trim() && !imgs.length) continue;
        if (t.role === 'user') {
          if (text.trim()) {
            var u = mk('div', 'dshgal-bubble', text);
            u.setAttribute('data-role', 'user');
            els.transcript.appendChild(u);
          }
          if (imgs.length) els.transcript.appendChild(renderThumbRow(imgs));
        } else {
          // assistant：按段落判断是否动作行（整段被括号包住）
          var paras = text.split(/\n{2,}/);
          for (var j = 0; j < paras.length; j++) {
            var p = paras[j];
            if (!p.trim()) continue;
            if (isWrappedAction(p)) appendRow('action', stripBrackets(p));
            else appendRow('dialogue', p.trim());
          }
          if (imgs.length) els.transcript.appendChild(renderThumbRow(imgs));
          if (t.speak) appendTurnActions(t.speak, i === list.length - 1);
        }
      }
      trimTranscript();
      scrollTranscript();
      // 历史视图没有"当前台词"，空对话框只会挡地方；开着自动收框就别让它空着
      if (opts.autoCloseDialogue && !current && !queue.length) closeDialogue();
    }

    function addUser(text) {
      if (!els.transcript) return;
      var value = String(text || '');
      if (!value.trim()) return; // 空提问不产生空气泡
      tableAnchor = null; // 用户气泡插进来，表格续排链就断了
      var node = mk('div', 'dshgal-bubble', value);
      node.setAttribute('data-role', 'user');
      els.transcript.appendChild(node);
      trimTranscript();
      scrollTranscript();
    }

    function beginAssistant() {
      // v0.2.5：新回合开始要掐掉上一回合可能还在念的自动朗读
      if (cbs.onAutoReadStop) cbs.onAutoReadStop();
      queue = [];
      // 新回合开始：旧回合操作条上的「重演」作废（重演只作用于最后一段回复）
      if (els.transcript) {
        var stale = els.transcript.querySelectorAll('.dshgal-turnbar .dshgal-retry');
        for (var si = 0; si < stale.length; si++) stale[si].remove();
      }
      /* DeepGal-E.C.H.O. 扩展：新回合开始清上一回合的来源条，结束时再挂新的 */
      lastSources = [];
      renderSources();
      if (current) {
        if (current.raf) cancelAnimationFrame(current.raf);
        if (current.codeTimer) clearTimeout(current.codeTimer);
        current = null;
      }
      cancelAfter();
      flushLastRow(); // 上一回合的最后一句归档，别丢
      clearChoices();
      if (els.line) {
        els.line.replaceChildren();
        els.line.className = 'dshgal-line';
      }
      if (els.dialogue) els.dialogue.removeAttribute('data-noname');
      setStatus('thinking');
    }

    function push(segments) {
      if (!Array.isArray(segments)) return;
      for (var i = 0; i < segments.length; i++) {
        var seg = segments[i];
        if (!seg || seg.text === undefined) continue;
        // 0.7.6：emotion 段也进台词队列，由 pump 按顺序执行——独占行的标签
        // 会等它前面的台词打完再切，不再是一到就切（旧版 [emotion:生气] 会被
        // 后面更晚的标签瞬间盖掉，看着像闪一下）。
        queue.push(seg);
      }
      if (mounted && !current) pump();
    }

    function endTurn(payload) {
      var p = payload || {};
      if (p.template && String(p.template).trim()) {
        var t = String(p.template).trim();
        queue.push({
          type: 'action',
          text: t,
          inner: stripBrackets(t),
          pause: 600
        });
      }
      pendingChoices = Array.isArray(p.choices) && p.choices.length
        ? p.choices.slice(0, 6) : null;
      pendingSpeak = String(p.speak || '');
      if (p.status) setStatus(p.status);
      if (mounted && !current) pump();
    }

    function appendBeat(text, type) {
      var t = String(text || '');
      if (!t.trim()) return;
      queue.push({
        type: type || 'action',
        text: t,
        inner: stripBrackets(t),
        pause: 500
      });
      if (mounted && !current) pump();
    }

    function showPending(info) {
      if (!els.pending) return;
      var d = info || {};
      els.pendingChars = Number(d.chars) || 0;
      els.pendingOnRemove = typeof d.onRemove === 'function' ? d.onRemove : null;
      els.pendingOnEdit = typeof d.onEdit === 'function' ? d.onEdit : null;
      els.pendingTitle.textContent = '将附带前情 ' + els.pendingChars + ' 字';
      els.pendingBody.textContent = String(d.preview || '');
      els.pending.classList.remove('is-expanded');
      els.pending.classList.add('is-open');
    }

    function hidePending() {
      if (!els.pending) return;
      els.pending.classList.remove('is-open', 'is-expanded');
      els.pendingOnRemove = null;
      els.pendingOnEdit = null;
    }

    function toast(text) {
      if (!els.toast) return;
      els.toast.textContent = String(text || '');
      els.toast.classList.add('is-show');
      if (toastTimer) clearTimeout(toastTimer);
      toastTimer = setTimeout(function () {
        if (els.toast) els.toast.classList.remove('is-show');
        toastTimer = null;
      }, 2500);
    }

    function clear() {
      if (cbs.onAutoReadStop) cbs.onAutoReadStop();
      queue = [];
      if (current) {
        if (current.raf) cancelAnimationFrame(current.raf);
        if (current.codeTimer) clearTimeout(current.codeTimer);
        current = null;
      }
      cancelAfter();
      lastRow = null;
      tableAnchor = null;
      clearChoices();
      if (els.transcript) els.transcript.replaceChildren();
      if (els.line) { els.line.replaceChildren(); els.line.className = 'dshgal-line'; }
      if (els.input) els.input.value = '';
      autoGrowInput();
      clearUserFiles(); // 清台也清掉已选附件 chips
      setStatus('idle');
      openDialogue(); // 清空回到初始样子，不残留"已收起"
    }

    function getState() {
      return {
        mounted: mounted,
        hidden: hidden,
        status: status,
        queueLength: queue.length,
        currentText: current ? current.text : '',
        transcriptCount: els.transcript ? els.transcript.children.length : 0,
        charMode: opts.charMode,
        charSlot: !!opts.charSlot,
        slotVisible: !!(els.char && els.char.classList.contains('is-slot')),
        dialogueClosed: !!(els.dialogue && els.dialogue.classList.contains('is-closed')),
        themeColor: opts.themeColor,
        promptCount: prompts.length,
        // 表情差分 / 页面底色（0.4.0+ 验收字段）
        emotion: opts.emotion,
        stageColor: opts.stageColor,
        isLight: !!opts.isLight,
        emotionCount: emotionCountValid(),
        // 多背景（0.7 验收字段）：当前场景 id；场景库项数在浮层打开时才有意义，
        // 这里给 sceneOpen 方便回放断言
        bgs: opts.bgs,
        bgSceneOpen: bgSceneOpen(),
        /* DeepGal-E.C.H.O. 扩展：推入的场景库项数（原「storage 场景库」在 DeepGal-E.C.H.O. 无源，
           这里让宿主能断言 setBgScenes 真的到达了舞台） */
        bgSceneCount: bgScenes.length,
        // 0.6.0 验收字段：charPos 归一化位置 / charScale 缩放；affection 未设置时 value:null
        charPos: charPos ? { x: charPos.x, y: charPos.y } : null,
        charScale: charScale,
        affection: affection
          ? { value: affection.value, min: affection.min, max: affection.max }
          : { value: null, min: AFFECTION_MIN, max: AFFECTION_MAX },
        uploadEnabled: !!cbs.onUpload,
        /* DeepGal-E.C.H.O. 扩展（v0.2.0 测试模式数据面板）：运行时细节字段——
           分支 ‹k/n›（setBranchInfo 维护的 lastBranchInfo）、当前背景 src
           （opts.bgImage，宿主只取有无）、打字机开关与速度、当前正在打的
           台词全文（对话框 els.line 的原文，供宿主截断预览） */
        branch: lastBranchInfo ? { index: lastBranchInfo.index, count: lastBranchInfo.count } : null,
        bgImage: opts.bgImage,
        typewriter: opts.typewriter,
        cps: opts.cps,
        autoRead: !!opts.autoRead,
        currentLine: current && current.text ? String(current.text) : '',
        testModeOn: testModeOn
      };
    }

    return {
      mount: mount,
      unmount: unmount,
      isMounted: isMounted,
      hide: hide,
      collapse: collapse,
      show: show,
      isHidden: isHidden,
      setMeta: setMeta,
      /* DeepGal-E.C.H.O. 扩展：驱动层推入场景库（场景浮层列表数据源，onScenePick 同批接线） */
      setBgScenes: setBgScenes,
      setEmotion: setEmotion,
      setOptions: setOptions,
      setHistory: setHistory,
      addUser: addUser,
      beginAssistant: beginAssistant,
      push: push,
      endTurn: endTurn,
      appendBeat: appendBeat,
      setStatus: setStatus,
      showPending: showPending,
      hidePending: hidePending,
      toast: toast,
      clear: clear,
      setPrompts: setPrompts,
      fillInput: fillInput,
      setAffection: setAffection,
      /* DeepGal-E.C.H.O. 扩展：好感度曲线（number[]|null；null=清空数据并收起浮层） */
      setAffectionCurve: setAffectionCurve,
      setSearchOn: setSearchOn,
      setVoiceRecording: setVoiceRecording,
      setBranchInfo: setBranchInfo,
      setSearchSources: setSearchSources,
      /* DeepGal-E.C.H.O. 扩展（v0.2.0 测试模式）：⋯ 菜单「测试模式」条目的文案同步
         （开态 ✓ 勾选 + aria-pressed 高亮；状态由驱动层持有） */
      setTestMode: setTestMode,
      setThinkSeconds: setThinkSeconds,
      // 交互修复新增：已附图行 / 会话切换浮层
      setAttachments: setAttachments,
      // 0.8.0-preview.2 新增：舞台 composer 附件（getUserFiles 只读快照，清空权在 content）
      getUserFiles: getUserFiles,
      clearUserFiles: clearUserFiles,
      /* DeepGal-E.C.H.O. 扩展（v0.1.11）：showSessions/closeSessions 导出随浮层删除 */
      getState: getState
    };
  }

  self.DSHGStage = { create: create, version: VERSION };
})();
