export type StoreListener<T> = (state: T) => void;

export type StorePatch<T> = Partial<T> | ((prev: T) => T);

export interface Store<T> {
  getState(): T;
  setState(patch: StorePatch<T>): void;
  subscribe(listener: StoreListener<T>): () => void;
}

export function createStore<T>(initialState: T): Store<T> {
  let state = initialState;
  const listeners = new Set<StoreListener<T>>();

  function getState(): T {
    return state;
  }

  function setState(patch: StorePatch<T>): void {
    const next =
      typeof patch === "function"
        ? (patch as (prev: T) => T)(state)
        : ({ ...state, ...patch } as T);
    state = next;
    for (const l of listeners) l(state);
  }

  function subscribe(listener: StoreListener<T>): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  return { getState, setState, subscribe };
}

