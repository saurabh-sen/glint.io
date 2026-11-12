export const DAY_MS = 86_400_000;
export const HOUR_MS = 3_600_000;
export type Clock = () => Date;
export const iso = (d: Date | number) => new Date(d).toISOString();
/** UTC date key YYYY-MM-DD. */
export const dateKey = (d: Date | number) => new Date(d).toISOString().slice(0, 10);
export const addDays = (d: Date | number, days: number) => new Date(new Date(d).getTime() + days * DAY_MS);
export const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
