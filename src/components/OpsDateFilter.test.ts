import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import OpsDateFilterBar from './OpsDateFilter';

describe('OpsDateFilterBar', () => {
  it('renders date shortcuts and range inputs', () => {
    const html = renderToStaticMarkup(
      createElement(OpsDateFilterBar, {
        filter: { from: '2026-12-06', to: '2026-12-07' },
        today: '2026-12-07',
        yesterday: '2026-12-06',
        onChange: () => undefined,
      }),
    );
    expect(html).toContain('今日');
    expect(html).toContain('昨日');
    expect(html).toContain('清除');
    expect(html).toContain('type="date"');
    expect(html).toContain('value="2026-12-06"');
    expect(html).toContain('value="2026-12-07"');
    expect(html).toContain('aria-label="更新日期"');
  });
});