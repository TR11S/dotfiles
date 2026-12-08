## Context

 I want to optimize the perfect LLM setup for me. I know the model (Deepseek 4.1 flash 1017 through Openrouter) and Harness (Pi Agent Harness (https://docs.pi.dev/latest)) I just need to learn how to configure it to my needs.

  ## What I want

 - Full control over the available tools/skills & system prompt
- easily being able to create Agent "roles": Teacher, Researcher etc.
- Adaptable workflows: Mainly coding but also research pipelines & custom workflows

## My Usecase/Roles for LLMs

  Most Harnesses optimize for enterprise uses on large software repositories. In contrast, I'm a single hobbyist user on a budget. I don't need super complex integrations or auth & security pipelines. I wanna optimize to get the maximum intelligence out of my Agents.

  1. Linux Sysadmin: change my config, set up new machines, help with home-server (example: "Analyze my system & write a telemetry service to analyze my daily workflow")
  2. Research: Find up-to-date tech tools, LLM research papers & make evaluations based on long list of results (example: "Find recent arxiv LLM papers & Harnesses & context engineering and tell me what might be good to implement for my own system")
  3. Persistent Memory & Daily life automation: Manage my notes, set reminders (example: "Set a reminder 2 weeks from now to organize my notes")
 4. Above are existing examples but new roles & new workflows will pop-up in the future.

## My Philosophy

LLMs are next-token prediction systems that interpolate over their given context. Research indicates that quality drops as context grows (around 64-128k tokens). Building Good Agentic workflows means exposing only exactly what the Agent needs while omiting what it doesn't (e.g.: Web-searches & page fetching often return headers, Ads, & unrelated content, that's why we send a subagent so it doesn't end up in the main context). Adjusting the exposed tools & skills per task type should be easy & quick (and building presets/roles for this should also be possible).


## pi (agent harness)
- Config in `~/.config/pi` (README has the details); `~/.pi/agent/{settings,models}.json` and `SYSTEM.md` are symlinks to it. `~/.pi/agent` keeps only runtime state (auth, sessions, install).
- `SYSTEM.md`: base prompt for every role (replaces pi's own). Roles: `roles/*.md` (frontmatter = tools/skills/model/thinking/delegate, body = role prompt). Workers (`delegate: true`): `web`, `explore` (thinking low).
- Own extensions, no third-party packages:
  - `roles.ts`: `/role`, `--role`; applies tools, skills, prompt, model. `tools: "*"` / `skills: "*"` = all (default role uses both).
  - `delegate.ts`: runs a role as a child pi; 5 min timeout; transcripts in `~/.cache/pi-delegate/`.
  - `web.ts`: web_search / web_fetch (TinyFish).
  - `ctx.ts`: keeps context small next to pi's auto-compaction (`compaction.enabled: true`, reserveTokens 16384). Caps new tool outputs (full text in `~/.cache/pi-ctx/`), elides old tool results in requests only, in steps (cache-stable). `/ctx` breakdown, levels calm|medium|aggressive|auto|off (`ctx.json`). Manual `/compact` still works.
  - `header.ts`: compact startup header (role description, tools/skills, logo, roles); `/header` toggles pi's default.
  - `quiz.ts`: `quiz` tool, popup multiple choice with an always-focused note field (for dictation). `correct` = graded (hidden until submit), `recommended` = decision; `multi`; option descriptions. Used by teacher (method from github.com/amosblomqvist/learn), default, sysadmin, pi-editor, and `/grill` (grill-me style interview).
- Model `openrouter/@preset/cheapseek` = deepseek-v4.1-flash-1017; `cost` in `models.json` from OpenRouter's list price.
- pi docs: `~/.pi/agent/install/releases/<version>/node_modules/@earendil-works/pi-coding-agent/{docs,examples,dist}`. Check APIs there; don't guess. Offline-test an extension with jiti + pi's node (`~/.local/share/pi-node/current/bin/node`).
- Plan & research: `~/Documents/AI/agent_setup.md` (Don't read unless I tell you). Done: phases 0-2. Open: 3 memory, 4 skills, 5 eval/usage. 
