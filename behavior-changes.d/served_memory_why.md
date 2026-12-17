---
kind: add
---
New: gbrain why shows the memory your own agent was given and whether each item still holds. Every recall, entity, context_pack and delta your agent makes over MCP stdio, and every session-start pack and per-prompt context your gbrain serve delivers to the hooks, now adds one line to a local, owner-only ledger (integrations/memory-verbs/served.jsonl under your gbrain home) naming the fact ids and pages it returned, never their text. gbrain why reads it back against the brain: a fact replaced, forgotten or expired since your agent received it is listed first, with the fact that replaced it. Use --session for one agent session, --since for a window (default 24h) or --all. Reads by members, audiences and HTTP callers are not recorded there.
