export const asRecord = (value: unknown): Record<string, any> => (value && typeof value === 'object' ? (value as Record<string, any>) : {});
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));
export const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
export const clampNumber = (value: unknown, fallback: number, min: number, max: number): number => {
  const number = Number(value);
  return Number.isFinite(number) ? Math.min(max, Math.max(min, Math.round(number))) : fallback;
};
export const toBoolean = (value: unknown): boolean => value !== false && value !== 'false' && value !== 0 && value !== '0';
export const clipError = (text: string): string => (text.length > 600 ? `${text.slice(0, 600)}…` : text);
