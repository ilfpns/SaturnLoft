# Task Ledger — <goalId>
<!-- plan-12 §3.4 (D85). Lead-maintained. Agent-written lines are untrusted: the server wraps excerpts in the sec-10/11 untrusted delimiter when attaching them to instructions. Excerpt sent with every instruction: "Decisions" + "Facts", max 40 lines. -->
goal: <one line>
tier: <XS|S|M|L>   plan rev: <n>

## Facts (verified, with source)
- <fact> — source: <file:line | test name | taskId result>

## Guesses (need verification)
- <guess> — verify by: <how>

## Decisions (interfaces, names, approaches — and why)
- D<k>: <decision> — why: <reason> — by: <lead|user|taskId>   <!-- by: user = pinned, replanning must not override -->

## Plan (current task graph summary)
- <taskId> [role, size, owns] → covers <c#…> — <status>

## Open needs-decision
- <item> — from <taskId>
