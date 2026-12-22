type Listener = (count: number) => void;

const active = new Set<string>();
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) listener(active.size);
}

/** Mark one loading task as active or done. The top bar shows while any task is active. */
export function setLoading(key: string, on: boolean): void {
  const changed = on ? !active.has(key) : active.has(key);
  if (!changed) return;
  if (on) active.add(key);
  else active.delete(key);
  emit();
}

export function subscribeLoading(listener: Listener): () => void {
  listeners.add(listener);
  listener(active.size);
  return () => {
    listeners.delete(listener);
  };
}
