export const STATE_KEY = ['pr-tracker', 'state'] as const;
export const detailKey = (key: string) => ['pr-tracker', 'detail', key] as const;
