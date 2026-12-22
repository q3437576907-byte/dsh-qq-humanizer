/**
 * patch.mjs —— 把清洗/门控/记忆挂到 dsh-onebot-qq 上（不改它一个字节）
 *
 * 为什么用原型补丁：
 *   dsh-onebot-qq 没有对外暴露 hook 点，bridge 实例也不注册成服务。
 *   它所有出站文本都收敛在 OutboundPipeline.sendToChat，
 *   所有入站文本都收敛在 ChatBridge.dispatchFollowup —— 这两个就是唯一的缝。
 *
 * 三条保命规则：
 *   1. 任何异常都回落到原方法，绝不因为本插件丢消息；
 *   2. patch 用 Symbol 标记，热重载不会叠加；
 *   3. 找不到目标模块/方法只打警告，不让宿主启动失败。
 */
import { existsSync, appendFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { homedir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

import { cleanOutbound, isCantSeeImage, splitMediaText } from './clean.mjs';
import { renderMemory, saveMemory, snapshotMemory, dshHome } from './memory.mjs';
import { allowInboundMedia, allowCantSeeReply } from './media-gate.mjs';

/** 诊断日志：桌面版看不到 stdout，只能落文件。 */
const DIAG_FILE = join(dshHome(), 'qq-humanizer-diag.log');
export const diag = (msg) => {
	try {
		mkdirSync(dirname(DIAG_FILE), { recursive: true });
		appendFileSync(DIAG_FILE, `[${new Date().toISOString()}] ${msg}\n`, 'utf8');
	} catch {
		/* 诊断本身不能影响主流程 */
	}
};

const OUT_PATCHED = Symbol.for('qq-humanizer.patched.outbound');
const BRIDGE_PATCHED = Symbol.for('qq-humanizer.patched.bridge');
const SCOPE_PATCHED = Symbol.for('qq-humanizer.patched.scope');

/** 默认配置（想改就改这里，或直接传插件 config）。 */
export const DEFAULTS = {
	/** 关掉「长回复渲染成文字图卡片」——卡片会绕过 flattenForQQ，是换行/序号的元凶。 */
	disableCard: true,
	/** 纯媒体消息每天允许进模型的条数（0 = 全部不进）。 */
	pureMediaDailyLimit: 1,
	/** 「看不了图」每天最多说几次（0 = 闭嘴）。 */
	cantSeeDailyLimit: 1,
	/** 看不了时统一用这句，避免每条语气都不一样。 */
	cantSeeText: '（图我这边看不了哈，今天就说这一次，后面先不聊图了）',
	/** 注入共享记忆的最大条数。 */
	memoryLimit: 40,
	/** 是否注册 mem_save / mem_get 工具。 */
	enableMemoryTools: true,
	/** 是否注入 QQ 硬性输出规则。 */
	enablePersona: true,
	/** 给图片消息追加的防带偏提示。 */
	mediaHint: '（提示：上面的图片/表情只是对方的社交动作，能看就自然接一句，不要描述画面、不要模仿图里角色、不要演剧情，也不要反复说看不了）',
};

/** QQ 硬性输出规则（问题 3 的兜底：模型不听话时，提示词 + 出站清洗双保险）。 */
export const PERSONA = [
	'【QQ 输出硬性规则·优先级高于其他人格设定】',
	'1. 禁止任何序号和列表符号：不要写「1.」「2.」「①」「- 」「* 」。要分点就直接用逗号句号连着说。',
	'2. 整条回复只能是一段话，不要换行。',
	'3. 禁止输出思考过程、内心独白、"我需要先…""让我想想…""首先…"这类过程性文字，直接给结论。',
	'4. 禁止 Markdown：不要加粗、标题、表格、代码块围栏、链接语法。',
	'5. 禁止客套：「作为AI」「希望对你有帮助」「如果还有问题」一律不许出现。',
	'6. 图片/表情包只是社交动作，不是话题：不要描述图里画了什么，不要模仿图里角色说话。',
	'7. 一次说不清就短说，群聊控制在 5 句以内，需要展开先问一句。',
	'8. 值得跨群记住的事实（称呼、长期偏好、约定）用 mem_save 存一条，别重复问。',
].join('\n');

/** 插件运行期状态。 */
const state = {
	log: (msg) => console.log('[qq-humanizer] ' + msg),
	config: { ...DEFAULTS },
	/** 最近一次见过的 bridge 实例（mem_* 工具判断权限用）。 */
	latestBridge: undefined,
	installed: false,
};

/**
 * 定位 dsh-onebot-qq 的 lib 目录（file:// URL，带结尾斜杠）。
 * 优先用 ESM 解析，保证与宿主 import 到的是同一个模块实例。
 */
function resolveBaseUrl() {
	// ① ESM 解析：与宿主同一条解析路径，模块实例必然一致
	try {
		const entry = import.meta.resolve('dsh-onebot-qq');
		if (typeof entry === 'string' && entry.endsWith('index.js')) {
			return entry.slice(0, -'index.js'.length);
		}
	} catch {
		/* 继续试下一条 */
	}

	// ② CJS 解析兜底（可能被 realpath，实例不一定共享，但总比没有强）
	try {
		const req = createRequire(import.meta.url);
		const entry = req.resolve('dsh-onebot-qq');
		return pathToFileURL(join(dirname(entry), '')).href.replace(/\/?$/, '/');
	} catch {
		/* 继续 */
	}

	// ③ 手扫 profile 树
	const home = process.env.DSH_HOME && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : join(homedir() || '/tmp', '.dsh');
	const profiles = join(home, 'profiles');
	const candidates = [
		join(profiles, 'desktop', 'node_modules', 'dsh-onebot-qq', 'lib'),
		join(profiles, 'web', 'node_modules', 'dsh-onebot-qq', 'lib'),
		join(profiles, 'qqbot', 'node_modules', 'dsh-onebot-qq', 'lib'),
	];
	for (const dir of candidates) {
		if (existsSync(join(dir, 'bridge.js'))) {
			return pathToFileURL(join(dir, '')).href.replace(/\/?$/, '/');
		}
	}
	return null;
}

/** 调用方是不是管理员（mem_save 的写权限）。 */
function callerIsAdmin(exec) {
	const bridge = state.latestBridge;
	const sessionId = exec?.agent?.session?.id;
	// 没有 bridge（还没收到过 QQ 消息）或不是 QQ 会话（Web/本地）：默认信任本人
	if (bridge === undefined || sessionId === undefined) return true;
	try {
		const chatId = bridge.chatForSession?.(String(sessionId));
		// 非 QQ 会话（Web 界面的对话）：不放宽到「QQ 群友」那一档，但本人可以用
		if (chatId === undefined) return true;
		return bridge.chats?.get?.(chatId)?.activeTurnRole === 'admin';
	} catch {
		return false;
	}
}

/** 本地兜底 defineTool：拿不到宿主那份时原样返回（结构本来就是宿主认的形状）。 */
function localDefineTool(options) {
	return options;
}

async function loadDefineTool() {
	try {
		const mod = await import('@deepseek-ai/dsh-tools');
		if (typeof mod?.defineTool === 'function') return mod.defineTool;
	} catch {
		/* 桌面版 profile 常常装不到，正常 */
	}
	try {
		const home = process.env.DSH_HOME && process.env.DSH_HOME !== '' ? process.env.DSH_HOME : join(homedir() || '/tmp', '.dsh');
		const candidates = [
			join(home, 'profiles', 'desktop', 'node_modules', '@deepseek-ai', 'dsh-tools'),
			join(home, 'profiles', 'web', 'node_modules', '@deepseek-ai', 'dsh-tools'),
		];
		for (const dir of candidates) {
			const entry = join(dir, 'lib', 'index.js');
			if (!existsSync(entry)) continue;
			const mod = await import(pathToFileURL(entry).href);
			if (typeof mod?.defineTool === 'function') return mod.defineTool;
		}
	} catch {
		/* 落到本地实现 */
	}
	return localDefineTool;
}

/** 注册 mem_save / mem_get。 */
function registerMemoryTools(ctx, defineTool) {
	const tools = ctx?.tools;
	diag('ctx 键=' + Object.keys(ctx ?? {}).join(','));
	diag('ctx.tools=' + typeof tools + '；register=' + typeof tools?.register);
	if (tools === undefined || typeof tools.register !== 'function') {
		state.log('ctx.tools 不可用，跳过共享记忆工具注册');
		return;
	}

	const save = defineTool({
		name: 'mem_save',
		description:
			'把一条值得跨会话记住的事实写入共享记忆（本工作区所有 QQ 会话都会在下一轮看到）。只允许管理员会话写入。适合存：对方称呼、长期偏好、约定、正在进行的事。相同 key 会覆盖旧值。',
		parameters: {
			key: { type: 'string', required: true, description: '事实的短名，如 称呼 / 口味 / 约定-周末' },
			value: { type: 'string', required: true, description: '内容，尽量一句话说清（500 字以内）' },
		},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				properties: { saved: { type: 'boolean', required: true }, reason: { type: 'string' } },
			},
			render: (_args, value) => [
				{ type: 'text', text: value.saved ? '已写入共享记忆' : '未写入：' + (value.reason ?? '未知原因') },
			],
		},
		isConcurrencySafe: () => true,
		execute: async (args, exec) => {
			if (!callerIsAdmin(exec)) {
				return { saved: false, reason: '只有管理员会话可以写共享记忆，这条没有扩散到其他群' };
			}
			const result = saveMemory(args?.key, args?.value, { source: 'qq-mem_save' });
			// 注意：不能带 undefined —— dsh 会做无损 JSON 校验，undefined 会被判为非法
			return result.ok ? { saved: true } : { saved: false, reason: result.reason ?? '写入失败' };
		},
	});

	const get = defineTool({
		name: 'mem_get',
		description: '读取全部共享记忆（本工作区所有 QQ 会话共用）。返回每条记忆的 key、value 和更新时间。',
		parameters: {},
		output: {
			schema: {
				type: 'object',
				additionalProperties: false,
				properties: { memory: { type: 'string', required: true } },
			},
			render: (_args, value) => [{ type: 'text', text: value.memory }],
		},
		isConcurrencySafe: () => true,
		execute: async () => ({ memory: JSON.stringify(snapshotMemory(), null, 2) }),
	});

	for (const tool of [save, get]) {
		try {
			tools.register(tool);
			state.toolsRegistered = (state.toolsRegistered ?? 0) + 1;
			diag('注册工具成功: ' + tool?.name);
		} catch (error) {
			diag('注册工具失败: ' + (tool?.name ?? '?') + ' -> ' + (error?.message ?? String(error)));
			state.log(`工具 ${tool?.name} 注册失败: ${error?.message ?? String(error)}`);
		}
	}
}

