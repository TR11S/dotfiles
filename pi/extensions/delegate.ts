/**
 * delegate — run a role as a separate `pi` process and return only its final answer.
 * Keeps noisy work (web pages, big file surveys) out of the calling context.
 *
 *   delegate({ role: "web", task: "..." })
 *   delegate({ tasks: [{ role: "web", task: "..." }, ...] })   // parallel, max 4 at once
 *
 * Child usage is added to this session's cost (footer, /session).
 * Inactive by default: list `delegate` in a role's tools to offer it.
 * A worker role's `model` and `thinking` frontmatter apply to its child run (via --role).
 * Each task has a timeout; child sessions are kept for inspection in ~/.cache/pi-delegate/<run>/
 * (pruned after 14 days). The worker list is re-read before every prompt.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { loadRole, roleNames } from "./roles.ts";

const MAX_PARALLEL = 4;
const MAX_TASKS = 8;
const MAX_CHARS = 20_000; // per child answer
const MAX_DEPTH = 2; // a delegated role may delegate once more
const TIMEOUT_MS = 5 * 60_000; // per task
const KEEP_DAYS = 14;
const RUNS = join(process.env.XDG_CACHE_HOME || join(homedir(), ".cache"), "pi-delegate");
let runCount = 0;
const depth = Number(process.env.PI_DELEGATE_DEPTH ?? 0);

interface Result {
	role: string;
	text: string;
	error?: string;
	usage: any;
	provider?: string;
	model?: string;
}

function piCommand(args: string[]): [string, string[]] {
	const script = process.argv[1];
	if (script && existsSync(script)) return [process.execPath, [script, ...args]];
	return ["pi", args];
}

function addUsage(sum: any, u: any) {
	for (const k of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"]) sum[k] += u?.[k] ?? 0;
	for (const k of ["input", "output", "cacheRead", "cacheWrite", "total"]) sum.cost[k] += u?.cost?.[k] ?? 0;
}

function runRole(role: string, task: string, cwd: string, signal?: AbortSignal): Promise<Result> {
	const usage = {
		input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
	};
	const result: Result = { role, text: "", usage };
	if (!loadRole(role)) {
		return Promise.resolve({ ...result, error: `unknown role "${role}" (roles: ${roleNames().join(", ")})` });
	}
	const stamp = new Date().toLocaleString("sv-SE").replace(/[: ]/g, "-");
	const dir = join(RUNS, `${stamp}-${process.pid}-${++runCount}-${role}`);
	mkdirSync(dir, { recursive: true });
	const [cmd, args] = piCommand(["--mode", "json", "-p", "--session-dir", dir, "--role", role, `Task: ${task}`]);
	return new Promise((resolve) => {
		const child = spawn(cmd, args, {
			cwd,
			env: { ...process.env, PI_DELEGATE_DEPTH: String(depth + 1) },
			stdio: ["ignore", "pipe", "pipe"],
		});
		let buf = "";
		let stderr = "";
		const onLine = (line: string) => {
			let ev: any;
			try {
				ev = JSON.parse(line);
			} catch {
				return;
			}
			if (ev.type !== "message_end" || ev.message?.role !== "assistant") return;
			const m = ev.message;
			addUsage(usage, m.usage);
			result.provider = m.provider;
			result.model = m.model;
			const text = (m.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join("\n").trim();
			if (text) result.text = text; // last non-empty assistant text is the answer
			if (m.stopReason === "error") result.error = m.errorMessage ?? "model error";
		};
		child.stdout.on("data", (d) => {
			buf += d;
			let i: number;
			while ((i = buf.indexOf("\n")) >= 0) {
				onLine(buf.slice(0, i));
				buf = buf.slice(i + 1);
			}
		});
		child.stderr.on("data", (d) => (stderr = (stderr + d).slice(-2000)));
		const abort = () => {
			child.kill("SIGTERM");
			setTimeout(() => child.exitCode === null && child.kill("SIGKILL"), 5000).unref();
		};
		let timedOut = false;
		const timer = setTimeout(() => {
			timedOut = true;
			abort();
		}, TIMEOUT_MS);
		signal?.addEventListener("abort", abort, { once: true });
		child.on("close", (code) => {
			clearTimeout(timer);
			signal?.removeEventListener("abort", abort);
			if (buf.trim()) onLine(buf);
			if (timedOut) result.error = `timed out after ${TIMEOUT_MS / 60_000} min (partial answer below, if any)`;
			else if (signal?.aborted) result.error = "aborted";
			else if (code !== 0 && !result.text) result.error = `exit ${code}: ${stderr.trim() || "no output"}`;
			else if (!result.text && !result.error) result.error = "no answer";
			if (result.text.length > MAX_CHARS) {
				result.text = `${result.text.slice(0, MAX_CHARS)}\n…[truncated ${result.text.length - MAX_CHARS} chars]`;
			}
			if (result.error) result.error += ` · transcript: ${dir}`;
			resolve(result);
		});
		child.on("error", (e) => {
			clearTimeout(timer);
			resolve({ ...result, error: `${e} · transcript: ${dir}` });
		});
	});
}

async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
	const out: R[] = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			out[i] = await fn(items[i]);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return out;
}

function workerList(): string {
	return roleNames()
		.map((n) => loadRole(n))
		.filter((r) => r?.delegate)
		.map((r) => `- ${r!.name}: ${r!.description}`)
		.join("\n");
}

function pruneRuns() {
	try {
		for (const d of readdirSync(RUNS)) {
			const p = join(RUNS, d);
			if (Date.now() - statSync(p).mtimeMs > KEEP_DAYS * 86_400_000) rmSync(p, { recursive: true, force: true });
		}
	} catch {}
}

export default function delegate(pi: ExtensionAPI) {
	if (depth === 0) pruneRuns();
	let workers = workerList();

	const Task = Type.Object({
		role: Type.String({ description: "Role name" }),
		task: Type.String({ description: "Self-contained instructions: the worker has not seen this conversation" }),
	});

	const register = () => pi.registerTool({
		name: "delegate",
		label: "Delegate",
		description:
			"Send self-contained tasks to worker roles that run in their own context and return only their final answer. " +
			"Use `tasks` to run several in parallel.\nWorker roles:\n" +
			(workers || "(none: set `delegate: true` in a role file)"),
		parameters: Type.Object({
			role: Type.Optional(Type.String({ description: "Role for a single task" })),
			task: Type.Optional(Type.String({ description: "Single task" })),
			tasks: Type.Optional(Type.Array(Task, { description: `Parallel tasks (max ${MAX_TASKS})` })),
		}),
		defaultActive: false,
		async execute(_id, params, signal, onUpdate, ctx) {
			if (depth >= MAX_DEPTH) throw new Error("delegate: maximum nesting depth reached; do the task yourself");
			const jobs = params.tasks?.length ? params.tasks : params.role && params.task ? [{ role: params.role, task: params.task }] : [];
			if (!jobs.length) throw new Error("delegate: give role+task or tasks[]");
			if (jobs.length > MAX_TASKS) throw new Error(`delegate: at most ${MAX_TASKS} tasks per call`);

			let done = 0;
			const progress = () =>
				onUpdate?.({ content: [{ type: "text", text: `delegate: ${done}/${jobs.length} done` }], details: undefined });
			progress();
			const results = await pool(jobs, MAX_PARALLEL, async (j) => {
				const r = await runRole(j.role, j.task, ctx.cwd, signal);
				done++;
				progress();
				return r;
			});

			for (const r of results) {
				if (r.provider && r.usage.totalTokens) {
					pi.appendUsage({ kind: "subagent", provider: r.provider, model: r.model!, usage: r.usage, note: r.role });
				}
			}
			const body = results.map((r, i) => {
				const head = jobs.length > 1 ? `## [${i + 1}] ${r.role}: ${jobs[i].task.split("\n")[0].slice(0, 80)}\n` : "";
				return head + (r.error ? `ERROR: ${r.error}${r.text ? `\n${r.text}` : ""}` : r.text);
			});
			return {
				content: [{ type: "text", text: body.join("\n\n") }],
				details: undefined,
				isError: results.every((r) => r.error),
			};
		},
	});
	register();

	// role files may change while pi runs: refresh the description only when the list changed
	pi.on("before_agent_start", async () => {
		const now = workerList();
		if (now === workers) return undefined;
		workers = now;
		const active = pi.getActiveTools().includes("delegate");
		register();
		const tools = pi.getActiveTools();
		if (active !== tools.includes("delegate")) {
			pi.setActiveTools(active ? [...tools, "delegate"] : tools.filter((t) => t !== "delegate"));
		}
		return undefined;
	});
}
