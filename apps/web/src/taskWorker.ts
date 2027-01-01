import type { AgentState, Task } from '@oma/shared';
import { herdrName } from './agentRole.ts';

/**
 * dev-91: the name of the worker a task is given to, the same everywhere (board card, task panel, graph, dashboard).
 * The live agent behind `assignee` wins (its pane name, with the -N suffix, else its name); the name stored on the task
 * (`assigneeName`, written when it was handed off) is only the fallback for an agent that has gone, so a stale or copied
 * name never shows another worker. undefined when the task has no worker yet
 */
export function taskWorkerName(task: Pick<Task, 'assignee' | 'assigneeName'>, agents: Readonly<Record<string, AgentState>>): string | undefined {
  const a = task.assignee ? agents[task.assignee] : undefined;
  return (a && (herdrName(a) ?? a.name)) || task.assigneeName || task.assignee || undefined;
}
