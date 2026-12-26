export type TaskStatus = 'pending' | 'running' | 'done' | 'failed';

/** 하네스가 만들고 그래프 뷰가 그리는 작업 단위. */
export interface Task {
  id: string;
  title: string;
  /** 먼저 끝나야 하는 Task id 목록 */
  deps: string[];
  /** 담당 agentId */
  assignee?: string;
  status: TaskStatus;
  detail?: string;
}
