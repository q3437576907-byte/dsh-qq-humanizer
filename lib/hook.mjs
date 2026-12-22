/**
 * hook.mjs —— 注入版入口。
 *
 * 这个文件会被安装脚本复制到 `dsh-onebot-qq/lib/qq-humanizer/hook.mjs`，
 * 由 dsh-onebot-qq 自己的 `apply()` 调用，类由它传进来。
 *
 * 为什么不自己 import：
 *   dsh 只对「插件入口」的裸包名做解析，插件内部的 `import` 走 Node 原生解析。
 *   从外部用 file:// 去 import bridge.js 时，它里面的 `@deepseek-ai/dsh-llm`
 *   会解析失败 —— 这就是独立插件模式空转的原因。
 *   由 dsh-onebot-qq 自己调用，模块图和它完全一致，不存在这个问题。
 */
import { OutboundPipeline } from '../outbound.js';
import { install, diag } from './patch.mjs';

/**
 * @param {{ctx: object, config: object, ChatBridge: Function}} deps
 */
export async function installQQHumanizer({ ctx, config, ChatBridge }) {
	diag('hook 被 dsh-onebot-qq 调用；ChatBridge=' + typeof ChatBridge + ' OutboundPipeline=' + typeof OutboundPipeline);
	return install(ctx, config, { OutboundPipeline, ChatBridge });
}
