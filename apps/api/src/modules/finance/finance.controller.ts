import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import {
  billInput,
  billListQuery,
  categoryInput,
  categoryUpdate,
  closePeriodRequest,
  entryActionRequest,
  entryInput,
  entryListQuery,
  entryUpdate,
  invoiceInput,
  invoiceListQuery,
  isoDate,
  paymentInput,
  paymentListQuery,
  pnlQuery,
  versioned,
} from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import { z } from "zod";
import type { AuthContext } from "../../common/context/request-context";
import { CurrentAuth, RequirePermissions } from "../auth/decorators";
import { BillingService } from "./billing.service";
import { FinanceService } from "./finance.service";

class CategoryInputDto extends createZodDto(categoryInput) {}
class CategoryUpdateDto extends createZodDto(categoryUpdate) {}
class EntryInputDto extends createZodDto(entryInput) {}
class EntryUpdateDto extends createZodDto(entryUpdate) {}
class EntryActionDto extends createZodDto(entryActionRequest) {}
class EntryListDto extends createZodDto(entryListQuery) {}
class PnlQueryDto extends createZodDto(pnlQuery) {}
class SummaryQueryDto extends createZodDto(z.object({ from: isoDate.optional(), to: isoDate.optional() })) {}
class ClosePeriodDto extends createZodDto(closePeriodRequest) {}
class InvoiceInputDto extends createZodDto(invoiceInput) {}
class InvoiceListDto extends createZodDto(invoiceListQuery) {}
class VersionDto extends createZodDto(z.object(versioned)) {}
class BillInputDto extends createZodDto(billInput) {}
class BillListDto extends createZodDto(billListQuery) {}
class PaymentInputDto extends createZodDto(paymentInput) {}
class PaymentListDto extends createZodDto(paymentListQuery) {}

const uuid = new ParseUUIDPipe();

@ApiTags("finance")
@Controller("finance")
export class FinanceController {
  constructor(
    private readonly finance: FinanceService,
    private readonly billing: BillingService,
  ) {}

  // ── categories ──
  @RequirePermissions("finance.read")
  @Get("categories")
  categories(@CurrentAuth() auth: AuthContext) {
    return this.finance.categories(auth);
  }

  @RequirePermissions("tenant.settings.update")
  @Post("categories")
  createCategory(@CurrentAuth() auth: AuthContext, @Body() body: CategoryInputDto) {
    return this.finance.createCategory(auth, body);
  }

  @RequirePermissions("tenant.settings.update")
  @Patch("categories/:id")
  updateCategory(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: CategoryUpdateDto) {
    return this.finance.updateCategory(auth, id, body);
  }

  // ── entries ──
  @RequirePermissions("finance.read")
  @Get("entries")
  entries(@Query() q: EntryListDto) {
    return this.finance.list(q);
  }

  @RequirePermissions("finance.read")
  @Get("entries/:id")
  entry(@Param("id", uuid) id: string) {
    return this.finance.get(id);
  }

  @RequirePermissions("finance.create")
  @Post("entries")
  createEntry(@CurrentAuth() auth: AuthContext, @Body() body: EntryInputDto) {
    return this.finance.create(auth, body);
  }

  @RequirePermissions("finance.create")
  @Patch("entries/:id")
  updateEntry(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: EntryUpdateDto) {
    return this.finance.update(auth, id, body);
  }

  @RequirePermissions("finance.create")
  @Post("entries/:id/submit")
  @HttpCode(200)
  submit(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: EntryActionDto) {
    return this.finance.transition(auth, id, "submit", body);
  }

  @RequirePermissions("finance.approve")
  @Post("entries/:id/approve")
  @HttpCode(200)
  approve(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: EntryActionDto) {
    return this.finance.transition(auth, id, "approve", body);
  }

  @RequirePermissions("finance.approve")
  @Post("entries/:id/reject")
  @HttpCode(200)
  reject(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: EntryActionDto) {
    return this.finance.transition(auth, id, "reject", body);
  }

  @RequirePermissions("finance.post")
  @Post("entries/:id/post")
  @HttpCode(200)
  post(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: EntryActionDto) {
    return this.finance.transition(auth, id, "post", body);
  }

  @RequirePermissions("finance.post")
  @Post("entries/:id/reverse")
  @HttpCode(200)
  reverse(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: EntryActionDto) {
    return this.finance.reverse(auth, id, body);
  }

  // ── reports ──
  @RequirePermissions("finance.read")
  @Get("pnl")
  pnl(@Query() q: PnlQueryDto) {
    return this.finance.pnl(q);
  }

  @RequirePermissions("finance.read")
  @Get("summary")
  summary(@CurrentAuth() auth: AuthContext, @Query() q: SummaryQueryDto) {
    return this.billing.summary(auth, q);
  }

  @RequirePermissions("finance.period_close")
  @Post("period")
  @HttpCode(200)
  closePeriod(@CurrentAuth() auth: AuthContext, @Body() body: ClosePeriodDto) {
    return this.finance.closePeriod(auth, body.until);
  }

  // ── invoices ──
  @RequirePermissions("finance.read")
  @Get("invoices")
  invoices(@Query() q: InvoiceListDto) {
    return this.billing.listInvoices(q);
  }

  @RequirePermissions("finance.read")
  @Get("invoices/:id")
  invoice(@Param("id", uuid) id: string) {
    return this.billing.getInvoice(id);
  }

  @RequirePermissions("invoice.manage")
  @Post("invoices")
  createInvoice(@CurrentAuth() auth: AuthContext, @Body() body: InvoiceInputDto) {
    return this.billing.createInvoice(auth, body);
  }

  @RequirePermissions("invoice.manage")
  @Post("invoices/:id/issue")
  @HttpCode(200)
  issue(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: VersionDto) {
    return this.billing.issueInvoice(auth, id, body.version);
  }

  @RequirePermissions("invoice.manage")
  @Post("invoices/:id/cancel")
  @HttpCode(200)
  cancelInvoice(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: EntryActionDto) {
    return this.billing.cancelInvoice(auth, id, body);
  }

  @RequirePermissions("invoice.manage")
  @Get("customers/:id/unbilled-trips")
  unbilled(@Param("id", uuid) id: string) {
    return this.billing.unbilledTrips(id);
  }

  // ── bills ──
  @RequirePermissions("finance.read")
  @Get("bills")
  bills(@Query() q: BillListDto) {
    return this.billing.listBills(q);
  }

  @RequirePermissions("finance.create")
  @Post("bills")
  createBill(@CurrentAuth() auth: AuthContext, @Body() body: BillInputDto) {
    return this.billing.createBill(auth, body);
  }

  @RequirePermissions("finance.approve")
  @Post("bills/:id/approve")
  @HttpCode(200)
  approveBill(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: VersionDto) {
    return this.billing.approveBill(auth, id, body.version);
  }

  @RequirePermissions("finance.approve")
  @Post("bills/:id/cancel")
  @HttpCode(200)
  cancelBill(@CurrentAuth() auth: AuthContext, @Param("id", uuid) id: string, @Body() body: VersionDto) {
    return this.billing.cancelBill(auth, id, body.version);
  }

  // ── payments ──
  @RequirePermissions("finance.read")
  @Get("payments")
  payments(@Query() q: PaymentListDto) {
    return this.billing.listPayments(q);
  }

  @RequirePermissions("payment.manage")
  @Post("payments")
  createPayment(@CurrentAuth() auth: AuthContext, @Body() body: PaymentInputDto) {
    return this.billing.createPayment(auth, body);
  }
}
