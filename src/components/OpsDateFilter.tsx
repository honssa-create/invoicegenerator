import type { OpsDateFilter } from '@/lib/ops-updates';
import { opsDateFilterActive } from '@/lib/ops-updates';

export default function OpsDateFilterBar({
  filter,
  today,
  yesterday,
  onChange,
}: {
  filter: OpsDateFilter | null;
  today: string;
  yesterday: string;
  onChange: (next: OpsDateFilter | null) => void;
}) {
  const active = opsDateFilterActive(filter);
  const from = filter?.from || '';
  const to = filter?.to || '';

  const todayActive = active && from === today && to === today;
  const yesterdayActive = active && from === yesterday && to === yesterday;

  return (
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="更新日期">
      <span className="text-sm font-medium text-gray-600">日期</span>
      <button
        type="button"
        aria-pressed={todayActive}
        onClick={() => onChange(todayActive ? null : { from: today, to: today })}
        className={`inline-flex items-center rounded-full border px-3 py-1 text-sm font-bold ${
          todayActive ? 'ring-2 ring-gray-900 ring-offset-1' : ''
        }`}
        style={{
          color: todayActive ? '#ffffff' : '#374151',
          backgroundColor: todayActive ? '#111827' : '#ffffff',
          borderColor: todayActive ? '#111827' : '#d1d5db',
        }}
      >
        今日
      </button>
      <button
        type="button"
        aria-pressed={yesterdayActive}
        onClick={() => onChange(yesterdayActive ? null : { from: yesterday, to: yesterday })}
        className={`inline-flex items-center rounded-full border px-3 py-1 text-sm font-bold ${
          yesterdayActive ? 'ring-2 ring-gray-900 ring-offset-1' : ''
        }`}
        style={{
          color: yesterdayActive ? '#ffffff' : '#374151',
          backgroundColor: yesterdayActive ? '#111827' : '#ffffff',
          borderColor: yesterdayActive ? '#111827' : '#d1d5db',
        }}
      >
        昨日
      </button>
      <label className="inline-flex items-center gap-1 text-sm text-gray-600">
        <span className="sr-only">由</span>
        <input
          type="date"
          value={from}
          onChange={(event) => {
            const nextFrom = event.target.value;
            if (!nextFrom) {
              onChange(null);
              return;
            }
            const nextTo = to && to >= nextFrom ? to : nextFrom;
            onChange({ from: nextFrom, to: nextTo });
          }}
          className="rounded-lg border border-gray-300 px-2 py-1 text-sm outline-none focus:border-gray-900"
          aria-label="日期由"
        />
      </label>
      <span className="text-sm text-gray-400">至</span>
      <label className="inline-flex items-center gap-1 text-sm text-gray-600">
        <span className="sr-only">至</span>
        <input
          type="date"
          value={to}
          min={from || undefined}
          onChange={(event) => {
            const nextTo = event.target.value;
            if (!nextTo && !from) {
              onChange(null);
              return;
            }
            if (!nextTo && from) {
              onChange({ from, to: from });
              return;
            }
            const nextFrom = from && from <= nextTo ? from : nextTo;
            onChange({ from: nextFrom, to: nextTo });
          }}
          className="rounded-lg border border-gray-300 px-2 py-1 text-sm outline-none focus:border-gray-900"
          aria-label="日期至"
        />
      </label>
      {active && (
        <button
          type="button"
          onClick={() => onChange(null)}
          className="rounded-full border border-gray-300 px-2 py-0.5 text-xs font-semibold text-gray-600 hover:bg-gray-50"
          aria-label="清除日期篩選"
        >
          清除
        </button>
      )}
    </div>
  );
}