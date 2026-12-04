import React from 'react';

interface TableSkeletonProps {
  /** Real column headings, so the table keeps its shape while rows load. */
  headers: string[];
  rows?: number;
  /** Tailwind min-width class matching the loaded table, e.g. "min-w-[860px]". */
  minWidthClass?: string;
  /** Render an avatar plus two text lines in the first column, as in people tables. */
  leadingAvatar?: boolean;
  /** Right-align the last column, as an actions column is in the loaded table. */
  trailingActions?: boolean;
  /** Screen-reader announcement, e.g. "Loading users…". */
  label: string;
}

// Varying widths read as content rather than a uniform grid of bars.
const CELL_WIDTHS = ['w-20', 'w-16', 'w-24', 'w-14', 'w-20', 'w-16'];

/**
 * Table placeholder shown while the first page loads. Compared with a centred spinner it keeps
 * the headings, row height and page height stable, so the table does not jump when data arrives.
 */
export function TableSkeleton({
  headers,
  rows = 8,
  minWidthClass = '',
  leadingAvatar = false,
  trailingActions = false,
  label,
}: TableSkeletonProps) {
  return (
    <div className="table-scroll" role="status" aria-live="polite" aria-busy="true">
      <span className="sr-only">{label}</span>
      <table aria-hidden="true" className={`data-table ${minWidthClass}`}>
        <thead>
          <tr>
            {headers.map((header, i) => (
              <th
                key={header}
                scope="col"
                className={`${i === 0 ? 'pl-5' : ''} ${i === headers.length - 1 ? 'pr-5' : ''} ${
                  trailingActions && i === headers.length - 1 ? 'text-right' : ''
                }`}
              >
                {header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: rows }, (_, row) => (
            <tr key={row} className="hover:bg-transparent">
              {headers.map((header, col) => (
                <td
                  key={header}
                  className={`${col === 0 ? 'pl-5' : ''} ${col === headers.length - 1 ? 'pr-5' : ''}`}
                >
                  {col === 0 && leadingAvatar ? (
                    <div className="flex items-center gap-3">
                      <span className="skeleton h-9 w-9 shrink-0 rounded-lg" />
                      <div className="space-y-1.5">
                        <span className="skeleton block h-3 w-32" />
                        <span className="skeleton block h-2.5 w-44" />
                      </div>
                    </div>
                  ) : trailingActions && col === headers.length - 1 ? (
                    <span className="skeleton ml-auto block h-8 w-24" />
                  ) : (
                    <span
                      className={`skeleton block h-3 ${CELL_WIDTHS[(row + col) % CELL_WIDTHS.length]}`}
                    />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
