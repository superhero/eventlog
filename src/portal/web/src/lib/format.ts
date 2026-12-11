// The formats of RFC 0054: dates in a mono font, numbers right-aligned.

const pad = (value: number): string => String(value).padStart(2, '0');

export function dateTime(value: string | Date | null | undefined): string
{
  if (value === null || value === undefined) return '';
  const date = typeof value === 'string' ? new Date(value) : value;
  if (Number.isNaN(date.getTime())) return '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

// The time of a UUIDv7: the first 48 bits are milliseconds since 1970.
export function uuidTime(id: string): Date
{
  return new Date(parseInt(id.replace(/-/g, '').slice(0, 12), 16));
}

export function duration(milliseconds: number): string
{
  const value = Math.abs(milliseconds);
  if (value < 1000) return `${Math.round(value)} ms`;
  if (value < 60_000) return `${value < 10_000 ? (value / 1000).toFixed(1).replace(/\.0$/, '') : Math.round(value / 1000)} s`;
  if (value < 3_600_000) return `${Math.round(value / 60_000)} min`;
  if (value < 86_400_000) return `${Math.round(value / 3_600_000)} h`;
  return `${Math.round(value / 86_400_000)} d`;
}

export const delta = (from: string | Date, to: string | Date): string => `+${duration(new Date(to).getTime() - new Date(from).getTime())}`;

export const age = (since: string | Date, now = Date.now()): string => duration(now - new Date(since).getTime());

export const count = (value: number): string => value.toLocaleString('en-US');

export function bytes(value: number): string
{
  const units = ['B', 'kB', 'MB', 'GB', 'TB'];
  let size = value;
  let unit = 0;
  while (size >= 1000 && unit < units.length - 1)
  {
    size /= 1000;
    unit++;
  }
  return `${size >= 100 || unit === 0 ? Math.round(size) : size.toFixed(1).replace(/\.0$/, '')} ${units[unit]}`;
}

export const shortId = (id: string): string => id.length > 12 ? `${id.slice(0, 4)}…${id.slice(-4)}` : id;

export const percent = (value: number): string => `${value > 0 ? '+' : ''}${Math.round(value)} %`;

// The lists and the dropdowns are in alphabetical order (RFC 0054).
export const alphabetical = (values: Iterable<string>): string[] => [...new Set(values)].sort((a, b) => a.localeCompare(b));

// Aggregates whose first word is "system" hold the events of the system (RFC 0044).
export const isSystem = (aggregate: string): boolean => aggregate.split(' ')[0] === 'system';

// Each aggregate has one color on each chart (RFC 0054). The colors follow the alphabetical
// order of the aggregates, so order, parcel and payment get the colors of the design.
const aggregateColors = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#9085e9', '#e66767', '#008300'];

export function aggregateColor(aggregates: string[], aggregate: string): string
{
  const index = alphabetical(aggregates).indexOf(aggregate);
  return aggregateColors[index % aggregateColors.length] ?? '#888888';
}

export const projectionColors = ['#c98500', '#d55181', '#9085e9', '#e66767', '#008300', '#3987e5', '#d95926', '#199e70', '#00e5ff', '#888888'];
