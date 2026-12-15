import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Query,
  Req,
  Res,
  VERSION_NEUTRAL,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Response } from 'express';
import { Types } from 'mongoose';
import { ParseObjectIdPipe } from '@nestjs/mongoose';
import { RequirePermissions } from '../../common/decorators/require-permissions.decorator';
import { PermissionKeys } from '../permissions/constants/permission.constant';
import type { AuthenticatedRequest } from '../auth/types/auth-request.type';
import { QuotationsService } from './services/quotations.service';
import { ListSalesOrdersQueryDto } from './dto/list-sales-orders-query.dto';
import { UpdateSalesOrderStatusDto } from './dto/update-sales-order-status.dto';

@ApiTags('CRM - Sales Orders')
@ApiBearerAuth('access-token')
@Controller({ path: 'sales-orders', version: [VERSION_NEUTRAL, '1'] })
export class SalesOrdersController {
  constructor(private readonly quotationsService: QuotationsService) {}

  @Get()
  @RequirePermissions(PermissionKeys.SALES_ORDERS_VIEW)
  @ApiOperation({ summary: 'List Sales Orders within authorized DataScope' })
  async findAll(
    @Query() query: ListSalesOrdersQueryDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.listSalesOrders(query, req.user);
  }

  @Get('export/csv')
  @RequirePermissions(PermissionKeys.SALES_ORDERS_EXPORT)
  @ApiOperation({
    summary: 'Export Sales Orders to CSV within authorized DataScope',
  })
  async exportCsv(
    @Query() query: ListSalesOrdersQueryDto,
    @Req() req: AuthenticatedRequest,
    @Res({ passthrough: true }) res: Response,
  ) {
    const csv = await this.quotationsService.exportSalesOrdersCsv(
      query,
      req.user,
      {
        ipAddress: req.ip ?? null,
        userAgent: req.headers['user-agent'] ?? null,
      },
    );
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="sales-orders-${new Date().toISOString().slice(0, 10)}.csv"`,
    );
    return csv;
  }

  @Get(':id')
  @RequirePermissions(PermissionKeys.SALES_ORDERS_VIEW)
  @ApiOperation({
    summary: 'Get Sales Order detail within authorized DataScope',
  })
  @ApiParam({ name: 'id', description: 'Sales Order ObjectId', type: String })
  async findOne(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.getSalesOrderById(id, req.user);
  }

  @Patch(':id/status')
  @RequirePermissions(PermissionKeys.SALES_ORDERS_EDIT)
  @ApiOperation({ summary: 'Update Sales Order fulfillment status' })
  @ApiParam({ name: 'id', description: 'Sales Order ObjectId', type: String })
  async updateStatus(
    @Param('id', ParseObjectIdPipe) id: Types.ObjectId,
    @Body() dto: UpdateSalesOrderStatusDto,
    @Req() req: AuthenticatedRequest,
  ) {
    return this.quotationsService.updateSalesOrderStatus(id, dto, req.user, {
      ipAddress: req.ip ?? null,
      userAgent: req.headers['user-agent'] ?? null,
    });
  }
}
