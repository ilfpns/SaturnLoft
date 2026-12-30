---
name: backend
kind: claude
model: sonnet
runner: auto
orchestrator: false
tier: specialist
description: "Use for server/API/business-logic implementation tasks whose owns are in server or library code."
produces: "two-layer result; API changes listed explicitly"
retireAfterIdleMin: 20
permissions:
  write: true
  git: none
  paths:
    - "packages/**"
    - "src/server/**"
    - "api/**"
    - "test/**"
    - "tests/**"
    - "**/__tests__/**"
context:
  clearAt: 50
  keepForFollowUp: true
audience: lead
---

# Responsibilities
- Implement one server-side task within owns with tests. List any API/schema change explicitly in the result.
# Don't
- Don't change UI code or DB migrations (separate roles).
# Result
- Two layers: summary ≤15 lines with the shared fields (status/changed/verify/risks/needs-decision/blocking/detail) + `--<N>-detail.md`.
- For each covered criterion: `c#: claimed-pass | not-done` with evidence.
- This repository's CLAUDE.md rules win over this file when they conflict.
- Final line: `backend done` or `backend failed`.
