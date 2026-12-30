// Generated from ../schemas/*.schema.json (plan-12-kit). planSchemas.test.ts keeps the two in sync — edit the JSON, then copy here.
/* eslint-disable */

export const ACCEPTANCE_LIST_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "oma/acceptance-list/v1",
  "title": "Acceptance list for one goal (plan-12 §3.1, D81)",
  "type": "object",
  "required": [
    "goalId",
    "goal",
    "tier",
    "criteria"
  ],
  "additionalProperties": false,
  "properties": {
    "goalId": {
      "type": "string",
      "pattern": "^g-[a-z0-9]{6,}$"
    },
    "goal": {
      "type": "string",
      "maxLength": 4096
    },
    "tier": {
      "enum": [
        "XS",
        "S",
        "M",
        "L"
      ]
    },
    "tierReason": {
      "type": "string",
      "maxLength": 300
    },
    "outOfScope": {
      "type": "array",
      "items": {
        "type": "string",
        "maxLength": 200
      },
      "maxItems": 20
    },
    "criteria": {
      "type": "array",
      "minItems": 1,
      "maxItems": 60,
      "items": {
        "type": "object",
        "required": [
          "id",
          "text",
          "verify",
          "passes"
        ],
        "additionalProperties": false,
        "properties": {
          "id": {
            "type": "string",
            "pattern": "^c[0-9]{1,3}$"
          },
          "text": {
            "type": "string",
            "maxLength": 300,
            "description": "Observable outcome, not an implementation step"
          },
          "verify": {
            "enum": [
              "test",
              "e2e",
              "review",
              "manual"
            ]
          },
          "verifyHint": {
            "type": "string",
            "maxLength": 300,
            "description": "Command, test name or check the verifier will use"
          },
          "passes": {
            "type": "boolean",
            "description": "Only verifiers (test gate, reviewer, user) may flip this; text/id edits are lead/user only"
          },
          "passedBy": {
            "type": "string",
            "description": "taskId:gate|review|user — who confirmed it"
          },
          "pinnedByUser": {
            "type": "boolean"
          }
        }
      }
    }
  }
} as const;

export const TASK_GRAPH_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "oma/task-graph/v1",
  "title": "Planner output: tasks for one goal (plan-12 §3.1–3.3). Written by the lead/planner next to its result file (<agent>--<N>-plan.json); the server validates, then stores .oma/ledger/<goalId>.plan.json before queueing.",
  "type": "object",
  "required": [
    "goalId",
    "tier",
    "tasks"
  ],
  "additionalProperties": false,
  "properties": {
    "goalId": {
      "type": "string"
    },
    "tier": {
      "enum": [
        "XS",
        "S",
        "M",
        "L"
      ]
    },
    "rev": {
      "type": "integer",
      "minimum": 1,
      "description": "Increments on every replan"
    },
    "replanReason": {
      "type": "string",
      "maxLength": 600
    },
    "neededRoles": {
      "type": "array",
      "items": {
        "type": "string"
      },
      "description": "Catalogue roles the plan uses that the office may not have yet (triggers add-specialist, D84)"
    },
    "tasks": {
      "type": "array",
      "minItems": 1,
      "maxItems": 25,
      "items": {
        "type": "object",
        "required": [
          "id",
          "title",
          "role",
          "covers",
          "size",
          "deps",
          "objective",
          "boundaries",
          "doneCriteria"
        ],
        "additionalProperties": false,
        "properties": {
          "id": {
            "type": "string",
            "pattern": "^[a-z0-9][a-z0-9-]{1,40}$"
          },
          "title": {
            "type": "string",
            "maxLength": 120
          },
          "role": {
            "type": "string",
            "pattern": "^[a-z][a-z0-9-]{1,30}$"
          },
          "covers": {
            "type": "array",
            "items": {
              "type": "string",
              "pattern": "^c[0-9]{1,3}$"
            },
            "minItems": 1
          },
          "owns": {
            "type": "array",
            "items": {
              "type": "string",
              "maxLength": 200
            },
            "description": "Repo-relative globs this task may write. Required for write roles; empty for read-only roles"
          },
          "reads": {
            "type": "array",
            "items": {
              "type": "string",
              "maxLength": 200
            }
          },
          "size": {
            "enum": [
              "S",
              "M"
            ],
            "description": "L is not allowed: split it"
          },
          "effort": {
            "type": "object",
            "additionalProperties": false,
            "properties": {
              "toolCalls": {
                "type": "integer",
                "minimum": 1,
                "maximum": 200
              },
              "minutes": {
                "type": "integer",
                "minimum": 1,
                "maximum": 90
              }
            }
          },
          "deps": {
            "type": "array",
            "items": {
              "type": "string"
            }
          },
          "changesInterface": {
            "type": "boolean",
            "description": "True if it changes a signature/schema/API others use; such tasks must precede their users"
          },
          "contract": {
            "type": "boolean",
            "description": "Contract step before implementation (default: size M or any covered criterion with verify=e2e)"
          },
          "feature": {
            "type": "string",
            "maxLength": 60
          },
          "objective": {
            "type": "string",
            "maxLength": 600
          },
          "outputFormat": {
            "type": "string",
            "maxLength": 300,
            "description": "Extra to the shared two-layer result format, e.g. the role's produces"
          },
          "toolsHint": {
            "type": "string",
            "maxLength": 300
          },
          "boundaries": {
            "type": "string",
            "maxLength": 600,
            "description": "What not to touch / not to do"
          },
          "doneCriteria": {
            "type": "string",
            "maxLength": 600
          }
        }
      }
    }
  }
} as const;

