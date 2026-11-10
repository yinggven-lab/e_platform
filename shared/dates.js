export const DAY = 86_400_000;
export const stamp = (day, hour = '18:00') => `${day}T${hour}:00+08:00`;
export const dateAt = (offset, base = '2026-10-24') => new Date(Date.parse(stamp(base, '12:00')) + offset * DAY).toISOString().slice(0, 10);
import { DATA_PROFILE } from './data-profile.js';
export const START = DATA_PROFILE.start;
export const AS_OF = DATA_PROFILE.asOf;
export const MIN_SHELF_DAYS = 14;

export const dayCount = ({start,end}) => Math.round((Date.parse(end) - Date.parse(start)) / DAY) + 1;
export function wholeMonthCount({ start, end }) {
  const next = dateAt(1, end);
  if (!start.endsWith('-01') || !next.endsWith('-01')) return 0;
  const [year, month] = start.split('-').map(Number);
  const [nextYear, nextMonth] = next.split('-').map(Number);
  return (nextYear - year) * 12 + nextMonth - month;
}
function dateName(date, asOf, showYear = false) {
  const [year,month,day] = date.split('-').map(Number);
  return (showYear || year !== Number(asOf.slice(0,4)) ? year+'年' : '')+month+'月'+day+'日';
}
export function displayPeriod({start,end}, {asOf = AS_OF, absolute = false, snapshot = false} = {}) {
  if (!start || !end) return '';
  if (snapshot) return '截至'+dateName(end,asOf);
  if (start === end) return dateName(end,asOf);
  const month = start.slice(0,7), next = dateAt(1,end);
  if (start === month+'-01' && end.startsWith(month) && next.endsWith('-01')) {
    if (!absolute && next === asOf.slice(0,7)+'-01') return '上月';
    return (month.slice(0,4) === asOf.slice(0,4) ? '' : month.slice(0,4)+'年')+Number(month.slice(5))+'月';
  }
  if (!absolute && end === asOf) return '近 '+dayCount({start,end})+' 天';
  const crossYear = start.slice(0,4) !== end.slice(0,4);
  return dateName(start,asOf,crossYear)+'至'+dateName(end,asOf,crossYear);
}
