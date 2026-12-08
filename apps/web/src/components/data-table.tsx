import type { ReactNode } from 'react';
import { Skeleton } from '@/components/ui/skeleton';
import { cn } from '@/lib/utils';

export type Column<T> = {
  id: string;
  header: ReactNode;
  cell: (row: T) => ReactNode;
  className?: string;
  /** Hide on narrow screens. */
  hideOnMobile?: boolean;
};

type DataTableProps<T> = {
  /** Accessible table name. */
  label: string;
  columns: Column<T>[];
  rows: T[] | undefined;
  getRowId: (row: T) => string;
  loading?: boolean;
  /** Rendered instead of the table when there are no rows. */
  empty?: ReactNode;
  /** Shown under the table (e.g. "Load more"). */
  footer?: ReactNode;
  skeletonRows?: number;
};

/**
 * Semantic table with skeleton loading and an empty slot. Rows link through
 * a cell (keyboard-accessible links) rather than click handlers on <tr>.
 */
export function DataTable<T>({
  label,
  columns,
  rows,
  getRowId,
  loading = false,
  empty,
  footer,
  skeletonRows = 4,
}: DataTableProps<T>) {
  if (!loading && rows && rows.length === 0 && empty) return <>{empty}</>;

  const hidden = (column: Column<T>) =>
    column.hideOnMobile ? 'hidden md:table-cell' : '';

  return (
    <div className="overflow-hidden rounded-lg border">
      <div className="overflow-x-auto">
        <table className="w-full caption-bottom text-sm" aria-busy={loading}>
          <caption className="sr-only">{label}</caption>
          <thead className="bg-muted/50">
            <tr>
              {columns.map((column) => (
                <th
                  key={column.id}
                  scope="col"
                  className={cn(
                    'h-10 px-4 text-left align-middle text-xs font-medium uppercase tracking-wide text-muted-foreground',
                    hidden(column),
                    column.className,
                  )}
                >
                  {column.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {loading
              ? Array.from({ length: skeletonRows }, (_, index) => (
                  <tr key={index} className="border-t">
                    {columns.map((column) => (
                      <td key={column.id} className={cn('px-4 py-3', hidden(column))}>
                        <Skeleton className="h-4 w-3/4" />
                      </td>
                    ))}
                  </tr>
                ))
              : rows?.map((row) => (
                  <tr
                    key={getRowId(row)}
                    className="border-t transition-colors hover:bg-muted/40"
                  >
                    {columns.map((column) => (
                      <td
                        key={column.id}
                        className={cn(
                          'px-4 py-3 align-middle',
                          hidden(column),
                          column.className,
                        )}
                      >
                        {column.cell(row)}
                      </td>
                    ))}
                  </tr>
                ))}
          </tbody>
        </table>
      </div>
      {footer && <div className="border-t p-2">{footer}</div>}
    </div>
  );
}
