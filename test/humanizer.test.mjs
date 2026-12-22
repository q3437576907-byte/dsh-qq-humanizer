import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { cleanOutbound, stripLinePrefixes, stripThinking, stripDraftTail, isCantSeeImage, splitMediaText } from '../lib/clean.mjs';

test('砍掉正文里的改写草稿（真实样本）', () => {
	const cases = [
		['笑点真低\n\nOne line.笑点真低', '笑点真低'],
		['？\n\nOne line.？', '？'],
		['叫我干嘛\n\nOne line.叫我干嘛\n\n"叫我干嘛"答.叫我干嘛', '叫我干嘛'],
		['我不玩，听你的就行\n\nOne line.没玩，你说哪个好就哪个\n\nUse "我都没玩过".我都没玩过', '我不玩，听你的就行'],
		['这种架我不吵\n\nOne line.这种架我不吵', '这种架我不吵'],
		['¿\n\nHmm weird char. Just "😀"? Reply "笑啥".\n\nUse "笑啥".笑啥', '¿'],
	];
	for (const [input, want] of cases) {
		assert.equal(cleanOutbound(input), want, input);
	}
});

test('草稿规则不误伤正常分段回复', () => {
	const ok = ['第一段说完了。\n\n第二段接着说。', '先备份\n\n再替换\n\n重启'];
	for (const s of ok) assert.equal(cleanOutbound(s), s);
	// 第一段就是草稿时，宁可原样发也不砍空
	assert.equal(stripDraftTail('One line.只有草稿'), 'One line.只有草稿');
});

test('正常句子一个字都不能少（上一版补丁的翻车点）', () => {
	const cases = [
		'首先，这个方案有两个问题。预算不够，时间也紧。',
		'我需要你确认一下明天的安排。',
		'让我想想啊，这个事情其实很简单。',
		'根据你的描述，我建议先备份。',
		'总之先这样，有问题再喊我。',
		'这是一个正常的 3.5 毫米接口，不是列表。',
		'2026.10 的这个版本可以。',
	];
	for (const s of cases) {
		assert.equal(cleanOutbound(s), s, `被改动了: ${s}`);
	}
});

test('去掉行首序号，保留内容', () => {
	const out = cleanOutbound('1. 先备份\n2. 再替换\n3. 重启');
	assert.equal(out, '先备份\n再替换\n重启');
});

test('去掉各种列表符号', () => {
	assert.equal(cleanOutbound('- 备份\n- 替换'), '备份\n替换');
	assert.equal(cleanOutbound('① 备份\n② 替换'), '备份\n替换');
	assert.equal(cleanOutbound('(1) 备份\n(2) 替换'), '备份\n替换');
	assert.equal(cleanOutbound('# 标题\n正文'), '标题\n正文');
});

test('剥思考块，但不动正常正文', () => {
	assert.equal(cleanOutbound('<thinking>他在问天气</thinking>今天晴天'), '今天晴天');
	assert.equal(cleanOutbound('```thinking\n内部推理\n```\n今天晴天'), '今天晴天');
	assert.equal(cleanOutbound('思考过程：先看下时间\n\n今天晴天'), '今天晴天');
});

test('代码块原样保留（序号不能删代码里的行首数字）', () => {
	const src = '给你个例子：\n```js\n1. 这不是列表\nconst a = 1;\n```\n这样';
	const out = cleanOutbound(src);
	assert.ok(out.includes('1. 这不是列表'), '代码块里的行首数字被误删了');
	assert.ok(out.includes('const a = 1;'));
});

test('flatten 模式压平换行，同时保留代码块', () => {
	const out = cleanOutbound('第一行\n第二行\n```js\nconst a = 1;\nconst b = 2;\n```', { flatten: true });
	assert.ok(out.startsWith('第一行 第二行'), out);
	assert.ok(out.includes('const a = 1;\nconst b = 2;'), '代码块内换行被压平了');
});

test('空输入安全', () => {
	assert.equal(cleanOutbound(''), '');
	assert.equal(cleanOutbound(undefined), '');
	assert.equal(cleanOutbound(null), '');
});

test('「看不了图」识别', () => {
	const yes = ['我看不了这张图片', '图片看不了', '我看不到图', '没法查看图片', '我暂时看不了图'];
	for (const s of yes) assert.equal(isCantSeeImage(s), true, s);
	const no = ['这张图挺有意思的', '我看到了，是只猫', '看不了就别看了', '代码写完了'];
	for (const s of no) assert.equal(isCantSeeImage(s), false, s);
});

test('媒体占位切分', () => {
	assert.deepEqual(splitMediaText('[图片:C:\\a\\b.jpg]'), { pureMedia: true, rest: '' });
	assert.deepEqual(splitMediaText('[图片:C:\\a\\b.jpg] 好看吗'), { pureMedia: false, rest: '好看吗' });
	assert.deepEqual(splitMediaText('纯文字'), { pureMedia: false, rest: '纯文字' });
	assert.equal(splitMediaText('[表情]').pureMedia, true);
});

test('共享记忆读写与注入', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'qqh-mem-'));
	const old = process.env.DSH_HOME;
	process.env.DSH_HOME = dir;
	try {
		const mem = await import('../lib/memory.mjs');
		assert.equal(mem.renderMemory(), '');
		assert.equal(mem.saveMemory('称呼', '小d').ok, true);
		assert.equal(mem.saveMemory('称呼', '小D').ok, true, '同 key 覆盖应成功');
		assert.equal(mem.saveMemory('', 'x').ok, false);

		const text = mem.renderMemory();
		assert.ok(text.includes('小D'));
		assert.ok(text.includes('共享记忆'));
		assert.equal(text.includes('\n- 称呼：小D\n'), true);
		assert.equal(mem.readMemory().entries['称呼'].value, '小D');

		mem.forgetMemory('称呼');
		assert.equal(mem.renderMemory(), '');
	} finally {
		process.env.DSH_HOME = old;
		rmSync(dir, { recursive: true, force: true });
	}
});

test('媒体每日限频', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'qqh-gate-'));
	const old = process.env.DSH_HOME;
	process.env.DSH_HOME = dir;
	try {
		const gate = await import('../lib/media-gate.mjs');
		assert.equal(gate.allowInboundMedia('group:1', 1), true);
		assert.equal(gate.allowInboundMedia('group:1', 1), false, '同一天第二次应被拦');
		assert.equal(gate.allowInboundMedia('group:2', 1), true, '不同群互不影响');
		assert.equal(gate.allowCantSeeReply('group:1', 1), true);
		assert.equal(gate.allowCantSeeReply('group:1', 1), false);
		gate.resetGate('group:1');
		assert.equal(gate.allowInboundMedia('group:1', 1), true);
	} finally {
		process.env.DSH_HOME = old;
		rmSync(dir, { recursive: true, force: true });
	}
});
