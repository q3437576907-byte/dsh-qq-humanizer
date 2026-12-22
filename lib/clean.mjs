/**
 * clean.mjs —— 出站文本清洗（问题 1 / 2 / 4 / 7 的兜底）
 *
 * 设计原则（这是上一版补丁翻车的地方，必须守住）：
 *   只删「结构性的东西」——序号、Markdown 标题、思考块；
 *   绝不整行删除正常句子。
 *   像「首先，这个方案有两个问题」这种，一个字都不许动。
 *
 * 换行不在这里处理：dsh-onebot-qq 的 flattenForQQ() 已经把正文压成单行，
 * 本模块只管「进扁平化之前」的形状（尤其文字图卡片那条路径）。
 */

/** 代码块占位符边界（用不可能出现在聊天里的控制字符）。 */
const FENCE_OPEN = '\u0000QHF:';
const FENCE_CLOSE = '\u0000';
const FENCE_RE = /```[\s\S]*?```/g;

/**
 * 剥掉模型把思考过程写进正文的情况。
 * 只认「明确标了是思考」的块，不做关键词猜句子。
 */
const THINK_RULES = [
	// ```thinking ... ``` / ```reasoning ... ``` 围栏
	/```[ \t]*(?:thinking|reasoning|thought|analysis|chain[- ]?of[- ]?thought)[^\n]*\n[\s\S]*?```/gi,
	// <thinking>...</thinking> / <think>...</think>
	/<think(?:ing)?>[\s\S]*?<\/think(?:ing)?>/gi,
	/<reasoning>[\s\S]*?<\/reasoning>/gi,
	// 「思考过程：」独占一段（直到空行）
	/^[ \t]*[（(【\[]?[ \t]*思考过程[ \t]*[）)】\]]?[ \t]*[：:][^\n]*(?:\n(?![ \t]*\n)[^\n]*)*/gim,
];

/**
 * 行首结构标记。全部要求「标记 + 空白」或行首括号编号，
 * 所以 3.5、-5、2026.10 这类正文数字不会被误伤。
 */
const LINE_PREFIX_RULES = [
	// 1. 1、 1) 1）
	/^[ \t]*\d{1,3}[.、)）][ \t]+/gm,
	// (1) （1）
	/^[ \t]*[（(]\d{1,3}[)）][ \t]*/gm,
	// - * • · + 列表符号
	/^[ \t]*[-*•·+][ \t]+/gm,
	// ①②③…⑳
	/^[ \t]*[\u2460-\u2473][ \t]*/gm,
	// # 标题
	/^[ \t]*#{1,6}[ \t]+/gm,
	// > 引用
	/^[ \t]*>[ \t]?/gm,
];

/** 把围栏代码块抽出来，避免被行首规则改写。 */
function maskFences(text) {
	const blocks = [];
	const masked = text.replace(FENCE_RE, (m) => {
		blocks.push(m);
		return `${FENCE_OPEN}${blocks.length - 1}${FENCE_CLOSE}`;
	});
	return { masked, blocks };
}

function unmaskFences(text, blocks) {
	if (blocks.length === 0) return text;
	return text.replace(/\u0000QHF:(\d+)\u0000/g, (_, i) => blocks[Number(i)] ?? '');
}

/**
 * 去掉行首序号 / 列表符号 / 标题符号。
 * @param {string} text
 * @returns {string}
 */
export function stripLinePrefixes(text) {
	const { masked, blocks } = maskFences(text);
	let out = masked;
	for (const rule of LINE_PREFIX_RULES) out = out.replace(rule, '');
	return unmaskFences(out, blocks);
}

/**
 * 剥掉写进正文的思考过程。
 * @param {string} text
 * @returns {string}
 */
export function stripThinking(text) {
	let out = text;
	for (const rule of THINK_RULES) out = out.replace(rule, '');
	return out;
}

/**
 * 收尾修饰：合并因删除产生的空行/重复标点，去掉首尾空白。
 * @param {string} text
 * @returns {string}
 */
export function tidy(text) {
	return text
		.replace(/\r\n?/g, '\n')
		.replace(/[ \t]+\n/g, '\n')
		.replace(/\n{3,}/g, '\n\n')
		.replace(/[ \t]{2,}/g, ' ')
		.replace(/^[ \t]+|[ \t]+$/gm, '')
		.replace(/^[\s，,。.、；;：:]+/u, '')
		.replace(/\n+$/g, '')
		.trim();
}

/**
 * 主入口：出站清洗。
 *
 * @param {string} raw 模型原始输出
 * @param {object} [options]
 * @param {boolean} [options.flatten=false] 是否把换行压成空格（文字图卡片路径用）
 * @returns {string}
 */
