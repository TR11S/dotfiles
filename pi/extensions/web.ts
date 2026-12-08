/**
 * web — web_search and web_fetch via TinyFish (free daily allowance; key in ~/.secrets as TINYFISH_API_KEY).
 * Both tools are inactive by default: give them to a worker role (roles/web.md) so raw
 * pages never reach your main conversation.
 *
 * To switch backends (e.g. SearXNG later), replace search() and/or fetchPages().
 */
import { StringEnum } from "@earendil-works/pi-ai";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";

const PAGE_CHARS = 12_000; // per fetched page

function key(): string {
	const k = process.env.TINYFISH_API_KEY;
	if (!k) throw new Error("TINYFISH_API_KEY is not set (add it to ~/.secrets, get one at agent.tinyfish.ai/api-keys)");
	return k;
}

async function call(url: string, init: RequestInit, signal: AbortSignal | undefined, timeoutMs: number) {
	const timeout = AbortSignal.timeout(timeoutMs);
	const res = await fetch(url, {
		...init,
		headers: { "X-API-Key": key(), "Content-Type": "application/json", ...(init.headers ?? {}) },
		signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
	});
	const body: any = await res.json().catch(() => ({}));
	if (!res.ok) throw new Error(`${res.status} ${body?.error?.code ?? ""} ${body?.error?.message ?? res.statusText}`.trim());
	return body;
}

async function search(p: { query: string; type?: string; after?: string; page?: number }, signal?: AbortSignal) {
	const q = new URLSearchParams({ query: p.query });
	if (p.type) q.set("domain_type", p.type);
	if (p.after) q.set("after_date", p.after);
	if (p.page) q.set("page", String(p.page));
	const body = await call(`https://api.search.tinyfish.ai/?${q}`, { method: "GET" }, signal, 15_000);
	const lines = (body.results ?? []).map((r: any, i: number) => {
		const meta = [r.date, r.year, r.venue, r.authors?.slice?.(0, 3)?.join?.(", ")].filter(Boolean).join(" · ");
		const pdf = r.pdf_url ? `\n   pdf: ${r.pdf_url}` : "";
		return `${i + 1}. ${r.title}\n   ${r.url}${meta ? `\n   ${meta}` : ""}${pdf}\n   ${(r.snippet ?? "").trim()}`;
	});
	return lines.join("\n") || "No results.";
}

async function fetchPages(p: { urls: string[]; purpose?: string }, signal?: AbortSignal) {
	const req: any = { urls: p.urls, format: "markdown" };
	if (p.purpose) req.purpose = p.purpose;
	const body = await call("https://api.fetch.tinyfish.ai", { method: "POST", body: JSON.stringify(req) }, signal, 150_000);
	const pages = (body.results ?? []).map((r: any) => {
		let text = String(r.text ?? "").trim();
		if (text.length > PAGE_CHARS) text = `${text.slice(0, PAGE_CHARS)}\n…[truncated ${text.length - PAGE_CHARS} chars]`;
		const meta = [r.published_date, r.author].filter(Boolean).join(" · ");
		return `# ${r.title ?? r.url}\n${r.final_url ?? r.url}${meta ? `\n${meta}` : ""}\n\n${text}`;
	});
	const errors = (body.errors ?? []).map((e: any) => `FAILED ${e.url}: ${e.error}${e.status ? ` (${e.status})` : ""}\nReport this URL as needed from the user.`);
	return [...pages, ...errors].join("\n\n---\n\n") || "Nothing fetched.";
}

const text = (t: string) => ({ content: [{ type: "text" as const, text: t }], details: undefined });

export default function web(pi: ExtensionAPI) {
	pi.registerTool({
		name: "web_search",
		label: "Web search",
		description:
			"Search the web. Returns title, URL, date and snippet per result. " +
			"type: web (default), news (recent events), research_paper (papers incl. arXiv; shows authors, year, pdf).",
		parameters: Type.Object({
			query: Type.String(),
			type: Type.Optional(StringEnum(["web", "news", "research_paper"] as const)),
			after: Type.Optional(Type.String({ description: "Only results after this date, YYYY-MM-DD" })),
			page: Type.Optional(Type.Number({ description: "Result page, 0-10" })),
		}),
		defaultActive: false,
		async execute(_id, params, signal) {
			return text(await search(params, signal));
		},
	});

	pi.registerTool({
		name: "web_fetch",
		label: "Web fetch",
		description:
			`Fetch up to 10 URLs in one call as clean markdown (main content, no navigation/ads). Each page is cut at ${PAGE_CHARS} chars. ` +
			"purpose: what you are looking for, helps extraction.",
		parameters: Type.Object({
			urls: Type.Array(Type.String(), { minItems: 1, maxItems: 10 }),
			purpose: Type.Optional(Type.String()),
		}),
		defaultActive: false,
		async execute(_id, params, signal) {
			return text(await fetchPages(params, signal));
		},
	});
}
