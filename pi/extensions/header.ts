/**
 * header — compact startup header with what the footer lacks:
 * pi logo, role description, tools/skills, other roles. Role data comes from roles.ts ("role:changed").
 * /header toggles pi's own header (key hints).
 */
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { truncateToWidth } from "@earendil-works/pi-tui";

type Info = { name: string; description: string; skills: string[]; roles: string[] };

export default function header(pi: ExtensionAPI) {
	let info: Info | undefined;
	let rerender = () => {};
	let custom = true;

	function extensions(): string {
		try {
			const list: string[] = JSON.parse(readFileSync(`${homedir()}/.config/pi/settings.json`, "utf8")).extensions ?? [];
			return list.map((e) => e.split("/").pop()!.replace(/\.ts$/, "")).join(" ") || "none";
		} catch {
			return "?";
		}
	}

	pi.events.on("role:changed", (data) => {
		info = data as Info;
		rerender();
	});

	function install(ctx: any) {
		ctx.ui.setHeader((tui: any, theme: any) => {
			rerender = () => tui.requestRender();
			const d = (s: string) => theme.fg("dim", s);
			const m = (s: string) => theme.fg("muted", s);
			const logo = ["XXX.", "X.X.", "XX.X", "X..X"].map((r) =>
				[...r].map((c) => (c === "X" ? theme.fg("accent", "██") : "  ")).join(""),
			);
			return {
				invalidate() {},
				render(width: number): string[] {
					const tools = pi.getActiveTools().join(" ") || "none";
					const others = (info?.roles ?? []).filter((r) => r !== info?.name).join(" ");
					const text = [
						m(info?.description ?? ""),
						`${d("tools".padEnd(12))}${m(tools)}   ${d("skills")}  ${m(info?.skills.join(" ") || "none")}`,
						`${d("roles".padEnd(12))}${m(others)}   ${d("(/role)")}`,
						`${d("extensions  ")}${m(extensions())}`,
					];
					return ["", ...logo.map((l, i) => truncateToWidth(` ${l}  ${text[i]}`, width)), ""];
				},
			};
		});
	}

	pi.on("session_start", async (_e, ctx) => {
		if (ctx.mode !== "tui") return;
		if (custom) install(ctx);
	});

	pi.registerCommand("header", {
		description: "Toggle between this compact header and pi's default header",
		handler: async (_a, ctx) => {
			custom = !custom;
			if (custom) install(ctx);
			else ctx.ui.setHeader(undefined);
		},
	});
}
