import type { RoleDef } from '@oma/shared';
import { CATALOG_FILES } from './catalogFiles.ts';
import { parseRole } from './roleFile.ts';

/**
 * 내장 전문가 카탈로그 (plan-12 §2.2, D83/D84). 앱에 포함되고, 오피스에 추가할 때 `.oma/roles/<name>.md`로 복사한다
 * (프로젝트 사본이 우선). 본문은 영어 — 작업자 언어는 lang 값으로만 바꾼다 (프리셋과 같음).
 */

/** 카탈로그 역할 이름 (파일 이름 순) */
export const CATALOG_ROLE_NAMES: readonly string[] = Object.keys(CATALOG_FILES).map((f) => f.replace(/\.md$/, ''));

/** 카탈로그 파일 원문 (`.oma/roles/`에 복사할 내용). 없으면 undefined */
export const catalogFileText = (name: string): string | undefined => CATALOG_FILES[`${name}.md`];

/** 카탈로그 역할 전부 (lang = 작업자 언어). 파싱 오류가 있는 파일은 빠진다 (테스트가 0개임을 보장) */
export function catalogRoles(lang = 'en'): RoleDef[] {
  return Object.entries(CATALOG_FILES).flatMap(([file, text]) => {
    const { role } = parseRole(text, { file, defaultLang: lang });
    return role ? [{ ...role, lang }] : [];
  });
}
