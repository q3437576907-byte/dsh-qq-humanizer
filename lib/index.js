/**
 * dsh-qq-humanizer —— 给 dsh-onebot-qq 补上拟人化 / 记忆 / 看图门控。
 *
 * 不修改、不覆盖 dsh-onebot-qq 的任何文件；只挂原型补丁。
 *
 * 对应问题：
 *   1 序号        → clean.mjs stripLinePrefixes + 关掉文字图卡片
 *   2 换行        → 关掉卡片（正文由 dsh-onebot-qq 自己的 flattenForQQ 压平）
 *   3 提示词不执行 → PERSONA 硬规则 + 出站兜底清洗（两层）
 *   4 思考过程外泄 → clean.mjs stripThinking
 *   5 记忆不互通   → memory.mjs + 每轮注入 + mem_save/mem_get 工具
 *   6 反复说看不了 → media-gate.mjs（入站限频 + 出站兜底）
 *   7 表情包带偏   → PERSONA 第 6 条 + 入站 mediaHint
 */
import { install, diag } from './patch.mjs';

export const name = 'qq-humanizer';

/** 只需要工具注册表；拿不到就只做补丁，不影响插件激活。 */
export const inject = ['tools'];

/**
 * @param {object} ctx cordis 插件上下文
 * @param {object} [config] cordis 传进来的配置（没有 Config schema 时为空对象）
 */
export async function apply(ctx, config = {}) {
	diag('=== 模块被 dsh 加载，apply() 开始 ===');
	try {
		await install(ctx, config ?? {});
	} catch (error) {
		diag('install() 抛错: ' + (error?.stack ?? String(error)));
		throw error;
	}
}
