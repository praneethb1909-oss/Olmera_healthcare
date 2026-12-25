import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { getPaginationRange } from './paginationUtils';

export interface PaginationProps {
  currentPage: number;
  totalItems: number;
  pageSize: number;
  pageSizeOptions?: number[];
  itemLabel?: string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (size: number) => void;
  idPrefix?: string;
  className?: string;
}

export function Pagination({
  currentPage,
  totalItems,
  pageSize,
  pageSizeOptions = [5, 10, 15, 25],
  itemLabel = 'items',
  onPageChange,
  onPageSizeChange,
  idPrefix = 'pagination',
  className = '',
}: PaginationProps) {
  if (totalItems === 0) return null;

  const totalPages = Math.max(1, Math.ceil(totalItems / Math.max(1, pageSize)));
  const safePage = Math.min(Math.max(1, currentPage), totalPages);
  const startIndex = (safePage - 1) * pageSize + 1;
  const endIndex = Math.min(safePage * pageSize, totalItems);
  const tokens = getPaginationRange(safePage, totalPages, 1);

  const selectId = `${idPrefix}-page-size`;
  const singularLabel = itemLabel.endsWith('s') ? itemLabel.slice(0, -1) : itemLabel;
  const resolvedLabel = totalItems === 1 ? singularLabel : itemLabel;

  const navBtnClass = (disabled: boolean) =>
    `min-w-[40px] min-h-[40px] sm:min-w-[38px] sm:min-h-[38px] px-2 rounded-xl border text-xs font-medium inline-flex items-center justify-center transition-all duration-150 ${
      disabled
        ? 'border-[var(--color-line)] text-[var(--color-muted)] opacity-45 cursor-not-allowed bg-transparent'
        : 'border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] hover:bg-[var(--color-surface-subtle)] active:scale-95 cursor-pointer'
    }`;

  return (
    <div
      className={`pt-5 mt-5 border-t border-[var(--color-line)] flex flex-col gap-4 md:flex-row md:items-center md:justify-between font-ui ${className}`}
    >
      {/* Left: Range Summary & Items Per Page */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-5 text-xs text-[var(--color-muted)]">
        <p aria-live="polite" aria-atomic="true" className="tabular-nums">
          Showing{' '}
          <span className="font-semibold text-[var(--color-ink)]">
            {startIndex}–{endIndex}
          </span>{' '}
          of{' '}
          <span className="font-semibold text-[var(--color-ink)]">{totalItems}</span>{' '}
          {resolvedLabel}
        </p>

        <div className="flex items-center gap-2">
          <label
            htmlFor={selectId}
            className="text-xs text-[var(--color-muted)] whitespace-nowrap"
          >
            Per page
          </label>
          <select
            id={selectId}
            value={pageSize}
            onChange={(e) => onPageSizeChange(Number(e.target.value))}
            aria-label="Items per page"
            className="min-h-[38px] pl-3 pr-7 rounded-xl border border-[var(--color-line)] bg-[var(--color-surface)] text-[var(--color-ink)] text-xs font-medium focus:outline-none focus:border-[var(--color-primary)] focus-visible:ring-2 focus-visible:ring-[var(--color-primary)]/40 cursor-pointer transition-colors"
          >
            {pageSizeOptions.map((size) => (
              <option key={size} value={size}>
                {size}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Right: Navigation Controls */}
      {totalPages > 1 && (
        <nav
          aria-label={`${itemLabel} pagination`}
          className="flex flex-wrap items-center justify-center md:justify-end gap-1.5"
        >
          <button
            type="button"
            onClick={() => onPageChange(1)}
            disabled={safePage === 1}
            aria-label="First page"
            title="First page"
            className={`hidden sm:inline-flex ${navBtnClass(safePage === 1)}`}
          >
            <ChevronsLeft size={15} />
          </button>

          <button
            type="button"
            onClick={() => onPageChange(safePage - 1)}
            disabled={safePage === 1}
            aria-label="Previous page"
            title="Previous page"
            className={navBtnClass(safePage === 1)}
          >
            <ChevronLeft size={15} />
            <span className="ml-1 pr-1 hidden sm:inline">Prev</span>
          </button>

          <div className="flex items-center gap-1">
            {tokens.map((token, idx) =>
              token === 'ellipsis' ? (
                <span
                  key={`ellipsis-${idx}`}
                  aria-hidden="true"
                  className="px-1.5 text-xs text-[var(--color-muted)] select-none"
                >
                  …
                </span>
              ) : (
                <button
                  key={token}
                  type="button"
                  onClick={() => onPageChange(token)}
                  aria-label={`Page ${token}`}
                  aria-current={token === safePage ? 'page' : undefined}
                  className={`min-w-[40px] min-h-[40px] sm:min-w-[38px] sm:min-h-[38px] px-2.5 rounded-xl text-xs tabular-nums transition-all duration-150 cursor-pointer border ${
                    token === safePage
                      ? 'bg-[var(--color-primary)] border-[var(--color-primary)] text-white font-semibold shadow-sm'
                      : 'bg-[var(--color-surface)] border-[var(--color-line)] text-[var(--color-ink)] font-medium hover:border-[var(--color-primary)] hover:text-[var(--color-primary)] hover:bg-[var(--color-surface-subtle)] active:scale-95'
                  }`}
                >
                  {token}
                </button>
              )
            )}
          </div>

          <button
            type="button"
            onClick={() => onPageChange(safePage + 1)}
            disabled={safePage === totalPages}
            aria-label="Next page"
            title="Next page"
            className={navBtnClass(safePage === totalPages)}
          >
            <span className="mr-1 pl-1 hidden sm:inline">Next</span>
            <ChevronRight size={15} />
          </button>

          <button
            type="button"
            onClick={() => onPageChange(totalPages)}
            disabled={safePage === totalPages}
            aria-label="Last page"
            title="Last page"
            className={`hidden sm:inline-flex ${navBtnClass(safePage === totalPages)}`}
          >
            <ChevronsRight size={15} />
          </button>
        </nav>
      )}
    </div>
  );
}
