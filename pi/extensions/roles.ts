/**
 * roles — one markdown file per role in ~/.config/pi/roles/<name>.md.
 *
 * Frontmatter (all optional):
 *   description  one line; shown in /role and in the delegate tool
 *   tools        exact tool list ("read, bash" or a YAML list); "*" = all; empty = no tools
 *   skills       skill allowlist; "*" = all; empty = none
 *   prompt       append (default: body is added after SYSTEM.md) | replace (body is the whole prompt)
 *   context      true = include AGENTS.md files found from the cwd
 *   delegate     true = offered as a worker by the delegate tool
 *   model        provider/id, e.g. openrouter/@preset/cheapseek
 *   thinking     off | minimal | low | medium | high | xhigh | max
 * Base prompt for every role: ~/.config/pi/SYSTEM.md (symlinked to ~/.pi/agent/SYSTEM.md; pi's own
 * prompt is not used). In append mode a "Today is <date>" section is added for every role.
 * Body placeholders: {{date}} {{cwd}} {{tools}} {{model}} {{skills}} {{pi_docs}} {{include:~/path}}
 *
 * Role files are re-read before every prompt: edit, save, send the next message.
 * Commands: /role [name] · /role new <name> · /role edit [name] · /role info · /role off
 * Flag: pi --role <name>  (used by delegate for child runs)
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import {
	type ExtensionAPI,
	type ExtensionContext,
	formatSkillsForPrompt,
	getDocsPath,
	getExamplesPath,
	getReadmePath,
	parseFrontmatter,
} from "@earendil-works/pi-coding-agent";

export const ROLES_DIR = join(homedir(), ".config", "pi", "roles");
const DEFAULT_ROLE = "default";
const OFF = "off"; // pi's own prompt and tools, no role

export interface Role {
	name: string;
	description: string;
	tools: string[];
	skills: string[];
	prompt: "replace" | "append";
	context: boolean;
	delegate: boolean;
	model?: string;
	thinking?: string;
	body: string;
}

function list(value: unknown): string[] {
	if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
	if (typeof value === "string") return value.split(",").map((v) => v.trim()).filter(Boolean);
	return [];
}

// Local date (not UTC), so it is right around midnight and stable all day (prompt cache).
function today(): string {
	return new Date().toLocaleDateString("sv-SE");
}

function expand(path: string): string {
	return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

export function loadRole(name: string): Role | undefined {
	const file = join(ROLES_DIR, `${name}.md`);
	if (!existsSync(file)) return undefined;
	const { frontmatter: fm, body } = parseFrontmatter<Record<string, unknown>>(readFileSync(file, "utf8"));
	return {
		name,
		description: String(fm.description ?? "").trim(),
		tools: list(fm.tools),
		skills: list(fm.skills),
		prompt: fm.prompt === "replace" ? "replace" : "append",
		context: fm.context === true,
		delegate: fm.delegate === true,
		model: fm.model ? String(fm.model) : undefined,
		thinking: fm.thinking ? String(fm.thinking) : undefined,
		body: body.trim(),
	};
}

export function roleNames(): string[] {
	if (!existsSync(ROLES_DIR)) return [];
	return readdirSync(ROLES_DIR)
		.filter((f) => f.endsWith(".md"))
		.map((f) => f.slice(0, -3))
		.sort();
}

function render(role: Role, ctx: ExtensionContext, opts: any, tools: string[]): string {
	const skills = (opts.skills ?? []).length
		? formatSkillsForPrompt(opts.skills, tools.includes("read") ? "read" : "bash")
		: "";
	let text = role.body
		.replaceAll("{{date}}", today())
		.replaceAll("{{cwd}}", ctx.cwd)
		.replaceAll("{{tools}}", tools.join(", ") || "none")
		.replaceAll("{{model}}", ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "")
		.replaceAll("{{pi_docs}}", `README: ${getReadmePath()}\nDocs: ${getDocsPath()}\nExamples: ${getExamplesPath()}`)
		.replace(/\{\{include:([^}]+)\}\}/g, (_, p) => {
			const file = expand(p.trim());
			return existsSync(file) ? readFileSync(file, "utf8").trim() : `(${p.trim()} not found)`;
		});
	// append mode: pi's own prompt already lists the (filtered) skills
	if (text.includes("{{skills}}")) text = text.replaceAll("{{skills}}", role.prompt === "replace" ? skills : "");
	else if (skills && role.prompt === "replace") text += `\n\n${skills}`;
	if (role.prompt === "replace" && role.context) {
		for (const f of opts.contextFiles ?? []) text += `\n\n<context path="${f.path}">\n${f.content.trim()}\n</context>`;
	}
	return text;
}

function template(name: string, pi: ExtensionAPI): string {
	const tools = pi.getAllTools().filter((t) => t.exposure !== "hidden").map((t) => `# - ${t.name}`);
	return `---
description: ${name} — one line, shown in /role and to the delegate tool
# Uncomment the tools this role may use. None uncommented = no tools.
tools:
${tools.join("\n")}
skills: []          # allowlist of skill names from your skills dir
prompt: append      # append: body follows the base prompt (SYSTEM.md) · replace: body is the whole prompt
context: false      # true: include AGENTS.md files from the working directory
delegate: false     # true: other roles can send tasks to this one via delegate
# model: openrouter/@preset/cheapseek
# thinking: medium
---
Role instructions go here. The base prompt (SYSTEM.md), today's date and the working directory are added automatically.
`;
}

export default function roles(pi: ExtensionAPI) {
	let current = DEFAULT_ROLE;

	pi.registerFlag("role", { description: "Start with this role (~/.config/pi/roles/<name>.md)", type: "string" });

	function status(ctx: ExtensionContext) {
		if (!ctx.hasUI) return;
		ctx.ui.setStatus("role", ctx.ui.theme.fg("accent", `role:${current}`));
		const role = current === OFF ? undefined : loadRole(current);
		pi.events.emit("role:changed", {
			name: current,
			description: role?.description ?? "pi's own prompt and default tools",
			skills: role?.skills ?? [],
			roles: roleNames().filter((n) => !loadRole(n)?.delegate),
		});
	}

	function applyTools(role: Role) {
		const known = new Set(pi.getAllTools().map((t) => t.name));
		const next = role.tools.includes("*")
			? pi.getAllTools().filter((t) => t.exposure !== "hidden").map((t) => t.name)
			: role.tools.filter((t) => known.has(t));
		const now = pi.getActiveTools();
		if (next.length !== now.length || next.some((t, i) => now[i] !== t)) pi.setActiveTools(next);
	}

	/** Switch role: model and thinking are set once here; tools and prompt every turn. */
	async function activate(name: string, ctx: ExtensionContext, record = true): Promise<boolean> {
		if (name === OFF) {
			current = OFF;
			pi.setActiveTools(["read", "bash", "edit", "write"]);
		} else {
			const role = loadRole(name);
			if (!role) {
				ctx.ui.notify(`No role "${name}". Roles: ${roleNames().join(", ")}`, "error");
				return false;
			}
			current = name;
			if (role.model) {
				const i = role.model.indexOf("/");
				const model = ctx.modelRegistry.find(role.model.slice(0, i), role.model.slice(i + 1));
				if (!model || !(await pi.setModel(model))) ctx.ui.notify(`role ${name}: model ${role.model} unavailable`, "warning");
			}
			if (role.thinking) pi.setThinkingLevel(role.thinking as any);
			applyTools(role);
		}
		if (record) pi.appendEntry("role", { name: current });
		status(ctx);
		return true;
	}

	pi.on("session_start", async (_event, ctx) => {
		const flag = pi.getFlag("role");
		if (typeof flag === "string" && flag) {
			await activate(flag, ctx, false);
			return;
		}
		const saved = ctx.sessionManager
			.getBranch()
			.filter((e: any) => e.type === "custom" && e.customType === "role")
			.pop() as { data?: { name?: string } } | undefined;
		const name = saved?.data?.name;
		if (name && (name === OFF || loadRole(name))) current = name; // model/thinking come back with the session
		else if (loadRole(DEFAULT_ROLE)) await activate(DEFAULT_ROLE, ctx, false);
		else current = OFF;
		status(ctx);
	});

	pi.on("before_agent_start", async (event, ctx) => {
		if (current === OFF) return undefined;
		const role = loadRole(current);
		if (!role) return undefined;
		applyTools(role);
		const opts: any = event.systemPromptOptions;
		const keep = opts.skills.filter((s: any) => role.skills.includes("*") || role.skills.includes(s.name));
		opts.skills.splice(0, opts.skills.length, ...keep);
		if (!role.context) opts.contextFiles.splice(0, opts.contextFiles.length);
		const tools = pi.getActiveTools();
		const text = render(role, ctx, opts, tools);
		if (role.prompt === "replace") return { systemPrompt: text };
		opts.sections.date = `Today is ${today()}.`;
		opts.sections.role = text;
		return undefined;
	});

	const sub = ["new", "edit", "info", OFF];
	pi.registerCommand("role", {
		description: "Switch role · /role new|edit <name> · /role info · /role off",
		getArgumentCompletions: (prefix: string) => {
			const items = [...roleNames(), ...sub].filter((v) => v.startsWith(prefix)).map((v) => ({ value: v, label: v }));
			return items.length ? items : null;
		},
		handler: async (args, ctx) => {
			const [cmd, arg] = (args ?? "").trim().split(/\s+/);
			if (!cmd) {
				const names = roleNames();
				const labels = names.map((n) => `${n === current ? "● " : "  "}${n} — ${loadRole(n)?.description ?? ""}`);
				const pick = await ctx.ui.select("Role", [...labels, `  ${OFF} — pi's own prompt and default tools`]);
				if (pick) await activate(pick.slice(2).split(" — ")[0], ctx);
				return;
			}
			if (cmd === "new" || cmd === "edit") {
				const name = arg || (cmd === "edit" ? current : "");
				if (!/^[a-z0-9][a-z0-9-]*$/.test(name)) return ctx.ui.notify("Usage: /role new <name> (a-z, 0-9, -)", "error");
				const file = join(ROLES_DIR, `${name}.md`);
				if (cmd === "new" && existsSync(file)) return ctx.ui.notify(`${name} exists: /role edit ${name}`, "error");
				if (cmd === "edit" && !existsSync(file)) return ctx.ui.notify(`No role "${name}"`, "error");
				const text = await ctx.ui.editor(`${file}`, cmd === "new" ? template(name, pi) : readFileSync(file, "utf8"));
				if (text === undefined) return;
				mkdirSync(ROLES_DIR, { recursive: true });
				writeFileSync(file, text.endsWith("\n") ? text : `${text}\n`);
				await activate(name, ctx);
				return ctx.ui.notify(`Saved ${file}; role ${name} active`, "info");
			}
			if (cmd === "info") {
				const role = current === OFF ? undefined : loadRole(current);
				const prompt = ctx.getSystemPrompt();
				return ctx.ui.notify(
					[
						`role: ${current}${role ? ` (${role.prompt}${role.context ? ", +context" : ""})` : ""}`,
						`tools: ${pi.getActiveTools().join(", ") || "none"}`,
						`skills: ${role?.skills.join(", ") || "none"}`,
						`model: ${ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "?"} · thinking ${pi.getThinkingLevel()}`,
						`system prompt: ${prompt.length} chars ≈ ${Math.ceil(prompt.length / 4)} tokens (as of the last prompt)`,
					].join("\n"),
					"info",
				);
			}
			await activate(cmd, ctx);
		},
	});
}
