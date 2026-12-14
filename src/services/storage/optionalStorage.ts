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

function resolveLocalStorage(): Storage | undefined {
  if (typeof window !== 'undefined' && window !== null && 'localStorage' in window) {
    return window.localStorage;
  }
  return globalThis.localStorage;
}

function resolveSessionStorage(): Storage | undefined {
  if (typeof window !== 'undefined' && window !== null && 'sessionStorage' in window) {
    return window.sessionStorage;
  }
  return globalThis.sessionStorage;
}

export const optionalLocalStorage = {
  getItem: (key: string) =>
    withStorage(resolveLocalStorage, (storage) => storage.getItem(key), null),
  setItem: (key: string, value: string) =>
    withStorage(resolveLocalStorage, (storage) => storage.setItem(key, value), undefined),
  removeItem: (key: string) =>
    withStorage(resolveLocalStorage, (storage) => storage.removeItem(key), undefined),
};

export const optionalSessionStorage = {
  getItem: (key: string) =>
    withStorage(resolveSessionStorage, (storage) => storage.getItem(key), null),
  setItem: (key: string, value: string) =>
    withStorage(
      resolveSessionStorage,
      (storage) => storage.setItem(key, value),
      undefined
    ),
  removeItem: (key: string) =>
    withStorage(resolveSessionStorage, (storage) => storage.removeItem(key), undefined),
};
