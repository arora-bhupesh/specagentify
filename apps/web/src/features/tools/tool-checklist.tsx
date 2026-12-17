import { useId, useState } from 'react';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';

/** Search and tick tools. The caller labels what ticking means. */
export function ToolChecklist({
  tools,
  loading,
  picks,
  disabled = false,
  searchLabel = 'Search tools',
  onChange,
}: {
  tools: Array<{ id: string; wireName: string; description: string }>;
  loading: boolean;
  picks: string[];
  disabled?: boolean;
  searchLabel?: string;
  onChange: (picks: string[]) => void;
}) {
  const [query, setQuery] = useState('');
  const searchId = useId();
  const picked = new Set(picks);
  const q = query.trim().toLowerCase();
  const shown = q
    ? tools.filter(
        (t) =>
          t.wireName.toLowerCase().includes(q) ||
          t.description.toLowerCase().includes(q),
      )
    : tools;
  return (
    <>
      <div className="space-y-1">
        <Label htmlFor={searchId}>{searchLabel}</Label>
        <Input id={searchId} value={query} onChange={(e) => setQuery(e.target.value)} />
      </div>
      {loading ? (
        <Skeleton className="h-24 w-full" aria-label="Loading tools" />
      ) : (
        <ul className="max-h-72 divide-y overflow-y-auto rounded-md border">
          {shown.map((tool) => (
            <li key={tool.id} className="px-3 py-1.5">
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  className="size-4"
                  checked={picked.has(tool.id)}
                  disabled={disabled}
                  onChange={(e) =>
                    onChange(
                      e.target.checked
                        ? [...picks, tool.id]
                        : picks.filter((id) => id !== tool.id),
                    )
                  }
                />
                <code className="truncate text-xs">{tool.wireName}</code>
              </label>
            </li>
          ))}
          {shown.length === 0 && (
            <li className="px-3 py-2 text-muted-foreground">No tools match.</li>
          )}
        </ul>
      )}
    </>
  );
}
