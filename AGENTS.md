# AGENTS.md

## Agent memory system

This project uses a modular agent-memory system rooted at `agents-memory/`.

Before doing project-specific work, read `agents-memory/INDEX.md`. It is the central index that explains what each memory folder is for and lists important files as they are added.

## Project-local soul

The project-local soul lives at `agents-memory/soul.md`. Read it after `agents-memory/INDEX.md` before project-specific work. It defines the project-local identity, judgment, and behavior expected from agents here, including how durable project experience should influence future behavior.

Whenever a milestone is reached, or an agent learns something durable about the user, the agent, their collaboration, preferences, identity, or way of working, update `agents-memory/soul.md` when the lesson changes broad future behavior and add the detailed memory to the appropriate `agents-memory/` folder. Keep `agents-memory/INDEX.md` current when memory files are added.

## Memory structure

- `agents-memory/docs/` — durable project documentation, decisions, references, and explanations.
- `agents-memory/plan/` — active plans, completed plans, roadmaps, and implementation notes.
- `agents-memory/media/` — images, diagrams, screenshots, recordings, and other visual or media assets.
- `agents-memory/skills/` — repository-local skills, reusable workflows, prompts, and agent procedures.

## Skills policy

- All skills are installed and used from `agents-memory/skills/` inside this repository. Never install project skills globally (for example in `~/.claude/skills/`, `~/.config/opencode/skills/`, or `~/.codex/skills/`).
- Each skill lives in `agents-memory/skills/<skill-name>/` and is defined by its `SKILL.md`. Read the relevant `SKILL.md` before using that skill.
- Before installing any third-party skill, scan it for malicious or obfuscated code. Use the repository-local Cloudflare checker at `agents-memory/skills/security-audit/SKILL.md` as the security review baseline.
- Do not run third-party skill installers or updaters (for example `npx skills add` or similar). Update skills manually in `agents-memory/skills/` after scanning.
- Record installed skill sources, commits, and scan notes in `agents-memory/docs/skill-install-log.md`.

## Reference workflows

Optional saved workflows, templates, and examples from completed projects live in `workflow/` (start at `workflow/README.md`). These are references to adapt, not strict rules.

## Maintenance rules

1. Keep this file small. Treat it as a router into `agents-memory/`, not as a place to store detailed notes.
2. Put new memory files in the most appropriate folder.
3. Whenever a file is added to `agents-memory/`, update `agents-memory/INDEX.md` with its path, purpose, and when an agent should read it.
4. Keep the index concise and scan-friendly.
5. Never store secrets, credentials, private keys, or sensitive personal data in agent memory.

## Interface palette

Use `#000000` for the desktop background surface, `#535353` for borders and darker accents, `#898989` for muted text and icons, `#BEBEBE` for secondary text, and `#F3F3F3` for primary text and active controls. Keep the empty desktop view focused on “What should Golem do?”, the composer, and the slim custom title bar.