/**
 * 打补丁。
 * @param {object} ctx 插件上下文
 * @param {object} [config] 覆盖默认配置
 * @param {{OutboundPipeline?: Function, ChatBridge?: Function}} [deps]
 *        宿主插件直接传进来的类（推荐）。不给才自己去 import —— 那条路在
 *        「绝对路径插件」模式下会因为 @deepseek-ai/* 解析不到而失败。
 */
export async function install(ctx, config = {}, deps = undefined) {
	if (state.installed) {
		diag('install() 重复调用，已安装过，跳过');
		return;
	}
	state.config = { ...DEFAULTS, ...(config ?? {}) };
	if (ctx?.logger?.info) state.log = (msg) => ctx.logger.info(msg);
	diag('install() 开始；cwd=' + process.cwd() + '；execPath=' + process.execPath);

	let OutboundPipeline = deps?.OutboundPipeline;
	let ChatBridge = deps?.ChatBridge;

	if (typeof OutboundPipeline === 'function' && typeof ChatBridge === 'function') {
		diag('使用宿主注入的类（hook 模式）');
	} else {
		const base = resolveBaseUrl();
		diag('resolveBaseUrl => ' + String(base));
		if (base === null) {
			state.log('没找到 dsh-onebot-qq（可能没装或不在 profile 里），插件空转');
			return;
		}
		try {
			[{ OutboundPipeline }, { ChatBridge }] = await Promise.all([
				import(base + 'outbound.js'),
				import(base + 'bridge.js'),
			]);
			diag('模块加载成功（自解析模式）');
		} catch (error) {
			diag('模块加载失败: ' + (error?.stack ?? String(error)));
			state.log(`加载 dsh-onebot-qq 模块失败（${error?.message ?? String(error)}），插件空转`);
			return;
		}
	}

	if (typeof OutboundPipeline?.prototype?.sendToChat !== 'function') {
		diag('OutboundPipeline.sendToChat 不存在');
		state.log('dsh-onebot-qq 的 OutboundPipeline.sendToChat 不存在，版本可能不兼容，跳过出站补丁');
	} else {
		patchOutbound(OutboundPipeline);
		diag('patchOutbound 完成，已标记=' + String(OutboundPipeline.prototype[OUT_PATCHED]));
	}

	if (typeof ChatBridge?.prototype?.dispatchFollowup !== 'function') {
		diag('ChatBridge.dispatchFollowup 不存在');
		state.log('ChatBridge.dispatchFollowup 不存在，跳过入站补丁');
	} else {
		patchBridge(ChatBridge);
		diag('patchBridge 完成，已标记=' + String(ChatBridge.prototype[BRIDGE_PATCHED]));
	}

	if (typeof ChatBridge?.prototype?.installChannelScope === 'function') {
		patchChannelScope(ChatBridge);
		diag('patchChannelScope 完成');
	}

	if (state.config.enableMemoryTools) {
		const defineTool = await loadDefineTool();
		diag('defineTool 来源=' + (defineTool === localDefineTool ? '本地兜底' : '宿主'));
		registerMemoryTools(ctx, defineTool);
		diag('工具注册调用结束；registered=' + String(state.toolsRegistered));
	}

	state.installed = true;
	state.log(
		`已挂载：去序号/去思考=开，卡片=${state.config.disableCard ? '关' : '开'}，` +
			`纯媒体每天${state.config.pureMediaDailyLimit}条，看不了每天${state.config.cantSeeDailyLimit}次，` +
			`共享记忆=${state.config.enableMemoryTools ? '开' : '关'}，模式=${typeof deps?.ChatBridge === 'function' ? 'hook' : '自解析'}`,
	);
	diag('install() 完成');
}

