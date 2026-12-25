export type PaginationToken = number | 'ellipsis';

export interface PaginationSlice<T> {
  items: T[];
  currentPage: number;
  totalPages: number;
  totalItems: number;
  pageSize: number;
  startIndex: number; // 1-based inclusive display index (0 when empty)
  endIndex: number; // 1-based inclusive display index (0 when empty)
}

/**
 * Slices a dataset for the requested page, clamping `requestedPage` into `[1, totalPages]`.
 */
export function paginateItems<T>(
  items: T[],
  requestedPage: number,
  pageSize: number
): PaginationSlice<T> {
  const safePageSize = Math.max(1, Math.floor(pageSize) || 1);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const currentPage = Math.min(Math.max(1, Math.floor(requestedPage) || 1), totalPages);

  if (totalItems === 0) {
    return {
      items: [],
      currentPage: 1,
      totalPages: 1,
      totalItems: 0,
      pageSize: safePageSize,
      startIndex: 0,
      endIndex: 0,
    };
  }

  const zeroStart = (currentPage - 1) * safePageSize;
  const zeroEnd = Math.min(zeroStart + safePageSize, totalItems);
  return {
    items: items.slice(zeroStart, zeroEnd),
    currentPage,
    totalPages,
    totalItems,
    pageSize: safePageSize,
    startIndex: zeroStart + 1,
    endIndex: zeroEnd,
  };
}

/**
 * Generates compact, accessible page number tokens with ellipses for larger page counts.
 */
export function getPaginationRange(
  currentPage: number,
  totalPages: number,
  siblingCount = 1
): PaginationToken[] {
  const safeTotal = Math.max(1, Math.floor(totalPages) || 1);
  const safeCurrent = Math.min(Math.max(1, Math.floor(currentPage) || 1), safeTotal);
  const maxVisibleWithoutEllipsis = siblingCount * 2 + 5;

  if (safeTotal <= maxVisibleWithoutEllipsis) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1);
  }

  const leftSibling = Math.max(safeCurrent - siblingCount, 1);
  const rightSibling = Math.min(safeCurrent + siblingCount, safeTotal);

  const showLeftEllipsis = leftSibling > 2;
  const showRightEllipsis = rightSibling < safeTotal - 1;

  if (!showLeftEllipsis && showRightEllipsis) {
    const leftCount = 3 + siblingCount * 2;
    return [
      ...Array.from({ length: leftCount }, (_, i) => i + 1),
      'ellipsis',
      safeTotal,
    ];
  }

  if (showLeftEllipsis && !showRightEllipsis) {
    const rightCount = 3 + siblingCount * 2;
    const start = safeTotal - rightCount + 1;
    return [
      1,
      'ellipsis',
      ...Array.from({ length: rightCount }, (_, i) => start + i),
    ];
  }

  return [
    1,
    'ellipsis',
    ...Array.from({ length: rightSibling - leftSibling + 1 }, (_, i) => leftSibling + i),
    'ellipsis',
    safeTotal,
  ];
}
