# dsh-qq-humanizer

A small runtime patch layer for [`dsh-onebot-qq`](https://www.npmjs.com/package/dsh-onebot-qq), the OneBot/QQ bridge for [DeepSeek Harness](https://github.com/deepseek-ai). It fixes seven practical problems that show up when an LLM speaks in QQ groups: `1. 2. 3.` list prefixes, line breaks, leaked thinking blocks, per-session amnesia, repeated "I can't see images", and sticker messages dragging the persona off course.

The patch is non-invasive: it does **not** rewrite or replace upstream files. It copies a hook next to the plugin and wraps two message choke points at runtime.

It is written for self-hosted DeepSeek Harness users who run the QQ bridge and want model replies to read like chat messages instead of formatted documents.

**Status:** early public release (v1.0.0), MIT licensed, 25 tests. The project is small and new; feedback and compatible-setup reports are welcome.

详细中文说明：[安装说明.md](安装说明.md)

## What it does

| # | Problem | Fix | Where |
|---|---------|-----|-------|
| 1 | Replies start with `1.` `2.` or `-` | Strip leading list/heading markers, never inside code blocks or decimals like `3.5` | `lib/clean.mjs` |
| 2 | Replies arrive with line breaks | Disable the text-to-image card path so long replies use the plain-text `flattenForQQ()` path | `lib/patch.mjs` |
| 3 | Prompt rules are ignored | 8 hard QQ rules injected into each QQ agent's system prompt + outbound cleaning as a fallback | `lib/patch.mjs` |
| 4 | Thinking text leaks to the chat | Strip only explicitly marked blocks (```` ```thinking ````, `<thinking>`, `思考过程：`) | `lib/clean.mjs` |
| 5 | Memory does not carry across sessions | One shared JSON file for the workspace, injected every turn, plus `mem_save` / `mem_get` tools | `lib/memory.mjs` |
| 6 | Model keeps saying it cannot see an image | Daily quota for pure-image messages and for "can't see" replies, per chat | `lib/media-gate.mjs` |
| 7 | Stickers derail the persona | A short hint after media messages + persona rule; the model is told it is a social action, not roleplay material | `lib/patch.mjs` |

Also on purpose **not** done: no deleting normal sentences like "首先…" or "让我想想", no patching upstream files, no image download, no external vision API, no network calls.

## How it works

1. `inject.mjs` backs up `dsh-onebot-qq/lib/index.js`, copies `lib/*.mjs` into `dsh-onebot-qq/lib/qq-humanizer/`, and inserts a marked hook block in the upstream plugin's `apply()`.
2. The hook wraps `OutboundPipeline.prototype.sendToChat` and `ChatBridge.prototype.dispatchFollowup` — the single outbound and inbound text choke points.
3. Any exception inside a wrapper falls back to the original method, so a bug cannot drop a message. Wrapping is idempotent. If an upstream method is renamed, the hook logs a warning and no-ops instead of crashing.
4. `node inject.mjs --uninstall` removes the inserted block and copied files.

Why a hook instead of a standalone Cordis plugin: DSH resolves a plugin's own imports through Node, so an external entry importing `bridge.js` fails to resolve `@deepseek-ai/dsh-llm` and silently does nothing. Running inside `dsh-onebot-qq`'s own module graph avoids that.

## Safety and reversibility

- `inject.mjs` backs up upstream `index.js` before modifying it and inserts only a marked hook block; no other upstream files are rewritten.
- `node inject.mjs --uninstall` removes the inserted block and copied files.
- Wrappers fail open: an exception in a wrapper falls back to the original method, so a patch bug cannot drop a message.
- No network calls, no image download, no external vision API; the diagnostic log stays local at `~/.dsh/qq-humanizer-diag.log`.
- The patch runs inside `dsh-onebot-qq`'s own module graph and shares DSH's local permissions; review the diff before injecting.

## Requirements

- DeepSeek Harness Desktop with `dsh-onebot-qq` installed under a profile (default `desktop`)
- Node.js 20+ (ESM; tests use the built-in `node:test` runner)
- Optional: `DSH_HOME` env var if your DSH home is not `~/.dsh`; `--profile <name>` for a non-default profile

## Install

```powershell
git clone https://github.com/q3437576907-byte/dsh-qq-humanizer.git
cd dsh-qq-humanizer
node inject.mjs --dry-run   # preview changes
node inject.mjs             # inject
```

Then fully quit and restart DeepSeek Harness (tray exit, not a page refresh). Check the diagnosis log:

```powershell
Get-Content "$env:USERPROFILE\.dsh\qq-humanizer-diag.log" -Tail 12
```

The last line should say `install() 完成`.

### Verify

Send in QQ:

```
1. 你好
2. 在吗
```

You should receive a single line without list markers, e.g. `你好 在吗`.

## Configuration

There is no settings UI. Edit `DEFAULTS` at the top of `lib/patch.mjs` and restart DSH:

```js
export const DEFAULTS = {
  disableCard: true,            // turn long replies into plain text (false keeps the text-image card)
  pureMediaDailyLimit: 1,       // pure media messages that reach the model per day (0 = none)
  cantSeeDailyLimit: 1,         // "can't see image" replies per day (0 = silent)
  cantSeeText: '（图我这边看不了哈…）',
  memoryLimit: 40,              // max shared-memory entries injected
  enableMemoryTools: true,      // mem_save / mem_get
  enablePersona: true,          // QQ hard-rule prompt section
  mediaHint: '（提示：上面的图片/表情…）',
};
```

The diagnosis log lives at `~/.dsh/qq-humanizer-diag.log`. Shared memory and gate state live under `~/.dsh/sessions/` as plain JSON.

## Tests

```powershell
node --test test/humanizer.test.mjs test/patch.test.mjs
```

25 unit/behavior tests cover prefix stripping, thinking stripping, code-block safety, flattening, media gating, shared memory, persona injection, idempotency and fallback on error. The tests use fake `OutboundPipeline` / `ChatBridge` classes, so no DSH installation is required to run them.

Diagnostics (optional): `test/smoke.mjs` checks whether `dsh-onebot-qq` is found in your profile.

## Compatibility and limitations

- Tested with DSH Desktop and the `dsh-onebot-qq` release installed at the time of writing. Upstream method renames require updating `lib/patch.mjs`.
- Only affects QQ sessions; Web sessions are untouched.
- `disableCard = true` trades the pretty text-image card for plain text.
- Pure-media gating allows the first image per chat per day through to the model; it does not block the first one.
- `install.mjs` / `install.ps1` from earlier experiments are removed: that standalone-plugin route does not work because of the import resolution described above.

## Contributing

Issues and pull requests are welcome. Please keep changes small, preserve the fail-open wrapper behaviour, and run `npm test` (the same `node --test` command as above) before opening a PR. When reporting compatibility, include the `dsh-onebot-qq` version you tested with.

## License

MIT. See [LICENSE](LICENSE).

Not affiliated with Tencent/QQ or DeepSeek. `dsh-onebot-qq` is a separate project; this repository only provides a compatibility hook.
