/**
 * quiz — ask the user one multiple-choice question in a popup, to reach a shared understanding.
 * Two uses:
 *   graded (`correct`): check/probe what the user knows. Answer + explanation stay hidden until submit.
 *   decision (`recommended`, or neither): settle an implementation choice, scope or intent (grill-me style).
 * A note field under the options always has focus, so the user can type or dictate their
 * reasoning while deciding. `multi` = select all that apply. Extra rows: "I don't know"
 * (graded only) and "Other" (answer in the note).
 * Keys: ↑↓ move, Tab check (multi), Enter submit, Shift+Enter newline, Esc cancel.
 * Inactive by default; list `quiz` in a role's tools.
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Editor, type EditorTheme, Key, matchesKey, Text, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { Type } from "typebox";

interface Opt {
	label: string;
	description?: string;
}

interface Details {
	question: string;
	options: string[];
	multi?: boolean;
	picked: number[] | null; // 1-based option indexes; null = cancelled
	kind?: "pick" | "dontknow" | "other";
	note?: string;
	correct?: number[];
	explanation?: string;
}

const Params = Type.Object({
	question: Type.String({ description: "One question; may span lines (put needed context first)." }),
	options: Type.Array(
		Type.Object({
			label: Type.String(),
			description: Type.Optional(Type.String({ description: "One dimmed line under the label" })),
		}),
		{ description: "2-6 options. The user can also answer 'other' or 'I don't know' and always adds a free note." },
	),
	multi: Type.Optional(Type.Boolean({ description: "Select all that apply" })),
	correct: Type.Optional(Type.Array(Type.Integer(), { description: "Graded: 1-based indexes of the correct option(s)" })),
	recommended: Type.Optional(Type.Array(Type.Integer(), { description: "Decision: 1-based indexes of your recommended option(s)" })),
	explanation: Type.Optional(Type.String({ description: "Graded: why, shown only after the user answers" })),
});

const sameSet = (a: number[], b: number[]) => a.length === b.length && a.every((x) => b.includes(x));
const list = (opts: string[], idx: number[]) => idx.map((i) => `${i}. ${opts[i - 1]}`).join("; ");

export default function quiz(pi: ExtensionAPI) {
	pi.registerTool({
		name: "quiz",
		label: "Quiz",
		description: [
			"Ask the user one multiple-choice question in a popup and wait. Two uses:",
			"(1) check or probe the user's understanding: set `correct` (+ `explanation`);",
			"(2) settle a decision or an unclear point about their intent (implementation choice, scope, priorities) before acting: set `recommended`.",
			"Don't ask what you can find out yourself (files, docs, web). One question per call; ask the next after the answer.",
			"Decisions: give each option a one-line tradeoff as `description`. Graded: options are parallel bare claims of similar length, usually no description; reasoning goes in `explanation`.",
			"The reply includes the user's free note: read it.",
		].join(" "),
		parameters: Params,
		executionMode: "sequential",
		defaultActive: false,

		async execute(_id, params, _signal, _onUpdate, ctx) {
			const p = params as typeof params & { options: Opt[] };
			const labels = p.options.map((o) => o.label);
			const base: Details = { question: p.question, options: labels, multi: p.multi, picked: null, correct: p.correct, explanation: p.explanation };
			const fail = (text: string) => ({ content: [{ type: "text" as const, text }], details: base });
			if (ctx.mode !== "tui") return fail("Error: no UI (non-interactive run); ask in your final answer instead");
			if (labels.length < 2) return fail("Error: give at least 2 options");
			if (p.correct && p.recommended) return fail("Error: set either correct (graded) or recommended (decision), not both");
			for (const [name, idx] of [["correct", p.correct], ["recommended", p.recommended]] as const) {
				if (!idx) continue;
				if (!idx.length || idx.some((i) => i < 1 || i > labels.length)) return fail(`Error: ${name} must hold indexes 1..${labels.length}`);
				if (!p.multi && idx.length > 1) return fail(`Error: ${name} has several indexes; set multi: true`);
			}

			const graded = !!p.correct;
			const OTHER = graded ? labels.length + 1 : labels.length;
			const rows = [...labels, ...(graded ? ["I don't know"] : []), "Other (answer in the note)"];

			const res = await ctx.ui.custom<{ picked: number[]; kind: Details["kind"]; note?: string } | null>((tui, theme, _kb, done) => {
				let idx = 0;
				const checked = new Set<number>();
				let warn = "";
				let cache: string[] | undefined;
				const editorTheme: EditorTheme = {
					borderColor: (s) => theme.fg("accent", s),
					selectList: {
						selectedPrefix: (t) => theme.fg("accent", t),
						selectedText: (t) => theme.fg("accent", t),
						description: (t) => theme.fg("muted", t),
						scrollInfo: (t) => theme.fg("dim", t),
						noMatch: (t) => theme.fg("warning", t),
					},
				};
				const editor = new Editor(tui, editorTheme);
				const refresh = () => {
					cache = undefined;
					tui.requestRender();
				};

				editor.onSubmit = (value) => {
					const note = value.trim() || undefined;
					// multi: checked rows; nothing checked = the highlighted row
					const sel = p.multi && checked.size ? [...checked].sort((a, b) => a - b) : [idx];
					const special = sel.find((r) => r >= labels.length);
					const reject = (msg: string) => {
						editor.setText(value); // the editor clears itself before onSubmit
						warn = msg;
						refresh();
					};
					if (special === OTHER && !note) return reject("Write your answer in the note first.");
					if (special !== undefined && sel.length > 1) return reject(`"${rows[special]}" can't be combined with options.`);
					if (special === undefined) done({ picked: sel.map((r) => r + 1), kind: "pick", note });
					else done({ picked: [], kind: special === OTHER ? "other" : "dontknow", note });
				};

				function handleInput(data: string) {
					warn = "";
					if (matchesKey(data, Key.escape)) return done(null);
					if (matchesKey(data, Key.up)) idx = Math.max(0, idx - 1);
					else if (matchesKey(data, Key.down)) idx = Math.min(rows.length - 1, idx + 1);
					else if (p.multi && matchesKey(data, Key.tab)) checked.has(idx) ? checked.delete(idx) : checked.add(idx);
					else editor.handleInput(data);
					refresh();
				}

				function render(width: number): string[] {
					if (cache) return cache;
					const w = Math.max(1, width);
					const lines: string[] = [];
					const wrap = (prefix: string, text: string) => {
						const pw = visibleWidth(prefix);
						wrapTextWithAnsi(text, Math.max(1, w - pw)).forEach((l, i) => lines.push((i ? " ".repeat(pw) : prefix) + l));
					};
					lines.push(theme.fg("accent", "─".repeat(w)));
					for (const l of p.question.split("\n")) wrap(" ", theme.fg("text", l));
					if (p.multi) wrap(" ", theme.fg("muted", "Select all that apply."));
					lines.push("");
					rows.forEach((label, i) => {
						const sel = i === idx;
						const extra = i >= labels.length;
						const box = p.multi ? (checked.has(i) ? "[x] " : "[ ] ") : "";
						const rec = p.recommended?.includes(i + 1) ? theme.fg("success", " (recommended)") : "";
						const num = extra ? "" : `${i + 1}. `;
						wrap(sel ? theme.fg("accent", "> ") : "  ", theme.fg(sel ? "accent" : extra ? "muted" : "text", box + num + label) + rec);
						const d = p.options[i]?.description;
						if (d) wrap("     ", theme.fg("dim", d));
					});
					lines.push("");
					wrap(" ", theme.fg("muted", "Note: reasoning, doubts, constraints (optional)"));
					for (const l of editor.render(Math.max(1, w - 2))) lines.push(` ${l}`);
					if (warn) wrap(" ", theme.fg("warning", warn));
					wrap(" ", theme.fg("dim", `↑↓ choose${p.multi ? " • Tab check" : ""} • type/dictate note • Enter submit • Shift+Enter newline • Esc cancel`));
					lines.push(theme.fg("accent", "─".repeat(w)));
					return (cache = lines);
				}

				return { render, handleInput, invalidate: () => (cache = undefined) };
			});

			if (!res) return { content: [{ type: "text", text: "User cancelled the question." }], details: base };

			const details: Details = { ...base, picked: res.picked, kind: res.kind, note: res.note };
			let text =
				res.kind === "dontknow" ? "User doesn't know." : res.kind === "other" ? "User chose none of the options (see note)." : `User picked: ${list(labels, res.picked)}`;
			if (p.correct) {
				const missed = p.correct.filter((i) => !res.picked.includes(i));
				const wrong = res.picked.filter((i) => !p.correct!.includes(i));
				if (res.kind !== "pick") text += ` Correct: ${list(labels, p.correct)}`;
				else if (!missed.length && !wrong.length) text += " — correct";
				else if (!p.multi) text += ` — wrong (correct: ${list(labels, p.correct)})`;
				else text += ` — partly${missed.length ? `; missed: ${list(labels, missed)}` : ""}${wrong.length ? `; wrongly picked: ${list(labels, wrong)}` : ""}`;
			}
			if (res.note) text += `\nUser's note: ${res.note}`;
			return { content: [{ type: "text", text }], details };
		},

		// Never show correct, recommended or explanation before the answer.
		renderCall(args, theme) {
			const opts: Opt[] = Array.isArray(args.options) ? args.options : [];
			let text = theme.fg("toolTitle", theme.bold("quiz ")) + theme.fg("muted", args.question ?? "");
			if (opts.length) text += `\n${theme.fg("dim", opts.map((o, i) => `  ${i + 1}. ${o?.label ?? ""}`).join("\n"))}`;
			return new Text(text, 0, 0);
		},

		renderResult(result, _opts, theme) {
			const d = result.details as Details | undefined;
			if (!d || d.picked === null) {
				const t = result.content[0];
				return new Text(theme.fg("warning", t?.type === "text" ? t.text : "Cancelled"), 0, 0);
			}
			const answer = d.kind === "dontknow" ? "I don't know" : d.kind === "other" ? "(other, see note)" : list(d.options, d.picked);
			let mark = theme.fg("accent", "→ ");
			if (d.correct && d.kind === "pick") {
				const ok = sameSet(d.picked, d.correct);
				const some = d.picked.some((i) => d.correct!.includes(i));
				mark = ok ? theme.fg("success", "✓ ") : some && d.multi ? theme.fg("warning", "◐ ") : theme.fg("error", "✗ ");
			} else if (d.correct) mark = theme.fg("warning", "? ");
			const lines = [mark + theme.fg("accent", answer)];
			if (d.note) lines.push(theme.fg("muted", `  note: ${d.note}`));
			if (d.correct && !(d.kind === "pick" && sameSet(d.picked, d.correct))) lines.push(theme.fg("success", `  correct: ${list(d.options, d.correct)}`));
			if (d.correct && d.explanation) lines.push(theme.fg("text", `  ${d.explanation}`));
			return new Text(lines.join("\n"), 0, 0);
		},
	});
}
