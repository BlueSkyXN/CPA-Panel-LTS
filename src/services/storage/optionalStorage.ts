function isStorageSecurityError(error: unknown): boolean {
  if (error instanceof DOMException && error.name === 'SecurityError') return true;
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'SecurityError'
  );
}

// Browser policy can deny either the storage getter or an individual operation.
function withStorage<T>(
  resolve: () => Storage | undefined,
  operation: (storage: Storage) => T,
  unavailable: T
): T {
  try {
    const storage = resolve();
    return storage ? operation(storage) : unavailable;
  } catch (error) {
    if (isStorageSecurityError(error)) return unavailable;
    throw error;
  }
}

export const optionalLocalStorage = {
  getItem: (key: string) =>
    withStorage(() => globalThis.localStorage, (storage) => storage.getItem(key), null),
  setItem: (key: string, value: string) =>
    withStorage(() => globalThis.localStorage, (storage) => storage.setItem(key, value), undefined),
  removeItem: (key: string) =>
    withStorage(() => globalThis.localStorage, (storage) => storage.removeItem(key), undefined),
};

export const optionalSessionStorage = {
  getItem: (key: string) =>
    withStorage(() => globalThis.sessionStorage, (storage) => storage.getItem(key), null),
  setItem: (key: string, value: string) =>
    withStorage(
      () => globalThis.sessionStorage,
      (storage) => storage.setItem(key, value),
      undefined
    ),
  removeItem: (key: string) =>
    withStorage(() => globalThis.sessionStorage, (storage) => storage.removeItem(key), undefined),
};
