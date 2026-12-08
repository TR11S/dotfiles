# pi config

pi 1.8 with small extensions of my own and no third-party packages. Everything the model sees comes from files in this folder.

```
settings.json      → ~/.pi/agent/settings.json (symlink)
models.json        → ~/.pi/agent/models.json   (symlink)
SYSTEM.md          → ~/.pi/agent/SYSTEM.md (symlink): base prompt for every role, replaces pi's default prompt; edit, then /reload
roles/*.md         one file per role: frontmatter = tools/skills/model, body = role instructions appended to SYSTEM.md
extensions/
  roles.ts         /role, --role; applies a role's tools, skills and prompt every turn
  delegate.ts      delegate tool: runs a role as a child pi, returns only its answer
  web.ts           web_search / web_fetch (TinyFish, TINYFISH_API_KEY in ~/.secrets)
  ctx.ts           /ctx: caps big tool outputs, elides old ones from requests, shows what fills the context
  header.ts        compact startup header: role description, tools/skills, logo, other roles; /header toggles
  quiz.ts          quiz tool: multiple-choice popup with an always-open note field (type/dictate while deciding);
                   graded (correct, answer hidden until submit) or decision (recommended); multi-select
prompts/*.md       /name templates (workflows): /research, /remember, /grill (quiz interview until we agree on a plan)
skills/            on-demand instructions (SKILL.md dirs), only for roles that list them
```

## Roles
| role | for | tools |
|---|---|---|
| default | generalist: anything without a better role (+ cwd's AGENTS.md); costs the most prompt | all (`*`), all skills |
| sysadmin | this machine and the home server, with ~/.config/AGENTS.md in its prompt | + delegate |
| researcher | plans research, sends `web` workers, writes ~/notes/research/ | read write edit bash delegate |
| assistant | notes, memory (~/notes/MEMORY.md), reminders | read write edit bash |
| teacher | probe → plan → teach with quizzes; notes in ~/notes/learning/ | quiz delegate read write edit |
| local | small llama.cpp model | read edit write |
| pi-editor | changing this pi setup (knows the README + where pi docs live) | read bash edit write quiz |
| web *(worker)* | search and read pages for one question | web_search web_fetch |
| explore *(worker)* | read-only recon | read grep find ls bash |

- `/role` opens a picker, `/role sysadmin` switches directly, and `pi --role researcher` starts with one. `/role off` gives no role (the SYSTEM.md base prompt and pi's default tools).
- `/role info` shows the active tools, skills, model and prompt size.
- `/role new teacher2` opens a template that lists every tool. Paste a prompt, uncomment tools, save. `/role edit [name]` edits an existing role.
- You can also edit role files directly in micro. They are re-read before every prompt.

Frontmatter fields: `description`, `tools` and `skills` (`"*"` = all, quoted), `prompt: append|replace` (append is the default), `context`, `delegate`, `model`, `thinking`.
Placeholders in the body: `{{date}} {{cwd}} {{tools}} {{model}} {{skills}} {{pi_docs}} {{include:~/path}}`. `{{date}}` is the local date; append roles also get a "Today is …" section automatically, so don't repeat date, cwd or tool list in a body.

## Adding things
- **Workflow:** write `prompts/<name>.md` (`$@` = arguments), for example `/research`, which fans out to `web` workers.
- **Worker:** write a role with `delegate: true`. Its description shows up in the delegate tool.
- **Tool:** add `pi.registerTool({..., defaultActive: false})` to an extension, then list it in the roles that need it.
- **Skill:** add `skills/<name>/SKILL.md` and list the name under `skills:` in the roles that need it.
- **MCP server:** add it to `~/.pi/agent/mcp.json`. With the default `exposure: codemode`, a role reaches its tools through the `codemode` tool, so idle servers cost no context.

## Built in, not used by default
- `codemode`: JS scripts that call tools in parallel and filter results before the model sees them. Add it to a role's tools.
- `tool_search`, `grep`, `find`, `ls`: add them to a role's tools when wanted.

## Context (ctx.ts)
Pi's auto-compaction is on (`compaction.enabled: true`, `reserveTokens: 16384`). It triggers when the context exceeds `contextWindow − 16384`, summarizes everything except the last 20k tokens (`keepRecentTokens`, pi's default) into one `CompactionEntry`, and continues from there. Overflow recovery is on with it: a provider context-overflow error (or an early `length` stop) gets one compact-and-retry attempt. `/compact <focus>` still compacts by hand. ctx.ts runs alongside it and keeps the context small by fixed rules, which usually means compaction is rare:

- **Cap on arrival:** a tool output over the level's cap keeps head + tail; the rest goes to `~/.cache/pi-ctx/<session>/<call>.txt` (a capped `read` points back to the file with a line range instead).
- **Elide old results** in what is sent (the session file is untouched): results older than the last N turns become `[ctx: old result of tool(args), … ; full output: path]`. The cut moves in steps of N turns so the prompt cache prefix stays stable in between.
- **Status line** (next to pi's own context total) `ctx:auto:calm · tools 31k user 9k asst 6k sys 2k · 14 elided`.

| level | keep last N turns | cap per output | old results | old thinking | repeated `read` of same file+range | long old replies |
|---|---|---|---|---|---|---|
| calm | 10 | 16k chars | elided if ≥500 chars | kept | kept | kept |
| medium | 6 | 8k | elided if ≥500 chars | dropped | only the latest | kept |
| aggressive | 3 | 4k | elided if ≥200 chars | dropped | only the latest | head + tail |

`/ctx` shows the breakdown (by category and tool, ten largest items, what is elided). `/ctx calm|medium|aggressive|off` fixes the level; `/ctx auto` (default) picks calm below ~64k, medium below ~128k, aggressive above (estimated size before elision). `/ctx prune` elides everything older than N turns now instead of waiting for the next step. The level is stored in `ctx.json`. Category numbers are chars/4 estimates; the total is pi's own count from the last request.

## Delegate
Worker roles' `model`/`thinking` frontmatter applies to their child run (`web` and `explore` use `thinking: low`). Each task times out after 5 min. Child sessions are kept in `~/.cache/pi-delegate/<run>/` for 14 days; errors name the path. The worker list is re-read before each prompt, so a new `delegate: true` role needs no `/reload`. Limits: 4 parallel, 8 per call, 20k chars per answer, nesting depth 2; ctx.ts caps the result like any tool output.
