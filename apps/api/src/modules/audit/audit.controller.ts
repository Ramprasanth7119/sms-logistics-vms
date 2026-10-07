import { Controller, Get, Query } from "@nestjs/common";
import { ApiTags } from "@nestjs/swagger";
import { type AuditLogItem, listAuditLogsQuery, type Page } from "@vms/contracts";
import { createZodDto } from "nestjs-zod";
import { RequirePermissions } from "../auth/decorators";
import { AuditService } from "./audit.service";

class ListAuditLogsQueryDto extends createZodDto(listAuditLogsQuery) {}

@ApiTags("audit")
@Controller("audit-logs")
export class AuditController {
  constructor(private readonly audit: AuditService) {}

  @RequirePermissions("audit.read")
  @Get()
  list(@Query() query: ListAuditLogsQueryDto): Promise<Page<AuditLogItem>> {
    return this.audit.list(query);
  }
}
