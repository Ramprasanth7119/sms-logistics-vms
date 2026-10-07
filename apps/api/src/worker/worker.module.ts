import { Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import { loadEnv } from "../config/env";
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
        ...(env.NODE_ENV === "development" ? { transport: { target: "pino-pretty", options: { singleLine: true } } } : {}),
      },
    }),
    InfraModule,
  ],
  providers: [WorkerDatabase, OutboxRelayService, DomainEventsConsumer, HousekeepingService],
  exports: [OutboxRelayService, DomainEventsConsumer, HousekeepingService],
})
export class WorkerModule {}
