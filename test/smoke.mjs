/**
 * smoke.mjs —— 诊断用：看看这台机器上能不能定位到 dsh-onebot-qq。
 *
 * 注意：用系统 node 跑时，`import bridge.js` 一定会失败（`@deepseek-ai/dsh-llm`
 * 只在 dsh 自己的 asar 树里）。这是**预期行为**，不代表插件坏了。
 * 真正该看的是 dsh 启动日志里那一行 `[qq-humanizer] ...`。
 *
 * 用法：node test/smoke.mjs
 */
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';

const home = process.env.DSH_HOME && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : join(homedir(), '.dsh');
const libDir = join(home, 'profiles', 'desktop', 'node_modules', 'dsh-onebot-qq', 'lib');

console.log('DSH_HOME      =', home);
console.log('dsh-onebot-qq =', existsSync(libDir) ? libDir : '(没找到)');

for (const f of ['index.js', 'outbound.js', 'bridge.js', 'split.js']) {
	console.log(`  ${f.padEnd(12)}`, existsSync(join(libDir, f)) ? 'ok' : '缺失');
}

if (!existsSync(join(libDir, 'bridge.js'))) {
	console.log('\n结论：这台机器上没装 dsh-onebot-qq，或者 profile 名不是 desktop。');
	process.exit(1);
}

// 试着自己加载一下（预期在系统 node 下会因 @deepseek-ai/* 失败）
try {
	const { OutboundPipeline } = await import(pathToFileURL(join(libDir, 'outbound.js')).href);
	console.log('\n模块加载：成功；sendToChat =', typeof OutboundPipeline.prototype.sendToChat);
} catch (error) {
	console.log('\n模块加载：失败（系统 node 下属正常）——', String(error?.message ?? error).slice(0, 160));
	console.log('在 dsh 进程里由宿主解析 @deepseek-ai/*，不会走到这一步。');
}

console.log('\n真正要确认的，是 dsh 启动日志里有没有：');
console.log('  [qq-humanizer] 已挂载：...');
