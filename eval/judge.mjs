// 두 번역을 A/B로 가려서 채점자 모델에게 묻는 절차. eval/natural.mjs와 eval/subs.mjs가 같이 쓴다.
// 두 평가의 수치가 같은 방법으로 나오도록, 자리 섞기와 답 읽기, 승패 환산은 여기에만 둔다.

/**
 * 항목마다 후보(variant)와 기준(base)을 A/B 자리에 섞어 두 번 묻는다. 두 번째 판에서는 자리를 전부 뒤집어서
 * 자리에 따른 편향이 상쇄된다.
 * @param {object} o
 * @param {{ run: Function }} o.pool
 * @param {string} o.model 채점자 모델
 * @param {string} o.system 채점 프롬프트. 항목마다 { id, errors_a, errors_b, error_notes, [axis], overall }를 JSON 배열로 답하게 한다
 * @param {{ id: string }[]} o.items
 * @param {(item: object, variantIsA: boolean) => string} o.render 항목 하나를 <item>으로 쓴다
 * @param {string} o.axis 종합(overall)과 함께 묻는 기준의 이름. 답과 결과 행에서 이 이름을 쓴다
 * @returns {Promise<object[]>} 판정 행. 항목마다 두 개
 */
export async function judgeAB({ pool, model, system, items, render, axis }) {
  const rounds = await Promise.all(
    [0, 1].map(async (round) => {
      const variantIsA = items.map((_, i) => (i + round) % 2 === 0);
      const msg = items.map((item, i) => render(item, variantIsA[i])).join('\n');
      for (let attempt = 0; ; attempt++) {
        const r = await pool.run({ model, effort: 'medium', system }, msg);
        try {
          const rows = JSON.parse(r.text.slice(r.text.indexOf('['), r.text.lastIndexOf(']') + 1));
          if (rows.length !== items.length) throw new Error('row count mismatch');
          return rows.map((row, i) => {
            const side = (v) => (v === 'tie' ? 'tie' : (v === 'A') === variantIsA[i] ? 'variant' : 'base');
            return {
              id: items[i].id,
              [axis]: side(row[axis]),
              overall: side(row.overall),
              errorsVariant: variantIsA[i] ? row.errors_a : row.errors_b,
              errorsBase: variantIsA[i] ? row.errors_b : row.errors_a,
              notes: row.error_notes || '',
              variantWas: variantIsA[i] ? 'A' : 'B',
            };
          });
        } catch (err) {
          if (attempt >= 1) throw new Error(`judge output not parseable: ${err.message}\n${r.text.slice(0, 300)}`);
        }
      }
    }),
  );
  return rounds.flat();
}

/** 판정 행을 후보 기준의 승-무-패로 센다. */
export const tally = (rows, key) => ({ variant: rows.filter((r) => r[key] === 'variant').length, tie: rows.filter((r) => r[key] === 'tie').length, base: rows.filter((r) => r[key] === 'base').length });

/** 판정 행의 오역·누락 수를 더한다. key는 errorsVariant 또는 errorsBase */
export const errorCount = (rows, key) => rows.reduce((n, r) => n + (r[key] || 0), 0);
