// The object that this device keeps under `key`, or an empty one.
export function savedRecord<T>(key: string): Record<string, T> {
  try { return JSON.parse(localStorage.getItem(key) || "{}"); } catch { return {}; }
}
