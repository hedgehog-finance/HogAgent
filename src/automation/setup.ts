import { hostname } from 'node:os';
import { AUTOMATION_CONSENT_VERSION } from './config.ts';
import type { AutomationSnapshot } from './types.ts';

/** Instructions describe the execution host, never the terminal browser's OS. */
export function automationSetup(enabled: boolean, installed: boolean, platform: string = process.platform): NonNullable<AutomationSnapshot['setup']> {
  const steps = platform === 'darwin' ? [
    '系统设置 → 隐私与安全性 → 辅助功能：开启 CuaDriver。',
    '屏幕录制（或屏幕与系统音频录制）：开启 CuaDriver。',
    '按系统提示重新打开 CuaDriver，返回点击“我已完成设置，检查连接”。',
    '找不到应用时，先打开 /Applications/CuaDriver.app，再在权限列表添加。终端聊天中的同意不能代替 macOS 系统授权。',
  ] : platform === 'win32' ? [
    '使用运行 Gateway 的同一 Windows 账号登录并解锁桌面。',
    '开始菜单 → 任务计划程序 → 任务计划程序库：找到 HogAgent-CuaDriver，右键“运行”（已运行则跳过）。',
    '任务不存在时点击“修复安装”；系统确认请在该电脑处理。完成后点击“我已完成设置，检查连接”。',
  ] : platform === 'linux' ? [
    '桌面操作需要 Gateway 可访问的已登录图形会话；无桌面主机可以使用独立的 Playwright 无头浏览器。',
    'X11、XWayland 与原生 Wayland 的能力不同。按环境检测结果配置显示会话，并在执行电脑完成桌面环境要求的授权；不自动绕过合成器限制。',
    '完成后点击“重新检查”。独立浏览器有自己的登录态，不会复制个人浏览器数据。',
  ] : ['当前系统尚未确认支持桌面控制，请查看环境检测结果。'];
  return { host: hostname(), platform, consentVersion: AUTOMATION_CONSENT_VERSION, steps, canRequestPermissions: enabled && installed && platform === 'darwin' };
}
