/**
 * ctx — keep the context small by fixed rules; pi's auto-compaction (settings.json) only steps in when those fail.
 *
 * 1. Cap on arrival: a tool output longer than the level's cap keeps its head and tail;
 *    the full text goes to ~/.cache/pi-ctx/<session>/<toolCallId>.txt (read: re-read the file instead).
 * 2. Elide old tool results in what is sent to the model (the stored session is untouched):
 *    results older than the last N turns become a one-line placeholder with tool, args and
 *    where the full text is. The cut moves in steps of N turns so the cached prompt prefix
 *    stays the same between steps.
 * 3. Show it: status line, and /ctx for the breakdown.
 *
 * /ctx                          breakdown: categories, largest items, what is elided
 * /ctx calm|medium|aggressive   fixed level · /ctx auto (by size) · /ctx off
 * /ctx prune                    apply the current level now (ignore the step)
 * Level is stored in ~/.config/pi/ctx.json. Pi's auto-compaction is on (settings.json,
 * reserveTokens 16384) and ctx.ts normally keeps the context far below that. Token numbers
 * per category are chars/4 estimates.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";

interface Level {
	keep: number; // last N turns (assistant messages) stay intact
	cap: number; // chars per new tool output
	minElide: number; // old results shorter than this stay
	dropThinking: boolean; // old thinking blocks
	dedupeReads: boolean; // earlier read of the same file+range
	trimAssistant: boolean; // long old assistant text → head + tail
}
const LEVELS: Record<string, Level> = {
	calm: { keep: 10, cap: 16_000, minElide: 500, dropThinking: false, dedupeReads: false, trimAssistant: false },
	medium: { keep: 6, cap: 8_000, minElide: 500, dropThinking: true, dedupeReads: true, trimAssistant: false },
	aggressive: { keep: 3, cap: 4_000, minElide: 200, dropThinking: true, dedupeReads: true, trimAssistant: true },
};
const CHOICES = ["auto", "calm", "medium", "aggressive", "off"];
// auto: level by the size of the conversation before elision (estimate)
const AUTO = [
	{ below: 64_000, level: "calm" },
	{ below: 128_000, level: "medium" },
	{ below: Infinity, level: "aggressive" },
];

const FILE = join(homedir(), ".config", "pi", "ctx.json");
const CACHE = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "pi-ctx");
const KEEP_DAYS = 14;

const tok = (chars: number) => Math.round(chars / 4);
const k = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1)}M` : n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);

function loadChoice(): string {
	try {
		const c = JSON.parse(readFileSync(FILE, "utf8")).level;
		return CHOICES.includes(c) ? c : "auto";
	} catch {
		return "auto";
	}
}

function textOf(content: any): string {
	if (typeof content === "string") return content;
	return (content ?? []).map((c: any) => (c.type === "text" ? c.text : c.type === "image" ? "[image]" : "")).join("\n");
}

/** Short, stable rendering of tool arguments for placeholders. */
function argsOf(args: any): string {
	if (!args) return "";
	const s = Object.entries(args)
		.map(([key, v]) => `${key}=${JSON.stringify(v)}`)
		.join(", ");
	return s.length > 160 ? `${s.slice(0, 160)}…` : s;
}

/** Head + tail of text, cut at line ends where possible. */
function headTail(text: string, max: number): { head: string; tail: string; cut: number } {
	const half = Math.floor(max / 2);
	let h = text.lastIndexOf("\n", half);
	if (h < half / 2) h = half;
	let t = text.indexOf("\n", text.length - half);
	if (t < 0 || t > text.length - half / 2) t = text.length - half;
	return { head: text.slice(0, h), tail: text.slice(t), cut: t - h };
}

/** Path where the full output was saved: ours, or bash's own "Full output: …". */
function savedPath(text: string): string | undefined {
	return text.match(/full output: ([^\s\])]+)/i)?.[1];
}

