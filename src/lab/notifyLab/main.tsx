import { createRoot } from 'react-dom/client'
import { setupTheme } from '../../app/theme.js'
import { enableSim } from '../../services/notify/sim.js'
import '../../app/theme.css'
import '../../app/global.css'
import { NotifyLab } from './NotifyLab.js'
import './notifyLab.module.css'

// 必须在任何通知服务被渲染前打开模拟运行时（sessionStorage 标记，刷新仍生效）
enableSim()
setupTheme()

createRoot(document.getElementById('root') as HTMLElement).render(<NotifyLab />)
