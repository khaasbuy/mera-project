import { useCallback, useEffect, useMemo, useState } from 'react';

export interface BulkSelectionState {
  selectedIds: Set<number>;
  selectedIdList: number[];
  selectedCount: number;
  isSelected: (id: number) => boolean;
  toggleOne: (id: number) => void;
  togglePage: (pageIds: number[]) => void;
  selectAll: (allIds: number[]) => void;
  clear: () => void;
  pageAllSelected: (pageIds: number[]) => boolean;
  pageSomeSelected: (pageIds: number[]) => boolean;
}

export function useBulkSelection(validIds: number[]): BulkSelectionState {
  const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

  const validKey = useMemo(() => validIds.join(','), [validIds]);

  useEffect(() => {
    setSelectedIds((prev) => {
      if (prev.size === 0) return prev;
      const validSet = new Set(validIds);
      let changed = false;
      const next = new Set<number>();
      for (const id of prev) {
        if (validSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [validKey]);

  const isSelected = useCallback((id: number) => selectedIds.has(id), [selectedIds]);

  const toggleOne = useCallback((id: number) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const togglePage = useCallback((pageIds: number[]) => {
    if (pageIds.length === 0) return;
    setSelectedIds((prev) => {
      const allIn = pageIds.every((id) => prev.has(id));
      const next = new Set(prev);
      if (allIn) {
        for (const id of pageIds) next.delete(id);
      } else {
        for (const id of pageIds) next.add(id);
      }
      return next;
    });
  }, []);

  const selectAll = useCallback((allIds: number[]) => {
    setSelectedIds(new Set(allIds));
  }, []);

  const clear = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const pageAllSelected = useCallback(
    (pageIds: number[]) => pageIds.length > 0 && pageIds.every((id) => selectedIds.has(id)),
    [selectedIds]
  );

  const pageSomeSelected = useCallback(
    (pageIds: number[]) => {
      if (pageIds.length === 0) return false;
      const count = pageIds.reduce((n, id) => (selectedIds.has(id) ? n + 1 : n), 0);
      return count > 0 && count < pageIds.length;
    },
    [selectedIds]
  );

  const selectedIdList = useMemo(() => Array.from(selectedIds), [selectedIds]);

  return {
    selectedIds,
    selectedIdList,
    selectedCount: selectedIds.size,
    isSelected,
    toggleOne,
    togglePage,
    selectAll,
    clear,
    pageAllSelected,
    pageSomeSelected,
  };
}
