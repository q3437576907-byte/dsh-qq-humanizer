/**
 * 读 dsh session（zstd jsonl），打印最后的 assistant 文本。
 * 用法: node peek-session.mjs <file> [条数]
 */
import { readFileSync } from 'node:fs';
import { zstdDecompressSync } from 'node:zlib';

const [, , file, nArg] = process.argv;
const limit = Number(nArg ?? 8);
const raw = zstdDecompressSync(readFileSync(file)).toString('utf8');

const lines = raw.split('\n').filter((l) => l.trim() !== '');
const events = [];
for (const line of lines) {
	try {
		events.push(JSON.parse(line));
	} catch {
		/* 跳过坏行 */
	}
}

const texts = [];
for (const ev of events) {
	if (ev?.type !== 'assistant/message') continue;
	const content = ev?.data?.message?.content ?? [];
	for (const block of content) {
		if (block?.type === 'text' && block.text) texts.push({ kind: 'text', text: block.text });
		else if (block?.type === 'reasoning' || block?.type === 'thinking') texts.push({ kind: block.type, text: block.text ?? '' });
	}
}

console.log('总事件:', events.length, '| assistant 文本块:', texts.length);
for (const t of texts.slice(-limit)) {
	console.log('\n─────', t.kind, '─────');
	console.log(t.text.slice(0, 1200));
}
