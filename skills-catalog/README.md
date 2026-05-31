# Skills Hub — catalog

This folder contains a mirror of Dean Peters' **Product Manager Skills** repo
(49 battle-tested PM skills + 6 multi-skill workflows), wired into the Lab's
**Skills Hub** tab.

- Upstream repo: <https://github.com/deanpeters/Product-Manager-Skills>
- Author: Dean Peters (Principal Consultant & Trainer, Productside)
- License: **CC BY-NC-SA 4.0** — non-commercial use with share-alike
- Version pinned to v0.79 (May 15, 2026)

## Files

| File | Purpose |
|---|---|
| `pm-skills-catalog.json` | All 49 skills with metadata (name, type, category, desc, token estimates). Bundled offline so the Hub renders immediately. |
| `sync.sh` | Fetches the full `SKILL.md` body for every entry from the upstream repo into `skills/<slug>.md`. Run any time you want to refresh from upstream. |
| `skills/<slug>.md` | Full skill content (Purpose, Key Concepts, Application, Examples, Common Pitfalls, References). Created by `sync.sh`. |

## Refresh from upstream

```bash
cd promptforge/skills-catalog
./sync.sh
```

After it finishes, reload the Lab tab — the Skills Hub will load each skill's
full content from disk instead of just the metadata card. "Use in Playground"
will then paste the real framework body.

## Skill types

| Type | Count | Time horizon | What it is |
|---|---|---|---|
| **Component** | 21 | 10-30 min | Templates & artifacts (user stories, PRD sections, personas, positioning…) |
| **Interactive** | 22 | 30-90 min | Guided discovery with 3-5 adaptive questions (prioritization advisor, journey-mapping workshop…) |
| **Workflow** | 6 | days/weeks | End-to-end processes orchestrating many skills (PRD development, roadmap planning, product strategy session…) |

## Categories used by the Lab

Strategy, Discovery, Research, Delivery, Design, Comms, Finance, Growth, Career,
AI PM, Meta. These map each upstream skill to one of the Lab's existing use-case
buckets so analytics aggregate cleanly.

## Attribution

If you ship anything based on these skills, please credit Dean Peters and link
the upstream repo. The CC BY-NC-SA license requires both.
