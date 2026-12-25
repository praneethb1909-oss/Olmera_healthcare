import { useState, useMemo, useEffect, useCallback } from 'react';
import { paginateItems, type PaginationSlice } from '../components/common/paginationUtils';

export function usePagination<T>(
  items: T[],
  initialPageSize = 10,
  resetKey?: string | number
): PaginationSlice<T> & {
  setPage: (page: number) => void;
  setPageSize: (size: number) => void;
} {
  const [page, setPage] = useState(1);
  const [pageSize, setPageSizeState] = useState(initialPageSize);

  // Reset to page 1 whenever search term or filter key changes
  useEffect(() => {
    setPage(1);
  }, [resetKey]);

  const slice = useMemo(
    () => paginateItems(items, page, pageSize),
    [items, page, pageSize]
  );

  // Clamp current page when dataset shrinks (e.g., item deleted)
  useEffect(() => {
    if (page > slice.totalPages) {
      setPage(slice.totalPages);
    }
  }, [page, slice.totalPages]);

  const setPageSize = useCallback((nextSize: number) => {
    setPageSizeState(nextSize);
    setPage(1);
  }, []);

  return {
    ...slice,
    setPage,
    setPageSize,
  };
}
