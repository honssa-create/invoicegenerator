import {
  OPS_QUANTITY_TEXT_STYLE,
  OPS_SHIP_FOCUS_LABEL,
  opsShipWindow,
  opsUpdateTagStyle,
  type OpsFeedDay,
} from '@/lib/ops-updates';

const FEED_COLS = 'sm:grid-cols-[7.25rem_5.25rem_12rem_9rem_minmax(0,1fr)_4.25rem]';

function SourceLink({ href, label }: { href: string; label: string }) {
  if (!href) return <span className="text-gray-400">—</span>;
  return (
    <a href={href} target="_blank" rel="noreferrer" className="font-medium text-brand-700 hover:underline">
      {label}
    </a>
  );
}

function ShipMark({ shipDate, today }: { shipDate: string; today: string }) {
  const window = opsShipWindow(shipDate, today);
  if (!window) return null;
  const todayShip = window === 'today';
  return (
    <span
      className="ml-2 inline-flex items-center rounded px-1.5 py-0.5 align-middle text-xs font-bold leading-4"
      style={
        todayShip
          ? { color: '#ffffff', backgroundColor: '#111827' }
          : { color: '#1E3A8A', backgroundColor: '#DBEAFE' }
      }
    >
      {OPS_SHIP_FOCUS_LABEL[window]}
    </span>
  );
}

function TagList({ tags }: { tags: string[] }) {
  if (!tags.length) return <span className="text-gray-400">—</span>;
  return (
    <span className="flex flex-wrap gap-1">
      {tags.map((tag) => (
        <span
          key={tag}
          className="inline-flex items-center rounded px-1.5 py-0.5 text-xs font-bold leading-4"
          style={opsUpdateTagStyle(tag)}
        >
          {tag}
        </span>
      ))}
    </span>
  );
}

/** Colleague-facing update list: one row per order per day, with a tag column. */
export default function OpsUpdateFeed({ days, today }: { days: OpsFeedDay[]; today?: string }) {
  return (
    <div>
      <div className={`hidden gap-3 border-b border-gray-100 px-5 py-2 text-xs font-medium text-gray-400 sm:grid ${FEED_COLS}`}>
        <span>時間</span>
        <span>類別</span>
        <span>單號／客人</span>
        <span>標籤</span>
        <span>更新</span>
        <span>ClickUp</span>
      </div>
      {days.map((day) => (
        <div key={day.date}>
          <div className="bg-gray-50 px-4 py-2 text-sm font-semibold text-gray-900 sm:px-5">{day.heading}</div>
          {day.rows.map((row) => (
            <article key={row.key} className="border-b border-gray-100 px-4 py-3 sm:px-5">
              <div className={`flex flex-col gap-1 text-sm sm:grid sm:items-start sm:gap-3 ${FEED_COLS}`}>
                <span className="whitespace-nowrap tabular-nums text-gray-700">{row.time || '—'}</span>
                <span className="text-gray-800">{row.category}</span>
                <span className="font-medium text-gray-900">
                  {row.orderLabel}
                  <ShipMark shipDate={row.shipDate} today={today || ''} />
                </span>
                <TagList tags={row.tags} />
                <div className="min-w-0 space-y-1">
                  {row.sample && (
                    <span className="mr-2 rounded bg-amber-100 px-1.5 py-0.5 text-xs text-amber-900">示例</span>
                  )}
                  {row.lines.map((line) => (
                    <p key={line.key} className="break-words leading-5 text-gray-800">
                      {row.lines.length > 1 && <span className="mr-1.5 text-gray-300">·</span>}
                      {line.emphasize ? (
                        <span style={OPS_QUANTITY_TEXT_STYLE}>{line.text}</span>
                      ) : (
                        line.text
                      )}
                    </p>
                  ))}
                </div>
                <span className="shrink-0">
                  {row.category === 'WEDDING' ? <SourceLink href={row.sourceUrl} label="ClickUp" /> : <span className="text-gray-400">—</span>}
                </span>
              </div>
            </article>
          ))}
        </div>
      ))}
    </div>
  );
}
