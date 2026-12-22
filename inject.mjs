/**
 * inject.mjs —— 把补丁注入 dsh-onebot-qq 内部（hook 模式）
 *
 * 为什么不再用「绝对路径插件」：
 *   dsh 只解析插件入口的裸包名，插件内部 import 走 Node 原生解析。
 *   从外部 import bridge.js 时，链上的 @deepseek-ai/dsh-llm 找不到 → 空转。
 *   所以改成：把钩子放进 dsh-onebot-qq 自己的 lib/ 目录，由它的 apply() 调用。
 *
 * 做的事：
 *   1. 备份 dsh-onebot-qq/lib/index.js
 *   2. 把 lib/*.mjs 复制到 dsh-onebot-qq/lib/qq-humanizer/
 *   3. 在 index.js 的 apply() 末尾插 4 行调用
 *   4. 从 cordis.patch.yml 摘掉旧的「绝对路径插件」条目
 *
 * 用法：
 *   node inject.mjs --dry-run
 *   node inject.mjs
 *   node inject.mjs --uninstall
 */
import { existsSync, readFileSync, writeFileSync, copyFileSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const dryRun = args.includes('--dry-run');
const uninstall = args.includes('--uninstall');
const profileArg = args.indexOf('--profile');
const profileName = profileArg >= 0 ? args[profileArg + 1] : 'desktop';

const dshHome = process.env.DSH_HOME && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : join(homedir(), '.dsh');
const libDir = join(dshHome, 'profiles', profileName, 'node_modules', 'dsh-onebot-qq', 'lib');
const indexPath = join(libDir, 'index.js');
const targetDir = join(libDir, 'qq-humanizer');
const patchFile = join(dshHome, 'profiles', profileName, 'cordis.patch.yml');

const MARK_START = '// ── dsh-qq-humanizer 注入开始 ──';
const MARK_END = '// ── dsh-qq-humanizer 注入结束 ──';

const SNIPPET = `
	${MARK_START}
	// 只挂原型补丁（去序号/去思考/记忆/看图门控），不改本插件任何逻辑。
	// 卸载：删掉这两行标记之间的内容，再删 lib/qq-humanizer/ 即可。
	void import('./qq-humanizer/hook.mjs')
		.then(({ installQQHumanizer }) => installQQHumanizer({ ctx, config, ChatBridge }))
		.catch((error) => console.error('[qq-humanizer] hook 加载失败: ' + (error?.stack ?? error)));
	${MARK_END}
`;

if (!existsSync(indexPath)) {
	console.error(`找不到 ${indexPath}\n先确认 dsh-onebot-qq 装在 profiles/${profileName} 下。`);
	process.exit(1);
}

const indexSource = readFileSync(indexPath, 'utf8');
const injected = indexSource.includes(MARK_START);

// ───────────────────────── 卸载 ─────────────────────────
if (uninstall) {
	if (!injected) {
		console.log('index.js 里没有注入标记，跳过。');
	} else {
		const stripped = indexSource.replace(
			new RegExp(`\\n\\t?${escapeRe(MARK_START)}[\\s\\S]*?${escapeRe(MARK_END)}\\n?`, 'g'),
			'',
		);
		if (dryRun) console.log('[dry-run] 会从 index.js 摘掉注入块');
		else writeFileSync(indexPath, stripped, 'utf8');
	}
	if (existsSync(targetDir)) {
		if (dryRun) console.log('[dry-run] 会删除目录', targetDir);
		else rmDir(targetDir);
	}
	removePatchEntry();
	console.log('\n已卸载。重启 dsh 生效。');
	process.exit(0);
}

// ───────────────────────── 安装 ─────────────────────────
if (injected) {
	console.log('index.js 里已经有注入标记了，不重复注入。');
} else {
	const anchor = "console.log('[dsh-onebot] mounted";
	const at = indexSource.indexOf(anchor);
	if (at < 0) {
		console.error('找不到插入锚点（index.js 结构可能变了），中止，什么都没改。');
		process.exit(1);
	}
	// 往上找到这一行所在的缩进位置，插在这一行之前
	const lineStart = indexSource.lastIndexOf('\n', at) + 1;
	const patched = indexSource.slice(0, lineStart) + SNIPPET.replace(/^\n/, '') + indexSource.slice(lineStart);

	if (dryRun) {
		console.log('[dry-run] 会在 index.js 的这一行之前插入钩子：');
		console.log('  ' + indexSource.slice(lineStart, at).trim());
	} else {
		const backup = `${indexPath}.bak-humanizer`;
		if (!existsSync(backup)) {
			copyFileSync(indexPath, backup);
			console.log('已备份 index.js ->', backup);
		}
		writeFileSync(indexPath, patched, 'utf8');
		console.log('已给 index.js 注入钩子');
	}
}

// 复制模块
if (dryRun) {
	console.log('[dry-run] 会复制到', targetDir, ':', readdirSync(join(here, 'lib')).join(', '));
} else {
	mkdirSync(targetDir, { recursive: true });
	for (const file of readdirSync(join(here, 'lib'))) {
		if (file === 'index.js') continue; // 插件入口只在「独立插件」模式用
		copyFileSync(join(here, 'lib', file), join(targetDir, file));
	}
	console.log('已复制模块到', targetDir);
}

removePatchEntry();
console.log(`
完成。重启 dsh 后确认：
  ${join(dshHome, 'qq-humanizer-diag.log')}
  最后一行应该是「install() 完成」
`);
console.log('回滚：node inject.mjs --uninstall');

// ───────────────────────── 工具 ─────────────────────────

function escapeRe(s) {
	return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rmDir(dir) {
	rmSync(dir, { recursive: true, force: true });
}

/** 把 cordis.patch.yml 里旧的「绝对路径插件」条目摘掉。 */
function removePatchEntry() {
	if (!existsSync(patchFile)) return;
	const text = readFileSync(patchFile, 'utf8');
	if (!text.includes('qq-humanizer')) return;
	const cleaned = text.replace(
		/# ── dsh-qq-humanizer[^\n]*\n- insert:\n {4}- id: qq-humanizer\n {6}name: "[^"]*"\n?/g,
		'',
	);
	if (cleaned === text) {
		console.log('cordis.patch.yml 里的旧条目没匹配到，请手动确认（搜 qq-humanizer）');
		return;
	}
	if (dryRun) {
		console.log('[dry-run] 会从 cordis.patch.yml 摘掉旧的独立插件条目');
		return;
	}
	copyFileSync(patchFile, `${patchFile}.bak-inject`);
	writeFileSync(patchFile, cleaned, 'utf8');
	console.log('已从 cordis.patch.yml 摘掉旧的独立插件条目');
}
