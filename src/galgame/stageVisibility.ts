import { create } from 'zustand'

/**
 * 舞台可见性（测试模式「隐藏舞台」）。
 *
 * 为什么单独一个 store：隐藏舞台要做的不是给舞台宿主加 display:none——那样
 * App 仍按 galgameView 渲染 GalgameStage，底下没有任何普通界面，整块白屏；
 * 正确做法是让 App 卸载舞台、改渲染普通聊天界面（SessionView/Welcome）。
 * 判定点因此必须上移到 App，舞台组件内部的局部 state 传不出去。
 *
 * 语义：hidden=true = 用户要把舞台收起来、回到普通界面操作；galgameView 设置
 * 保持 true 不变，所以人设/表情/好感度/记忆标签协议照常注入与结算。
 * 刻意不进 settings 持久化：这是「看一眼普通界面」的临时观察态，刷新页面或
 * 关掉测试模式都该回到舞台，不该跨启动/跨界面设置残留。
 */
type StageVisibilityState = {
  hidden: boolean
  setHidden: (value: boolean) => void
  reset: () => void
}

export const useStageVisibility = create<StageVisibilityState>((set) => ({
  hidden: false,
  setHidden: (value) => set({ hidden: value }),
  reset: () => set({ hidden: false }),
}))
