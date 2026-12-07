import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import OpsUpdateFeed from './OpsUpdateFeed';
import { buildOpsFeed, type OpsBoardRow } from '@/lib/ops-updates';

const ADDRESS =
  '63883025 banquet duty 118-130 NATHAN ROAD, TSIMSHATSUI, KOWLOON HONG KONG 美麗華酒店18樓 4號宴會廳';

function gift(partial: Partial<OpsBoardRow> & Pick<OpsBoardRow, 'key' | 'tag' | 'headline'>): OpsBoardRow {
  return {
    source: 'gift',
    orderId: 94,
    orderNumber: 'z94v8egmu5',
    name: 'Yam Ching & Jacky Lam',
    date: '2026-12-07',
    sourceUrl: 'https://app.clickup.com/t/z94v8egmu5',
    localUrl: '/orders/94',
    tone: 'plain',
    ...partial,
  };
}

describe('OpsUpdateFeed', () => {
  it('renders one grouped row for the same order, with colored tags and a red 加單 line', () => {
    const days = buildOpsFeed({
      giftRows: [
        gift({
          key: 'addr',
          tag: '改地址',
          headline: `地址改為：${ADDRESS}`,
          tone: 'change',
          eventTime: '14:17',
        }),
        gift({
          key: 'new',
          orderNumber: '#z94v8egmu5',
          tag: '新訂單',
          headline: '新回禮訂單',
          eventTime: '13:02',
        }),
        gift({
          key: 'qty',
          orderId: 95,
          orderNumber: '12274',
          name: 'Ms Leung',
          tag: '改數量',
          headline: '加單 35樽 65→100樽（味道確認桂花）',
          sourceUrl: 'https://app.clickup.com/t/z94x8ecq8m',
          eventTime: '10:00',
          tone: 'change',
        }),
      ],
      reschedules: [],
      today: '2026-12-07',
      chip: 'gift',
    });

    const html = renderToStaticMarkup(createElement(OpsUpdateFeed, { days }));
    expect(days[0].rows).toHaveLength(2);
    expect(html).toContain('標籤');
    expect(html).toContain('13:02–14:17');
    expect(html).toContain('新回禮訂單');
    expect(html).toContain(ADDRESS);
    expect(html.match(/Yam Ching &amp; Jacky Lam/g)).toHaveLength(1);
    expect(html).toContain('color:#2E7D32');
    expect(html).toContain('color:#1565C0');
    expect(html).toContain('color:#c00');
    expect(html).toContain('font-weight:700');
    expect(html).toContain('加單 35樽（65→100）');
    expect(html).toContain('味道確認桂花');
    expect(html).toContain('color:#5E35B1');
    expect(html).not.toContain('更新咗咩');
  });
});
