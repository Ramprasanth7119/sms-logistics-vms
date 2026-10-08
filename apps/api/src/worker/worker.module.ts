import { Module } from "@nestjs/common";
import { LoggerModule } from "nestjs-pino";
import { loadEnv } from "../config/env";
import { devLogTransport } from "../config/logging";
import { InfraModule } from "../infra/infra.module";
import { PlatformCoreModule } from "../modules/platform-core.module";
import { TrackingCoreModule } from "../modules/tracking/tracking-core.module";
import { AlertScanner } from "./alert-scanner";
import { DomainEventsConsumer } from "./domain-events.consumer";
import { HousekeepingService } from "./housekeeping.service";
import { NotificationDispatcher } from "./notification-dispatcher";
import { OutboxRelayService } from "./outbox-relay.service";
import { ConnectivityMonitor, TelemetryConsumer } from "./telemetry.consumer";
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
    PlatformCoreModule,
    TrackingCoreModule,
  ],
  providers: [WorkerDatabase, OutboxRelayService, DomainEventsConsumer, HousekeepingService, TelemetryConsumer, ConnectivityMonitor, NotificationDispatcher, AlertScanner],
  exports: [OutboxRelayService, DomainEventsConsumer, HousekeepingService, TelemetryConsumer, ConnectivityMonitor, NotificationDispatcher, AlertScanner, TrackingCoreModule],
})
export class WorkerModule {}