/** 出站：清洗 + 看不了图限频 + 关卡片。 */
export function patchOutbound(OutboundPipeline) {
	const proto = OutboundPipeline.prototype;
	if (proto[OUT_PATCHED] === true) return;
	const original = proto.sendToChat;
	proto.sendToChat = function qqHumanizerSendToChat(chatId, text, options = {}) {
		// 关卡片：必须在读取 threshold 之前改，否则本条回复仍会渲染成图
		try {
			if (state.config.disableCard && this?.ctx?.config) this.ctx.config.textImageThreshold = 0;
		} catch {
			/* 配置是只读代理也不影响后面 */
		}

		let cleaned;
		try {
			cleaned = cleanOutbound(typeof text === 'string' ? text : String(text ?? ''));
		} catch (error) {
			state.log(`清洗失败，按原文发送: ${error?.message ?? String(error)}`);
			return original.call(this, chatId, text, options);
		}

		if (cleaned === '') return Promise.resolve([]);

		// 兜底：模型在正文里抱怨看不了图 → 当天只放行一次
		try {
			if (isCantSeeImage(cleaned)) {
				if (!allowCantSeeReply(chatId, state.config.cantSeeDailyLimit)) {
					state.log(`「看不了图」当天已说过，丢弃本条: ${chatId}`);
					return Promise.resolve([]);
				}
				cleaned = state.config.cantSeeText;
			}
		} catch (error) {
			state.log(`看图限频判断失败（不影响发送）: ${error?.message ?? String(error)}`);
		}

		return original.call(this, chatId, cleaned, options);
	};
	proto[OUT_PATCHED] = true;
}

