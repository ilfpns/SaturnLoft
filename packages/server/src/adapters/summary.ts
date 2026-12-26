import { basename } from 'node:path';

export const SUMMARY_MAX = 60;

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 한 줄로 접고 길면 자른다. */
export function oneLine(s: string, max = SUMMARY_MAX): string {
  const flat = s.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

const FILE_TOOLS = new Set(['Read', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit']);

/** 도구 입력에서 사람이 알아볼 만한 한 줄을 뽑는다. Bash는 command, 파일 도구는 파일명, 그 외엔 첫 문자열 필드. */
export function summarizeToolInput(tool: string, input: unknown): string | undefined {
  if (!isRecord(input)) return undefined;
  if (tool === 'Bash' && typeof input.command === 'string') return oneLine(input.command);
  if (FILE_TOOLS.has(tool)) {
    const p = input.file_path ?? input.notebook_path;
    if (typeof p === 'string' && p) return oneLine(basename(p));
  }
  const first = Object.values(input).find((v): v is string => typeof v === 'string' && v.trim() !== '');
  return first ? oneLine(first) : undefined;
}

/** `<도구>: <요약>` 또는 요약이 없으면 도구 이름만. */
export function toolDetail(tool: string, input: unknown): string {
  const summary = summarizeToolInput(tool, input);
  return summary ? `${tool}: ${summary}` : tool;
}
