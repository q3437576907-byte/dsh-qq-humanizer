import { openSync, readSync, closeSync, writeFileSync } from 'node:fs';

const [, , asarPath, needle, outSuffix] = process.argv;
const fd = openSync(asarPath, 'r');
const head = Buffer.alloc(16);
readSync(fd, head, 0, 16, 0);
const headerSize = head.readUInt32LE(4);
const jsonSize = head.readUInt32LE(12);
const baseOffset = 8 + headerSize;
const jsonBuf = Buffer.alloc(jsonSize);
readSync(fd, jsonBuf, 0, jsonSize, 16);
const header = JSON.parse(jsonBuf.toString('utf8'));

const hits = [];
function walk(node, prefix) {
	for (const [name, value] of Object.entries(node.files ?? {})) {
		const p = prefix === '' ? name : prefix + '/' + name;
		if (value.files) walk(value, p);
		else if (p.includes(needle)) hits.push({ path: p, size: value.size, offset: Number(value.offset) });
	}
}
walk(header, '');
for (const hit of hits) {
	const buf = Buffer.alloc(hit.size);
	readSync(fd, buf, 0, hit.size, baseOffset + hit.offset);
	writeFileSync((outSuffix || 'out') + '-' + hit.path.split('/').pop(), buf);
	console.log('extracted:', hit.path, hit.size, 'bytes');
}
closeSync(fd);
