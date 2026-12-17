**`gbrain why` shows the memory your agent was given and whether each fact still holds, so you can trace a wrong answer to the fact behind it.**
<!-- behavior-change: served_memory_why -->

### Added
- `gbrain why [--session <id>] [--since <age|date>] [--all] [--json]` reads a new local served-memory ledger back against the brain. Each fact your agent received is reported current, superseded (with the fact that replaced it), forgotten, expired or missing, and each page current or deleted; items that no longer hold come first.
- The ledger (`integrations/memory-verbs/served.jsonl` under the gbrain home, created 0600, rotated at 10 MB) gets one line per successful `recall`, `entity`, `context_pack` or `delta` call from the owner's MCP stdio agent, and one per session-start pack (`session_start`) or per-prompt context (`prompt`) the owner's `gbrain serve` delivers to the hooks: verb, session id, source, fact ids and page slugs, never any fact or page text. Members', audiences', HTTP callers' and member-bound serves' reads are not recorded there; writing it never delays or fails the verb call.

Contributed by @Barack-zero-to-one