export const PROGRESS_LEDGER_SCHEMA = {
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "$id": "oma/progress-ledger/v1",
  "title": "Progress ledger, server-written each tick (plan-12 §3.5, D85). .oma/ledger/<goalId>.progress.json",
  "type": "object",
  "required": [
    "goalId",
    "planRev",
    "criteriaPassed",
    "criteriaTotal",
    "rounds",
    "stallRounds",
    "replans",
    "state"
  ],
  "properties": {
    "goalId": {
      "type": "string"
    },
    "planRev": {
      "type": "integer"
    },
    "criteriaPassed": {
      "type": "integer"
    },
    "criteriaTotal": {
      "type": "integer"
    },
    "merged": {
      "type": "integer"
    },
    "rounds": {
      "type": "integer",
      "description": "Task completions + failures since goal start"
    },
    "stallRounds": {
      "type": "integer",
      "description": "Rounds since criteriaPassed or merged last increased"
    },
    "replans": {
      "type": "integer"
    },
    "replanCap": {
      "type": "integer"
    },
    "failuresByCriterion": {
      "type": "object",
      "additionalProperties": {
        "type": "integer"
      }
    },
    "state": {
      "enum": [
        "planning",
        "preview",
        "running",
        "stalled",
        "replanning",
        "escalated",
        "verifying",
        "done"
      ]
    },
    "next": {
      "type": "array",
      "items": {
        "type": "object",
        "properties": {
          "taskId": {
            "type": "string"
          },
          "assignee": {
            "type": "string"
          }
        }
      }
    },
    "escalation": {
      "type": "string",
      "description": "Fixed reason code: replan-cap|criteria-conflict|permission-widen|task-3-fails|budget-80"
    }
  }
} as const;

/** `.oma/ledger/<goalId>.md` 첫 내용 (task-ledger.template.md) */
export const TASK_LEDGER_TEMPLATE = "# Task Ledger — <goalId>\n<!-- plan-12 §3.4 (D85). Lead-maintained. Agent-written lines are untrusted: the server wraps excerpts in the sec-10/11 untrusted delimiter when attaching them to instructions. Excerpt sent with every instruction: \"Decisions\" + \"Facts\", max 40 lines. -->\ngoal: <one line>\ntier: <XS|S|M|L>   plan rev: <n>\n\n## Facts (verified, with source)\n- <fact> — source: <file:line | test name | taskId result>\n\n## Guesses (need verification)\n- <guess> — verify by: <how>\n\n## Decisions (interfaces, names, approaches — and why)\n- D<k>: <decision> — why: <reason> — by: <lead|user|taskId>   <!-- by: user = pinned, replanning must not override -->\n\n## Plan (current task graph summary)\n- <taskId> [role, size, owns] → covers <c#…> — <status>\n\n## Open needs-decision\n- <item> — from <taskId>\n";