export function cleanOutbound(raw, options = {}) {
	if (typeof raw !== 'string' || raw === '') return '';
	let out = raw;

	// 1) 先剥思考块（必须在代码块保护之前，否则 ```thinking 会被当成普通代码保护起来）
	out = stripThinking(out);

	// 2) 砍掉正文里的改写草稿（One line. / Use "..."），只留第一段人话
	out = stripDraftTail(out);

	// 3) 再去行首结构（内部已保护真正的代码块）
	out = stripLinePrefixes(out);

	// 4) 可选：压平换行。只在「这条不会经过 flattenForQQ」时开启。
	if (options.flatten === true) {
		const { masked, blocks } = maskFences(out);
		out = masked.replace(/[ \t]*\n+[ \t]*/g, ' ');
		out = unmaskFences(out, blocks);
	}

	return tidy(out);
}

/**
 * 砍掉模型写在正文里的「改写草稿」。
 *
 * 现象（deepseek-flash 在 reasoningEffort=low 下非常常见）：
 *   我不玩，听你的就行
 *
 *   One line.没玩，你说哪个好就哪个
 *
 *   Use "我都没玩过".我都没玩过
 *
 * 第一段是人话，后面全是它自己排练的版本。规律是：出现
 * `One line.` / `Use "…"` / `Hmm` / `Reply "…"` / `"…"答` 这种
 * 自我指令标记的段落，从那里开始整段丢弃。
 *
 * 保守点：只在「标记不在第一段」时才砍，第一段永远保留，
 * 绝不把一条回复砍成空。
 */
const DRAFT_MARK_RE = new RegExp(
	[
		'^\\s*(?:one[\\s-]*line|单行|一句话|只用一句)\\s*[.。:：]',
		'^\\s*use\\s+[""「『]',
		'^\\s*(?:reply|say|answer|just)\\s+[""「『]',
		'^\\s*(?:hmm+|uh+|um+)[,，.。\\s]',
		'^\\s*[""「『][^""」』]{1,40}[""」』]\\s*(?:答|is fine|works)',
	].join('|'),
	'iu',
);

/**
 * @param {string} text
 * @returns {string}
 */
export function stripDraftTail(text) {
	if (typeof text !== 'string' || text === '') return text;
	const segs = text.split(/\n[ \t]*\n/);
	if (segs.length < 2) return text;
	const idx = segs.findIndex((s) => DRAFT_MARK_RE.test(s));
	// idx===0 说明第一段就是草稿：宁可原样发，也不把回复删空
	if (idx <= 0) return text;
	return segs.slice(0, idx).join('\n\n');
}

/** 判断一条回复是不是在抱怨「看不了图」（问题 6 的出站兜底）。 */
const CANT_SEE_RE = new RegExp(
	[
		// 看不了这张图 / 看不到图片 / 瞅不见照片
		'(?:看|瞧|瞅)(?:不|没)(?:了|到|见)[^。！？!?\\n]{0,10}(?:图|图片|照片|表情|截图)',
		// 图片看不了 / 这张图看不到 / 表情没法看
		'(?:图|图片|照片|表情|截图)[^。！？!?\\n]{0,6}(?:看|瞧|瞅)(?:不|没)(?:了|到|见)',
		// 无法查看图片 / 没法识别这张图 / 不能打开图
		'(?:无法|没法|不能|没办法)(?:查看|看到|看见|打开|识别|读取)[^。！？!?\\n]{0,10}(?:图|图片|照片|表情|截图)',
	].join('|'),
	'iu',
);

/**
 * @param {string} text
 * @returns {boolean}
 */
export function isCantSeeImage(text) {
	if (typeof text !== 'string' || text === '') return false;
	return CANT_SEE_RE.test(text.trim());
}

/** 判断一条消息去掉媒体占位后还有没有文字（问题 6 的入站门控）。 */
const MEDIA_PLACEHOLDER_RE = /\[(?:图片|表情|语音|视频|文件)(?::[^\]]*)?\]/gu;

/**
 * @param {string} text
 * @returns {{ pureMedia: boolean, rest: string }}
 */
export function splitMediaText(text) {
	const src = typeof text === 'string' ? text : '';
	// 每次新建带 g 的正则，避免 lastIndex 跨调用残留
	const re = new RegExp(MEDIA_PLACEHOLDER_RE.source, 'gu');
	const hadMedia = re.test(src);
	const rest = src.replace(MEDIA_PLACEHOLDER_RE, ' ').replace(/\s+/g, ' ').trim();
	return { pureMedia: hadMedia && rest === '', rest };
}
