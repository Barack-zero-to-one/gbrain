**When your agent says "I'll remember" and wrote nothing, it now saves a dated note before it stops.**

### Added
- The Claude Code Stop hook checks each turn for a memory promise ("I'll remember", "I'll keep that in mind", "je m'en souviendrai", "je retiens") with no brain write in the same turn. When it finds one, it blocks the stop once and tells the agent to call `capture` with a dated slug (`inbox/<local day>-<first words of your message>`), then to say where the note was saved. Deterministic, no model call, gated by `memory.auto_writeback`, and it never blocks twice in a row. Each Stop records a `promise-check` heartbeat code (`promise_blocked`, `promise_kept`, `no_promise`, `promise_unkept`). See docs/guides/ambient-writeback.md#promises-are-kept.

<!-- behavior-change: memory_promise_kept_at_stop -->
