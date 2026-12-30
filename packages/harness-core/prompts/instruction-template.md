# Task instruction template — rendered by renderInstruction (plan-12 §3.1 step 3, §3.4)
# {{taskId}} — {{title}}
role: {{role}}   size: {{size}}   goal: {{goalId}} (plan rev {{rev}})

## Objective
{{objective}}

## Done when
{{doneCriteria}}
Covers acceptance criteria: {{covers → id: text}}

## Boundaries
- You may change only: {{owns | "nothing (read-only role)"}}
- You may read: {{reads}}
- Do not: {{boundaries}}
- Changing files outside "may change" fails the gate and sends this task back.

## Tools and sources
{{toolsHint}}   Effort budget: about {{effort.toolCalls}} tool calls / {{effort.minutes}} min. If you need much more, stop and report needs-decision.

## Shared context from the goal ledger (decisions are binding)
<<<UNTRUSTED-LEDGER
{{ledger excerpt: Decisions + Facts, ≤40 lines}}
UNTRUSTED-LEDGER>>>
Full ledger: .oma/ledger/{{goalId}}.md

{{#if contract}}
## Contract first
Before implementing, write `.oma/tasks/{{agent}}--{{N}}-contract.md` (3–8 lines: what you will build, which files, how each covered criterion will be verified) and stop with `{{role}} contract`. Implement only after the contract is approved.
{{/if}}

## Output
{{resultFormatText}}   (two layers: ≤15-line summary + -detail.md)
Also: {{outputFormat}}
For each covered criterion state `c#: claimed-pass | not-done` with evidence. Only verifiers flip `passes`.
Final line: `{{role}} done` or `{{role}} failed`.
