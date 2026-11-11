// 번역에 쓸 수 있는 LLM 서비스 목록. 서비스 하나가 파일 하나다.
//
// provider 모듈이 내보내는 것
//   id, label     'codex', 'ChatGPT'. label은 팝업에 보이는 서비스 이름이다
//   cli           { name, product, login, env }. 설치와 로그인 안내문에 쓰인다. env는 설치 스크립트가 경로를 박아 두는 변수 이름.
//                 CLI 없이 도는 서비스(chatgpt.mjs)는 null
//   connect       { label, usage? }. 팝업의 연결 버튼. 누르면 백엔드의 login()이 돈다. 호스트가 로그인을 시작해 줄 수 없으면 null
//   note          팝업에서 이 서비스를 골랐을 때 보여 줄 주의 (선택)
//   find()        CLI의 절대 경로, 없으면 null. CLI가 필요 없으면 아무 값
//   create(opts)  백엔드 (cli.mjs의 CliPool 참고)
//
// 로그인은 늘 그 회사의 공식 경로로 한다. CLI 서비스는 CLI의 로그인 명령이 토큰을 받아 보관하고,
// ChatGPT는 OpenAI가 외부 앱용으로 연 OAuth를 쓴다. 다른 회사의 로그인 토큰을 호스트가 직접 받거나 읽지 않는다.
//
// 새 서비스를 더하려면 파일을 만들고 PROVIDERS에 넣은 뒤 `node bench/conformance.mjs --provider <id>`를 통과시킨다.

import { createFakeBackend } from '../translate.mjs';
import { ProviderError } from './cli.mjs';
import * as chatgpt from './chatgpt.mjs';
import * as claude from './claude.mjs';
import * as codex from './codex.mjs';
import * as gemini from './gemini.mjs';

/** 팝업에 이 순서로 나온다. */
export const PROVIDERS = [claude, chatgpt, codex, gemini];
export const DEFAULT_PROVIDER = claude.id;

const fakeModels = (m) => (m.id === DEFAULT_PROVIDER ? claude.MODELS : [{ id: `${m.id}-fast`, label: '가짜 빠름' }, { id: `${m.id}-main`, label: '가짜 기본', default: true }]);
const describeModule = (m, installed) => ({ id: m.id, label: m.label, cli: m.cli || null, connect: m.connect || null, note: m.note || null, installed });

/**
 * @param {object} [o]
 * @param {boolean} [o.fake] 모든 서비스를 모델 없이 도는 가짜 번역기로 바꾼다 (테스트용)
 * @param {object} [o.options] 백엔드를 만들 때 넘길 값 (timeoutMs 등)
 */
export function createRegistry({ fake = false, modules = PROVIDERS, options = {} } = {}) {
  const byId = new Map(modules.map((m) => [m.id, m]));
  const bins = new Map();
  const made = new Map();
  const binOf = (m) => {
    if (!bins.has(m.id)) bins.set(m.id, fake ? 'fake' : m.find());
    return bins.get(m.id);
  };

  /** 그 서비스의 백엔드. 처음 부를 때 만든다. */
  function get(id = DEFAULT_PROVIDER) {
    const m = byId.get(id);
    if (!m) throw new ProviderError('bad_request', `unknown provider: ${id}`);
    if (!made.has(id)) {
      const bin = binOf(m);
      if (!bin) throw new ProviderError('cli_not_found', `${m.cli?.name || m.id} CLI not found`);
      // 가짜 번역기는 기본 서비스에서 "[가]", 다른 서비스에서 "[가:codex]"처럼 표시를 달리해 어느 쪽으로 갔는지 보이게 한다.
      // 가짜 ChatGPT는 연결하기 전 상태로 시작해서 팝업의 연결 버튼을 시험할 수 있게 한다.
      made.set(id, fake ? createFakeBackend({ name: id, tag: id === DEFAULT_PROVIDER ? '' : id, models: fakeModels(m), connected: id !== chatgpt.id }) : m.create({ bin, ...options }));
    }
    return made.get(id);
  }

  return {
    get,
    has: (id) => byId.has(id),
    /** hello에 싣는 가벼운 목록. CLI를 실행하지 않는다. */
    list: () => modules.map((m) => describeModule(m, Boolean(binOf(m)))),
    /** 팝업용 상세. 설치된 CLI마다 버전과 모델 목록을 묻는다. */
    describe: () =>
      Promise.all(
        modules.map(async (m) => {
          const info = { ...describeModule(m, Boolean(binOf(m))), version: null, models: [] };
          if (!info.installed) return info;
          try {
            const backend = get(m.id);
            [info.version, info.models] = await Promise.all([backend.version(), backend.models()]);
          } catch {}
          return info;
        }),
      ),
    dispose() {
      for (const backend of made.values()) backend.dispose();
      made.clear();
    },
  };
}

/** 스크립트에서 서비스 하나만 쓸 때. CLI를 찾지 못해도 만들어 주고, 실행할 때 cli_not_found로 실패한다. */
export function openBackend(id = DEFAULT_PROVIDER, options = {}) {
  const m = PROVIDERS.find((p) => p.id === id);
  if (!m) throw new Error(`unknown provider: ${id} (${PROVIDERS.map((p) => p.id).join(', ')} 가운데 하나)`);
  return m.create({ bin: m.find() || m.cli?.name, ...options });
}
