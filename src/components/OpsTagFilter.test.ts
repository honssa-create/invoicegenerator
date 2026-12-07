import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import OpsTagFilter from './OpsTagFilter';

describe('OpsTagFilter', () => {
  it('renders wrapping chips with colors and row counts', () => {
    const html = renderToStaticMarkup(
      createElement(OpsTagFilter, {
        chips: [
          { tag: '全部', count: 3 },
          { tag: '加單', count: 1 },
          { tag: '入帳', count: 1 },
        ],
        selected: ['加單', '入帳'],
        onToggle: () => undefined,
      }),
    );
    expect(html).toContain('全部');
    expect(html).toContain('加單');
    expect(html).toContain('入帳');
    expect(html).toContain('>3<');
    expect(html).toContain('color:#c00');
    expect(html).toContain('color:#EF6C00');
    expect(html).toContain('flex-wrap');
    expect(html).toContain('aria-pressed="true"');
  });
});
