import { Global, Module } from "@nestjs/common";
import { AuditService } from "./audit/audit.service";
import { EventsService } from "./events/events.service";

/** Cross-cutting services every domain module uses: audit trail and domain events. */
@Global()
@Module({
  providers: [AuditService, EventsService],
  exports: [AuditService, EventsService],
})
export class PlatformCoreModule {}
