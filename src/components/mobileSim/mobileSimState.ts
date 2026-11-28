import { create } from 'zustand'

/** 手机端模拟浮层（web-only）：设置入口打开，Esc / 点遮罩 / 关闭按钮收起 */
export const useMobileSim = create(() => ({ open: false }))

export const openMobileSim = () => useMobileSim.setState({ open: true })

export const closeMobileSim = () => useMobileSim.setState({ open: false })
