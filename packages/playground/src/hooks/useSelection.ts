import { useCallback, useEffect, useState } from 'react';

const SELECTION_STORAGE = 'miaw.playground.selectedModels';

/** Multi-select set of model ids, remembered across reloads. */
export function useSelection(
  availableModelIds: string[]
): [string[], (modelId: string) => void, (modelIds: string[]) => void] {
  const [selected, setSelected] = useState<string[]>(() => {
    try {
      const stored = JSON.parse(localStorage.getItem(SELECTION_STORAGE) ?? '[]');
      return Array.isArray(stored) ? stored.filter((id): id is string => typeof id === 'string') : [];
    } catch {
      return [];
    }
  });

  useEffect(() => {
    localStorage.setItem(SELECTION_STORAGE, JSON.stringify(selected));
  }, [selected]);

  // Drop selections that disappeared from the catalog (provider disabled, …).
  useEffect(() => {
    if (availableModelIds.length === 0) {
      return;
    }
    setSelected((current) => {
      const filtered = current.filter((id) => availableModelIds.includes(id));
      return filtered.length === current.length ? current : filtered;
    });
  }, [availableModelIds]);

  const toggle = useCallback((modelId: string) => {
    setSelected((current) =>
      current.includes(modelId)
        ? current.filter((id) => id !== modelId)
        : [...current, modelId]
    );
  }, []);

  const replace = useCallback((modelIds: string[]) => {
    setSelected(modelIds);
  }, []);

  return [selected, toggle, replace] as const;
}
