import { EmployeeSalaryLean } from '../schemas/employee-salary.schema';
import {
  EmployeeSalaryListItemDto,
  EmployeeSalaryResponseDto,
  OwnEmployeeSalaryResponseDto,
} from '../dto/employee-salary-response.dto';

function formatDateOnly(d: Date | string | null | undefined): string | null {
  if (!d) return null;
  if (d instanceof Date) return d.toISOString().slice(0, 10);
  if (typeof d === 'string') return d.slice(0, 10);
  return null;
}

export class EmployeeSalaryMapper {
  static toResponseDto(doc: EmployeeSalaryLean): EmployeeSalaryResponseDto {
    return {
      id: doc._id.toString(),
      employeeId: doc.employeeId.toString(),
      salaryStructureId: doc.salaryStructureId.toString(),
      effectiveFrom: formatDateOnly(doc.effectiveFrom) ?? '',
      effectiveTo: formatDateOnly(doc.effectiveTo),
      salaryBasis: doc.salaryBasis,
      salaryFrequency: doc.salaryFrequency,
      salaryAmount: doc.salaryAmount,
      salaryStructureVersion: doc.salaryStructureVersion,
      status: doc.status,
      salarySnapshot: {
        salaryBasis: doc.salarySnapshot.salaryBasis,
        salaryFrequency: doc.salarySnapshot.salaryFrequency,
        inputSalaryAmount: doc.salarySnapshot.inputSalaryAmount,
        ...(doc.salarySnapshot.salaryStructureName !== undefined
          ? { salaryStructureName: doc.salarySnapshot.salaryStructureName }
          : {}),
        ...(doc.salarySnapshot.salaryStructureCode !== undefined
          ? { salaryStructureCode: doc.salarySnapshot.salaryStructureCode }
          : {}),
        ...(doc.salarySnapshot.salaryStructureVersion !== undefined
          ? {
              salaryStructureVersion: doc.salarySnapshot.salaryStructureVersion,
            }
          : {}),
        ...(doc.salarySnapshot.snapshotCapturedAt !== undefined
          ? { snapshotCapturedAt: doc.salarySnapshot.snapshotCapturedAt }
          : {}),
        grossSalaryMonthly: doc.salarySnapshot.grossSalaryMonthly,
        grossSalaryAnnual: doc.salarySnapshot.grossSalaryAnnual,
        totalEmployerContributionsMonthly:
          doc.salarySnapshot.totalEmployerContributionsMonthly,
        totalEmployerContributionsAnnual:
          doc.salarySnapshot.totalEmployerContributionsAnnual,
        totalCtcMonthly: doc.salarySnapshot.totalCtcMonthly,
        totalCtcAnnual: doc.salarySnapshot.totalCtcAnnual,
        totalEmployeeDeductionsMonthly:
          doc.salarySnapshot.totalEmployeeDeductionsMonthly,
        totalEmployeeDeductionsAnnual:
          doc.salarySnapshot.totalEmployeeDeductionsAnnual,
        estimatedNetSalaryMonthly: doc.salarySnapshot.estimatedNetSalaryMonthly,
        estimatedNetSalaryAnnual: doc.salarySnapshot.estimatedNetSalaryAnnual,
        summary: doc.salarySnapshot.summary,
        earnings: doc.salarySnapshot.earnings,
        employeeDeductions: doc.salarySnapshot.employeeDeductions,
        employerContributions: doc.salarySnapshot.employerContributions,
      },
      createdBy: doc.createdBy.toString(),
      updatedBy: doc.updatedBy.toString(),
      createdAt: doc.createdAt,
      updatedAt: doc.updatedAt,
    };
  }

  static toEssResponseDto(
    doc: EmployeeSalaryLean,
  ): OwnEmployeeSalaryResponseDto {
    const full = EmployeeSalaryMapper.toResponseDto(doc);
    const { createdBy: _createdBy, updatedBy: _updatedBy, ...safe } = full;
    void _createdBy;
    void _updatedBy;
    return safe;
  }

  static toListItemDto(doc: EmployeeSalaryLean): EmployeeSalaryListItemDto {
    return {
      id: doc._id.toString(),
      employeeId: doc.employeeId.toString(),
      salaryStructureId: doc.salaryStructureId.toString(),
      effectiveFrom: formatDateOnly(doc.effectiveFrom) ?? '',
      effectiveTo: formatDateOnly(doc.effectiveTo),
      salaryBasis: doc.salaryBasis,
      salaryFrequency: doc.salaryFrequency,
      salaryAmount: doc.salaryAmount,
      status: doc.status,
      grossSalaryMonthly: doc.salarySnapshot.grossSalaryMonthly,
      totalCtcMonthly: doc.salarySnapshot.totalCtcMonthly,
      estimatedNetSalaryMonthly: doc.salarySnapshot.estimatedNetSalaryMonthly,
      createdAt: doc.createdAt,
    };
  }
}
