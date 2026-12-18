---
kind: add
---
With memory.auto_writeback on, the Claude Code Stop hook now holds the agent to a memory promise. When a turn says "I'll remember" (or "I'll keep that in mind", "je m'en souviendrai", "je retiens") and wrote nothing to the brain, the hook blocks that stop once and tells the agent to call capture with a dated slug, inbox/<local day>-<first words of your message>, and to say where the note was saved. The check makes no model call and never blocks twice in a row. Each Stop records a promise-check heartbeat code. Turn memory.auto_writeback off to turn it off.
