import { Controller, Get, Query, Req } from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiTags,
} from '@nestjs/swagger';
import { EmployeeSalariesService } from './services/employee-salaries.service';
import { EmployeeSalaryResponseDto } from './dto/employee-salary-response.dto';
import { EmployeeSalaryMapper } from './mappers/employee-salary.mapper';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';

@ApiTags('Employees')
@ApiBearerAuth('access-token')
@Controller({
  path: 'employees/me/salary-assignment',
  version: '1',
})
export class EmployeeSalariesMeController {
  constructor(
    private readonly employeeSalariesService: EmployeeSalariesService,
  ) {}

  @Get()
  @ApiOperation({
    summary:
      'Get currently effective salary assignment for the authenticated employee',
  })
  @ApiQuery({
    name: 'asOfDate',
    required: false,
    description:
      'Optional evaluation date in YYYY-MM-DD format. Defaults to current date.',
    example: '2026-07-01',
  })
  @ApiOkResponse({
    description:
      'Currently effective salary assignment, or null if unassigned.',
    type: EmployeeSalaryResponseDto,
  })
  async getMySalaryAssignment(
    @Req() request: AuthenticatedRequest,
    @Query('asOfDate') asOfDate?: string,
  ): Promise<{ success: true; data: EmployeeSalaryResponseDto | null }> {
    const result = await this.employeeSalariesService.getMyCurrentSalary(
      request.user.userId,
      asOfDate,
    );

    return {
      success: true,
      data: result ? EmployeeSalaryMapper.toResponseDto(result) : null,
    };
  }
}