export default function ctxExt(pi: ExtensionAPI) {
	let choice = loadChoice();
	let level = choice === "off" ? "off" : choice === "auto" ? "calm" : choice; // effective level
	let forced = 0; // /ctx prune: elide up to this many turns regardless of the step
	let capped = 0; // outputs capped on arrival this session
	let last: { raw: any[]; sent: any[]; elided: { what: string; chars: number }[] } | undefined;

	const dir = (ctx: ExtensionContext) => join(CACHE, ctx.sessionManager.getSessionId() || "nosession");
	const save = (ctx: ExtensionContext, id: string, text: string) => {
		const d = dir(ctx);
		const file = join(d, `${id.replace(/[^\w.-]/g, "_")}.txt`);
		if (!existsSync(file)) {
			mkdirSync(d, { recursive: true });
			writeFileSync(file, text);
		}
		return file;
	};

	function sizes(messages: any[], ctx: ExtensionContext) {
		const cat: Record<string, number> = { sys: ctx.getSystemPrompt().length, user: 0, asst: 0, thinking: 0, tools: 0 };
		const byTool: Record<string, number> = {};
		const items: { what: string; chars: number }[] = [];
		messages.forEach((m, i) => {
			if (m.role === "toolResult") {
				const n = textOf(m.content).length;
				cat.tools += n;
				byTool[m.toolName] = (byTool[m.toolName] ?? 0) + n;
				items.push({ what: `#${i} ${m.toolName} result`, chars: n });
			} else if (m.role === "assistant") {
				let n = 0;
				for (const c of m.content ?? []) {
					if (c.type === "thinking") cat.thinking += (c.thinking ?? "").length;
					else n += c.type === "text" ? c.text.length : JSON.stringify(c.arguments ?? {}).length;
				}
				cat.asst += n;
				items.push({ what: `#${i} assistant`, chars: n });
			} else {
				const n = textOf(m.content ?? m.output ?? "").length;
				cat.user += n;
				items.push({ what: `#${i} ${m.role}`, chars: n });
			}
		});
		return { cat, byTool, items };
	}

	function status(ctx: ExtensionContext) {
		if (!ctx.hasUI) return;
		// pi's footer already shows the total; this adds the level and the split
		let text = `ctx:${choice === "auto" ? `auto:${level}` : level}`;
		if (last) {
			const { cat } = sizes(last.sent, ctx);
			text += ` · tools ${k(tok(cat.tools))} user ${k(tok(cat.user))} asst ${k(tok(cat.asst + cat.thinking))} sys ${k(tok(cat.sys))}`;
			if (last.elided.length) text += ` · ${last.elided.length} elided`;
		}
		ctx.ui.setStatus("ctx", ctx.ui.theme.fg("dim", text));
	}

	pi.on("session_start", async (_e, ctx) => {
		choice = loadChoice();
		capped = 0;
		last = undefined;
		const saved = ctx.sessionManager
			.getBranch()
			.filter((e: any) => e.type === "custom" && e.customType === "ctx-prune")
			.pop() as { data?: { forced?: number } } | undefined;
		forced = saved?.data?.forced ?? 0;
		// drop cache dirs of old sessions
		try {
			for (const d of readdirSync(CACHE)) {
				const p = join(CACHE, d);
				if (Date.now() - statSync(p).mtimeMs > KEEP_DAYS * 86_400_000) rmSync(p, { recursive: true, force: true });
			}
		} catch {}
		status(ctx);
	});

	// 1. cap on arrival (changes what is stored, so the session stays small too)
	pi.on("tool_result", async (event, ctx) => {
		if (level === "off") return undefined;
		const L = LEVELS[level];
		const text = textOf((event.content ?? []).filter((c: any) => c.type === "text"));
		if (text.length <= L.cap) return undefined;
		const { head, tail, cut } = headTail(text, L.cap);
		let note: string;
		if (event.toolName === "read" && (event.input as any)?.path) {
			const from = Number((event.input as any).offset ?? 1);
			const a = from + head.split("\n").length;
			const b = a + (text.slice(head.length, text.length - tail.length).match(/\n/g)?.length ?? 1) - 1;
			note = `[ctx: ${k(cut)} chars elided, about lines ${a}-${b}; read ${(event.input as any).path} with offset/limit for them]`;
		} else {
			note = `[ctx: ${k(cut)} chars elided; full output: ${save(ctx, event.toolCallId, text)}]`;
		}
		capped++;
		const images = (event.content ?? []).filter((c: any) => c.type !== "text");
		return { content: [...images, { type: "text", text: `${head}\n${note}\n${tail}` }] };
	});

	// 2. elide old material in the request (view only; event.messages is a copy)
	pi.on("context", async (event, ctx) => {
		const raw = event.messages as any[];
		if (choice === "auto") {
			const est = tok(raw.reduce((n, m) => n + JSON.stringify(m.content ?? "").length, 0) + ctx.getSystemPrompt().length);
			level = AUTO.find((a) => est < a.below)!.level;
		} else level = choice;
		if (level === "off") {
			last = { raw, sent: raw, elided: [] };
			return undefined;
		}
		const L = LEVELS[level];
		const asst = raw.map((m, i) => (m.role === "assistant" ? i : -1)).filter((i) => i >= 0);
		// whole steps of `keep` turns, so the prefix only changes once per step
		const turns = Math.max(Math.floor((asst.length - L.keep) / L.keep) * L.keep, Math.min(forced, asst.length - L.keep), 0);
		const boundary = turns > 0 ? asst[turns] : 0;
		const lastUser = raw.map((m) => m.role).lastIndexOf("user");
		const calls = new Map<string, any>();
		for (const m of raw) if (m.role === "assistant") for (const c of m.content ?? []) if (c.type === "toolCall") calls.set(c.id, c);

		const elided: { what: string; chars: number }[] = [];
		let changed = false;
		const sent = raw.map((m, i) => {
			if (m.role === "toolResult") {
				const text = textOf(m.content);
				const call = calls.get(m.toolCallId);
				const sig = `${m.toolName}(${argsOf(call?.arguments)})`;
				if (i < boundary && text.length >= L.minElide) {
					const where =
						m.toolName === "read" ? "re-read the file if needed" : `full output: ${savedPath(text) ?? save(ctx, m.toolCallId, text)}`;
					elided.push({ what: `#${i} ${sig}`, chars: text.length });
					changed = true;
					return { ...m, content: [{ type: "text", text: `[ctx: old result of ${sig}, ${k(text.length)} chars elided; ${where}]` }] };
				}
				if (L.dedupeReads && i >= boundary && m.toolName === "read" && !m.isError && call) {
					const key = JSON.stringify(call.arguments);
					const later = raw.some(
						(n, j) => j > i && n.role === "toolResult" && n.toolName === "read" && !n.isError && JSON.stringify(calls.get(n.toolCallId)?.arguments) === key,
					);
					if (later && text.length >= L.minElide) {
						elided.push({ what: `#${i} ${sig} (superseded)`, chars: text.length });
						changed = true;
						return { ...m, content: [{ type: "text", text: `[ctx: superseded by a later ${sig}]` }] };
					}
				}
				return m;
			}
			if (m.role === "assistant" && i < boundary) {
				let content = m.content ?? [];
				if (L.dropThinking && i < lastUser && content.some((c: any) => c.type === "thinking") && content.some((c: any) => c.type !== "thinking")) {
					const n = content.filter((c: any) => c.type === "thinking").reduce((s: number, c: any) => s + (c.thinking ?? "").length, 0);
					content = content.filter((c: any) => c.type !== "thinking");
					elided.push({ what: `#${i} thinking`, chars: n });
				}
				if (L.trimAssistant) {
					content = content.map((c: any) => {
						if (c.type !== "text" || c.text.length <= 2_000) return c;
						const { head, tail, cut } = headTail(c.text, 1_600);
						elided.push({ what: `#${i} assistant text`, chars: cut });
						return { ...c, text: `${head}\n[ctx: ${k(cut)} chars of an old reply elided]\n${tail}` };
					});
				}
				if (content !== m.content) {
					changed = true;
					return { ...m, content };
				}
			}
			return m;
		});
		last = { raw, sent, elided };
		return changed ? { messages: sent } : undefined;
	});

	pi.on("turn_end", async (_e, ctx) => status(ctx));
	pi.on("agent_settled", async (_e, ctx) => status(ctx));

	pi.registerCommand("ctx", {
		description: "Context breakdown · /ctx calm|medium|aggressive|auto|off · /ctx prune",
		getArgumentCompletions: (prefix: string) =>
			[...CHOICES, "prune"].filter((v) => v.startsWith(prefix)).map((v) => ({ value: v, label: v })),
		handler: async (args, ctx) => {
			const arg = (args ?? "").trim();
			if (CHOICES.includes(arg)) {
				choice = arg;
				if (arg !== "auto") level = arg;
				writeFileSync(FILE, `${JSON.stringify({ level: arg })}\n`);
				status(ctx);
				return ctx.ui.notify(`ctx: ${arg}${arg === "auto" ? " (calm <64k, medium <128k, aggressive above)" : ""}`, "info");
			}
			if (arg === "prune") {
				if (level === "off") return ctx.ui.notify("ctx is off: /ctx calm|medium|aggressive first", "warning");
				forced = (last?.raw ?? []).filter((m) => m.role === "assistant").length;
				pi.appendEntry("ctx-prune", { forced });
				return ctx.ui.notify(`ctx: everything older than the last ${LEVELS[level].keep} turns is elided from the next request`, "info");
			}
			if (arg) return ctx.ui.notify("Usage: /ctx [calm|medium|aggressive|auto|off|prune]", "error");

			const used = ctx.getContextUsage()?.tokens;
			const lines = [
				`context ${used != null ? k(used) : "?"} tokens (last request)${ctx.model?.contextWindow ? ` of ${k(ctx.model.contextWindow)}` : ""} · level ${choice === "auto" ? `auto → ${level}` : level}`,
			];
			if (!last) {
				lines.push("No request yet in this session.");
				return ctx.ui.notify(lines.join("\n"), "info");
			}
			const { cat, byTool, items } = sizes(last.sent, ctx);
			lines.push(
				"estimate (chars/4), as sent:",
				`  system ${k(tok(cat.sys))} · user ${k(tok(cat.user))} · assistant ${k(tok(cat.asst))} · thinking ${k(tok(cat.thinking))} · tool results ${k(tok(cat.tools))}`,
			);
			const tools = Object.entries(byTool).sort((a, b) => b[1] - a[1]);
			if (tools.length) lines.push(`  tool results: ${tools.map(([t, n]) => `${t} ${k(tok(n))}`).join(" · ")}`);
			lines.push("largest items:");
			for (const it of items.sort((a, b) => b.chars - a.chars).slice(0, 10)) lines.push(`  ${k(tok(it.chars)).padStart(5)}  ${it.what}`);
			const saved = last.elided.reduce((n, e) => n + e.chars, 0);
			lines.push(`elided now: ${last.elided.length} items, ~${k(tok(saved))} tokens · capped on arrival this session: ${capped}`);
			for (const e of last.elided.slice(-8)) lines.push(`  ${k(tok(e.chars)).padStart(5)}  ${e.what}`);
			ctx.ui.notify(lines.join("\n"), "info");
		},
	});
}
