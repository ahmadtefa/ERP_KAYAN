import { BadRequestException } from '@nestjs/common';

/** Calendar day (YYYY-MM-DD, optional time part) checked strictly; Feb 31 and text are refused. */
export function strictDay(value: string, field: string, endOfDay: boolean): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|T)/.exec(value);
  const bad = () =>
    new BadRequestException({ code: 'REPORT_DATE_INVALID', message: `"${field}" must be a valid calendar date (YYYY-MM-DD)` });
  if (!m) throw bad();
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const n = new Date(Date.UTC(y, mo - 1, d));
  if (n.getUTCFullYear() !== y || n.getUTCMonth() !== mo - 1 || n.getUTCDate() !== d) throw bad();
  return new Date(`${m[1]}-${m[2]}-${m[3]}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`);
}
