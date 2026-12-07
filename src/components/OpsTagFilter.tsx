import { opsUpdateTagStyle, type OpsTagFilterChip } from '@/lib/ops-updates';

export default function OpsTagFilter({
  chips,
  selected,
  onToggle,
}: {
  chips: OpsTagFilterChip[];
  selected: string[];
  onToggle: (tag: string) => void;
}) {
  return (
    <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="標籤">
      {chips.map((chip) => {
        const all = chip.tag === '全部';
        const active = all ? selected.length === 0 : selected.includes(chip.tag);
        const color = all ? undefined : opsUpdateTagStyle(chip.tag);
        return (
          <button
            key={chip.tag}
            type="button"
            aria-pressed={active}
            onClick={() => onToggle(chip.tag)}
            className={`inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1 text-sm font-bold leading-5 ${
              active ? 'ring-2 ring-gray-900 ring-offset-1' : ''
            }`}
            style={
              all
                ? {
                    color: active ? '#ffffff' : '#374151',
                    backgroundColor: active ? '#111827' : '#ffffff',
                    borderColor: active ? '#111827' : '#d1d5db',
                  }
                : {
                    color: color?.color,
                    backgroundColor: active ? color?.backgroundColor : '#ffffff',
                    borderColor: color?.color,
                  }
            }
          >
            <span>{chip.tag}</span>
            <span className="tabular-nums text-xs font-semibold opacity-80">{chip.count}</span>
          </button>
        );
      })}
    </div>
  );
}
