/** Shared guards and normalizers for unknown-shaped input; pure and dependency-free. */
export type Obj = Record<string, unknown>;
export const isObject = (value: unknown): value is Obj => typeof value === 'object' && value !== null;
export const rec = (value: unknown): Obj => (isObject(value) ? value : {});
export const str = (value: unknown): string => (value == null ? '' : String(value));
export const arrOf = <T = unknown>(value: unknown): T[] => (Array.isArray(value) ? (value as T[]) : []);
export const prop = (value: unknown, key: string): unknown => (isObject(value) ? value[key] : undefined);
export const hasValue = (value: unknown): boolean => value !== undefined && value !== null && value !== '';
export const field = (value: unknown, keys: readonly string[]): unknown => (isObject(value) ? keys.map(key => value[key]).find(hasValue) : undefined);
export const deepField = (value: unknown, path: string): unknown => {
  for (const key of path.split('.')) {
    if (!isObject(value)) return undefined;
    value = value[key];
  }
  return value;
};
export const deepFirst = (value: unknown, paths: readonly string[]): unknown => paths.map(path => deepField(value, path)).find(hasValue);

export function hashString(input: string): string {
  let hash = 5381;
  for (let i = 0; i < input.length; i += 1) hash = ((hash << 5) + hash + input.charCodeAt(i)) >>> 0;
  return hash.toString(16);
}
