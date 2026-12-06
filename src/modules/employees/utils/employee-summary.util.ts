import type { Types } from 'mongoose';
import type { EmployeeRepository } from '../repositories/employee.repository';
import type { EmployeeSummaryDto } from '../dto/employee-lookup-response.dto';

export async function attachEmployeeSummaries<
  T extends { employeeId: Types.ObjectId | string },
>(
  records: T[],
  employeeRepository: Pick<EmployeeRepository, 'findSummariesByIds'>,
): Promise<Array<T & { employee?: EmployeeSummaryDto }>> {
  if (
    records.length === 0 ||
    typeof employeeRepository?.findSummariesByIds !== 'function'
  ) {
    return records;
  }

  const summaryMap = await employeeRepository.findSummariesByIds(
    records.map((r) => r.employeeId),
  );
  if (summaryMap.size === 0) {
    return records;
  }

  return records.map((record) => {
    const summary = summaryMap.get(record.employeeId.toString());
    return summary ? { ...record, employee: summary } : record;
  });
}
