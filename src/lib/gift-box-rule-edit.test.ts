import { describe, expect, it } from 'vitest';
import {
  GIFT_BOX_BOMS,
  finishedBomLine,
  finishedSku,
  parseFinishedSku,
  replaceGiftBoxBom,
} from './kitchen-bom';

describe('gift-box rule edits use the stored BOM', () => {
  it('reads each box from the existing BOM and writes a size change back into that same list', () => {
    const star = GIFT_BOX_BOMS.star_gold;
    expect(star).toEqual([{ kind: 'finished', sku: finishedSku('75g_big_belly', 'osmanthus'), qty: 3 }]);
    const parsed = parseFinishedSku(star[0].kind === 'finished' ? star[0].sku : '');
    expect(parsed).toEqual({ capacity: '75g_big_belly', flavor: 'osmanthus' });

    const changed = finishedBomLine('45g', parsed!.flavor, star[0].qty);
    const next = replaceGiftBoxBom(GIFT_BOX_BOMS, 'star_gold', [changed]);
    expect(next.star_gold).toEqual([{ kind: 'finished', sku: finishedSku('45g', 'osmanthus'), qty: 3 }]);
    expect(next.star_silver).toBe(GIFT_BOX_BOMS.star_silver);
    expect(GIFT_BOX_BOMS.star_gold[0]).toEqual({
      kind: 'finished',
      sku: finishedSku('75g_big_belly', 'osmanthus'),
      qty: 3,
    });
  });

  it('changes the flavor inside a box without adding a second contents copy', () => {
    const line = GIFT_BOX_BOMS.pink_osmanthus[1];
    expect(line.kind).toBe('finished');
    if (line.kind !== 'finished') return;
    const parsed = parseFinishedSku(line.sku);
    const changed = finishedBomLine(parsed!.capacity, 'red_date', line.qty);
    const next = replaceGiftBoxBom(GIFT_BOX_BOMS, 'pink_osmanthus', [GIFT_BOX_BOMS.pink_osmanthus[0], changed]);
    expect(next.pink_osmanthus).toHaveLength(2);
    expect(next.pink_osmanthus[1]).toEqual({ kind: 'finished', sku: finishedSku('75g', 'red_date'), qty: 3 });
    expect(Object.keys(next).sort()).toEqual(Object.keys(GIFT_BOX_BOMS).sort());
  });
});
