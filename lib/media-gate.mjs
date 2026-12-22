/**
 * media-gate.mjs —— 图片/表情「一天只说一次」（问题 6）
 *
 * 分两层：
 *   1. 入站门控：纯媒体消息当天首次照常进模型（能看图就看），之后直接静默丢弃；
 *   2. 出站兜底：模型在正文里抱怨「看不了图」时，当天只放行一次，之后整条丢弃。
 *
 * 状态按 chatId + 本地自然日记录（不用 UTC，避免早上 8 点才重置）。
 */
import { mkdirSync, readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { memoryFile } from './memory.mjs';

/** 本地自然日 YYYY-MM-DD。 */
export function localDay(now = new Date()) {
	const y = now.getFullYear();
	const m = String(now.getMonth() + 1).padStart(2, '0');
	const d = String(now.getDate()).padStart(2, '0');
	return `${y}-${m}-${d}`;
}

function stateFile() {
	// 落在共享记忆旁边，不额外引入目录
	return memoryFile().replace(/qq-shared-memory\.json$/, 'qq-media-gate.json');
}

function emptyState() {
	return { version: 1, chats: {} };
}

function readState() {
	const file = stateFile();
	try {
		if (!existsSync(file)) return emptyState();
		const data = JSON.parse(readFileSync(file, 'utf8'));
		if (data === null || typeof data !== 'object' || typeof data.chats !== 'object') return emptyState();
		return { version: 1, chats: data.chats ?? {} };
	} catch {
		return emptyState();
	}
}

function writeState(state) {
	const file = stateFile();
	mkdirSync(dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
	try {
		renameSync(tmp, file);
	} catch {
		writeFileSync(file, JSON.stringify(state, null, 2), 'utf8');
	}
}

function bucket(state, chatId, day) {
	const row = state.chats[chatId];
	if (row === undefined || row.day !== day) return { day, inbound: 0, complaint: 0 };
	return { day: row.day, inbound: Number(row.inbound) || 0, complaint: Number(row.complaint) || 0 };
}

/**
 * 入站：这条纯媒体消息要不要放进模型？
 * @param {string} chatId
 * @param {number} dailyLimit 每天允许进模型的纯媒体条数（0 = 全部丢弃）
 * @returns {boolean}
 */
export function allowInboundMedia(chatId, dailyLimit = 1) {
	if (dailyLimit <= 0) return false;
	const day = localDay();
	const state = readState();
	const row = bucket(state, chatId, day);
	if (row.inbound >= dailyLimit) return false;
	row.inbound += 1;
	state.chats[chatId] = row;
	writeState(state);
	return true;
}

/**
 * 出站：这条「看不了图」的抱怨要不要发？
 * @param {string} chatId
 * @param {number} dailyLimit
 * @returns {boolean}
 */
export function allowCantSeeReply(chatId, dailyLimit = 1) {
	if (dailyLimit <= 0) return false;
	const day = localDay();
	const state = readState();
	const row = bucket(state, chatId, day);
	if (row.complaint >= dailyLimit) return false;
	row.complaint += 1;
	state.chats[chatId] = row;
	writeState(state);
	return true;
}

/** 调试用：清掉某个会话的当天状态。 */
export function resetGate(chatId) {
	const state = readState();
	delete state.chats[chatId];
	writeState(state);
}