/** 入站：纯媒体每日限频 + 防带偏提示 + 共享记忆注入。 */
export function patchBridge(ChatBridge) {
	const proto = ChatBridge.prototype;
	if (proto[BRIDGE_PATCHED] === true) return;
	const original = proto.dispatchFollowup;

	proto.dispatchFollowup = function qqHumanizerDispatch(chatId, text, role, nickname) {
		state.latestBridge = this;
		let out = text;

		try {
			const { pureMedia } = splitMediaText(text);
			if (pureMedia) {
				if (!allowInboundMedia(chatId, state.config.pureMediaDailyLimit)) {
					state.log(`纯媒体消息当天额度用完，静默丢弃: ${chatId}`);
					return Promise.resolve();
				}
				out = text + '\n' + state.config.mediaHint;
			} else if (/\[(?:图片|表情)(?::[^\]]*)?\]/u.test(text)) {
				out = text + '\n' + state.config.mediaHint;
			}
		} catch (error) {
			state.log(`入站媒体门控失败（按原文继续）: ${error?.message ?? String(error)}`);
			out = text;
		}

		try {
			const mem = renderMemory(state.config.memoryLimit);
			if (mem !== '') out = out + mem;
		} catch (error) {
			state.log(`共享记忆注入失败（不影响本轮）: ${error?.message ?? String(error)}`);
		}

		return original.call(this, chatId, out, role, nickname);
	};
	proto[BRIDGE_PATCHED] = true;
}

/** 每个 QQ agent 额外挂一段硬性规则。 */
export function patchChannelScope(ChatBridge) {
	const proto = ChatBridge.prototype;
	if (proto[SCOPE_PATCHED] === true) return;
	const original = proto.installChannelScope;

	proto.installChannelScope = function qqHumanizerScope(agentCtx) {
		const result = original.call(this, agentCtx);
		if (state.config.enablePersona) {
			try {
				agentCtx?.systemPrompt?.section({ name: 'channel:qq-humanizer', order: 91, text: PERSONA });
			} catch (error) {
				state.log(`persona 注入失败: ${error?.message ?? String(error)}`);
			}
		}
		return result;
	};
	proto[SCOPE_PATCHED] = true;
}
