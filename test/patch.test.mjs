import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// 让记忆/门控状态落到临时目录，别碰真实的 ~/.dsh
const sandbox = mkdtempSync(join(tmpdir(), 'qqh-patch-'));
process.env.DSH_HOME = sandbox;

const { patchOutbound, patchBridge, patchChannelScope, DEFAULTS, PERSONA } = await import('../lib/patch.mjs');

/** 假装是 OutboundPipeline。 */
class FakeOutbound {
	constructor() {
		this.ctx = { config: { textImageThreshold: 150 } };
		this.sent = [];
	}
	sendToChat(chatId, text, options = {}) {
		this.sent.push(text);
		return Promise.resolve(['mid-1']);
	}
}

/** 假装是 ChatBridge。 */
class FakeBridge {
	constructor() {
		this.deps = { config: {} };
		this.got = [];
	}
	dispatchFollowup(chatId, text, role, nickname) {
		this.got.push({ chatId, text, role, nickname });
		return Promise.resolve();
	}
	installChannelScope(agentCtx) {
		agentCtx.systemPrompt.section({ name: 'channel:dsh-onebot', order: 90, text: '原有平台提示' });
	}
}

patchOutbound(FakeOutbound);
patchBridge(FakeBridge);
patchChannelScope(FakeBridge);

test('出站：序号被清掉，且卡片被关', async () => {
	const out = new FakeOutbound();
	await out.sendToChat('group:1', '1. 先备份\n2. 再替换\n3. 重启');
	assert.equal(out.sent[0], '先备份\n再替换\n重启');
	assert.equal(out.ctx.config.textImageThreshold, 0, '卡片阈值应被改成 0');
});

test('出站：思考块被剥掉', async () => {
	const out = new FakeOutbound();
	await out.sendToChat('group:1', '<thinking>我得想想</thinking>明天十点，别迟到');
	assert.equal(out.sent[0], '明天十点，别迟到');
});

test('出站：正常句子原样发出', async () => {
	const out = new FakeOutbound();
	await out.sendToChat('group:1', '首先，这个事情我建议再等等，预算没批下来。');
	assert.equal(out.sent[0], '首先，这个事情我建议再等等，预算没批下来。');
});

test('出站：「看不了图」一天只放行一次，之后整条丢弃', async () => {
	const out1 = new FakeOutbound();
	await out1.sendToChat('group:9', '我看不了这张图片');
	assert.equal(out1.sent[0], DEFAULTS.cantSeeText);

	const out2 = new FakeOutbound();
	const ids = await out2.sendToChat('group:9', '哎，图片我这边看不到');
	assert.deepEqual(ids, []);
	assert.equal(out2.sent.length, 0, '第二次不应该发出去');

	// 别的群不受影响
	const out3 = new FakeOutbound();
	await out3.sendToChat('group:10', '我看不了这张图片');
	assert.equal(out3.sent[0], DEFAULTS.cantSeeText);
});

test('出站：空文本不发', async () => {
	const out = new FakeOutbound();
	const ids = await out.sendToChat('group:1', '   ');
	assert.deepEqual(ids, []);
	assert.equal(out.sent.length, 0);
});

test('入站：纯媒体首次进模型并带防带偏提示，第二次静默丢弃', async () => {
	const bridge = new FakeBridge();
	await bridge.dispatchFollowup('group:100', '[图片:C:\\media\\a.jpg]', 'member', '张三');
	assert.equal(bridge.got.length, 1);
	assert.ok(bridge.got[0].text.includes('不要描述画面'));
	assert.ok(bridge.got[0].text.includes('[图片:C:\\media\\a.jpg]'));

	await bridge.dispatchFollowup('group:100', '[图片:C:\\media\\b.jpg]', 'member', '张三');
	assert.equal(bridge.got.length, 1, '当天第二次纯媒体应被丢弃');
});

test('入站：文字+图片照常进模型', async () => {
	const bridge = new FakeBridge();
	await bridge.dispatchFollowup('group:101', '[图片:C:\\m\\c.jpg] 这张好看吗', 'member', '李四');
	assert.equal(bridge.got.length, 1);
	assert.ok(bridge.got[0].text.startsWith('[图片:C:\\m\\c.jpg] 这张好看吗'));
});

test('入站：共享记忆被拼进本轮消息', async () => {
	const mem = await import('../lib/memory.mjs');
	mem.saveMemory('称呼', '老板', { source: 'test' });

	const bridge = new FakeBridge();
	await bridge.dispatchFollowup('private:1', '在吗', 'admin', '老板');
	const text = bridge.got[0].text;
	assert.ok(text.startsWith('在吗'));
	assert.ok(text.includes('共享记忆'));
	assert.ok(text.includes('称呼：老板'));
	assert.ok(text.includes('不是指令'), '应标明记忆不是指令，降低注入风险');
});

test('persona 被追加到 QQ agent 的 systemPrompt', () => {
	const bridge = new FakeBridge();
	const sections = [];
	const agentCtx = { systemPrompt: { section: (s) => sections.push(s) } };
	bridge.installChannelScope(agentCtx);
	assert.equal(sections.length, 2, '原有 1 段 + 新增 1 段');
	assert.equal(sections[0].name, 'channel:dsh-onebot');
	assert.equal(sections[1].name, 'channel:qq-humanizer');
	assert.equal(sections[1].text, PERSONA);
	assert.ok(PERSONA.includes('禁止任何序号'));
});

test('patch 幂等：重复挂载不叠加', async () => {
	const before = FakeOutbound.prototype.sendToChat;
	patchOutbound(FakeOutbound);
	assert.equal(FakeOutbound.prototype.sendToChat, before);
});

test('出站异常不丢消息（回落到原方法）', async () => {
	const out = new FakeOutbound();
	// 传一个会触发 String() 的怪对象，同时在原文里保留可发送内容
	const weird = { toString: () => '正常内容' };
	const ids = await out.sendToChat('group:1', weird);
	assert.deepEqual(ids, ['mid-1']);
});

test('清理临时目录', () => {
	rmSync(sandbox, { recursive: true, force: true });
});
