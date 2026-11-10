// eval/natural.mjs가 비교하는 프롬프트들.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPolishPrompt, buildSystemPrompt } from '../../host/prompt.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** 번역투 규칙을 넣기 전의 프롬프트(v5). 기준선으로 쓰려고 파일로 얼려 두었다. */
export const v5 = (tone) => readFileSync(join(here, `prompt-v5.${tone}.txt`), 'utf8');

/** 지금 host/prompt.mjs에 들어 있는 프롬프트 */
export const current = (tone) => buildSystemPrompt('ko', { tone });

/**
 * 번역 뒤에 한 번 더 다듬는 호출의 프롬프트(제품의 "한 번 더 다듬기" 설정과 같은 것).
 * 따로 떼어 둔 문단 10개에서는 프롬프트 한 번과 10승 10패였고 시간과 출력 토큰은 두 배였다.
 * 다만 "X가 Y에 대해 무언가를 알려 준다" 같은 문장은 이 호출을 거쳐야 꾸준히 풀렸다(같은 초안 5개 중 5개).
 * "about → ~에 대해" 규칙을 따로 더한 후보도 시험했지만 나아지지 않아(5개 중 4개) 넣지 않았다.
 */
export const polish = (tone) => buildPolishPrompt('ko', { tone });

export const POLISH = { polish };

export const PROMPTS = { v5, current };
