import { setLang } from './i18n/index.ts';

// 기존 테스트는 한국어 문구를 기대한다 (기본 언어는 navigator에 따름). 영어는 i18n.test.ts에서 따로 본다
setLang('ko', false);
