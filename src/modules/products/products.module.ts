import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuditLogsModule } from '../audit-logs/audit-logs.module';
import { DashboardModule } from '../dashboard/dashboard.module';
import { Deal, DealSchema } from '../deals/schemas/deal.schema';
import { PermissionsModule } from '../permissions/permissions.module';
import {
  Quotation,
  QuotationSchema,
} from '../quotations/schemas/quotation.schema';
import { RolesModule } from '../roles/roles.module';
import { UsersModule } from '../users/users.module';
import { ProductsController } from './products.controller';
import { DiscountApprovalRepository } from './repositories/discount-approval.repository';
import { ProductCategoryRepository } from './repositories/product-category.repository';
import { ProductRepository } from './repositories/product.repository';
import {
  DiscountApproval,
  DiscountApprovalSchema,
} from './schemas/discount-approval.schema';
import {
  ProductCategory,
  ProductCategorySchema,
} from './schemas/product-category.schema';
import { Product, ProductSchema } from './schemas/product.schema';
import { DiscountApprovalsService } from './services/discount-approvals.service';
import { PriceCalculatorService } from './services/price-calculator.service';
import { ProductCategoriesService } from './services/product-categories.service';
import { ProductsService } from './services/products.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: ProductCategory.name, schema: ProductCategorySchema },
      { name: Product.name, schema: ProductSchema },
      { name: DiscountApproval.name, schema: DiscountApprovalSchema },
      { name: Deal.name, schema: DealSchema },
      { name: Quotation.name, schema: QuotationSchema },
    ]),
    RolesModule,
    UsersModule,
    PermissionsModule,
    AuditLogsModule,
    DashboardModule,
  ],
  controllers: [ProductsController],
  providers: [
    ProductCategoryRepository,
    ProductRepository,
    DiscountApprovalRepository,
    ProductCategoriesService,
    ProductsService,
    PriceCalculatorService,
    DiscountApprovalsService,
  ],
  exports: [
    ProductsService,
    ProductCategoriesService,
    PriceCalculatorService,
    DiscountApprovalsService,
    ProductRepository,
    ProductCategoryRepository,
    DiscountApprovalRepository,
  ],
})
export class ProductsModule {}
