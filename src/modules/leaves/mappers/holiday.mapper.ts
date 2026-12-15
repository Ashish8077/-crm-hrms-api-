import { HolidayLean } from '../repositories/holiday.repository';

export interface HolidayResponse {
  id: string;
  name: string;
  date: string;
  year: number;
  type: string;
  branchId: string | null;
  description?: string;
  isActive: boolean;
  createdAt?: string;
  updatedAt?: string;
}

function toIsoDateString(value: Date | string | undefined): string | undefined {
  if (!value) return undefined;
  if (typeof value === 'string') return value;
  return typeof value.toISOString === 'function'
    ? value.toISOString()
    : undefined;
}

function resolveHolidayYear(doc: HolidayLean): number {
  if (typeof doc.year === 'number' && Number.isFinite(doc.year)) {
    return doc.year;
  }
  const parsed = Number(doc.date?.slice(0, 4));
  return Number.isInteger(parsed) ? parsed : new Date().getUTCFullYear();
}

export class HolidayMapper {
  static toResponse(doc: HolidayLean): HolidayResponse {
    return {
      id: doc._id.toString(),
      name: doc.name,
      date: doc.date,
      year: resolveHolidayYear(doc),
      type: doc.type,
      branchId: doc.branchId ? doc.branchId.toString() : null,
      description: doc.description,
      isActive: doc.isActive ?? true,
      createdAt: toIsoDateString(doc.createdAt),
      updatedAt: toIsoDateString(doc.updatedAt),
    };
  }

  static toResponseList(docs: HolidayLean[]): HolidayResponse[] {
    return docs.map((d) => this.toResponse(d));
  }
}
