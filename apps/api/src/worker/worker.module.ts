import { Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import { loadEnv } from "../config/env";
import { devLogTransport } from "../config/logging";
import { InfraModule } from "../infra/infra.module";
import { DomainEventsConsumer } from "./domain-events.consumer";
import { HousekeepingService } from "./housekeeping.service";
import { OutboxRelayService } from "./outbox-relay.service";
import { WorkerDatabase } from "./worker-database";

const env = loadEnv();

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: env.LOG_LEVEL,
        ...devLogTransport(env.NODE_ENV),
      },
    }),
    InfraModule,
  ],
  providers: [WorkerDatabase, OutboxRelayService, DomainEventsConsumer, HousekeepingService],
  exports: [OutboxRelayService, DomainEventsConsumer, HousekeepingService],
})
export class WorkerModule {}
