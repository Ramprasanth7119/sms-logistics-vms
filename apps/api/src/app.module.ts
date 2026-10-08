import { ThrottlerStorageRedisService } from "@nest-lab/throttler-storage-redis";
import { Module } from "@nestjs/common";
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR, APP_PIPE } from "@nestjs/core";
import { ThrottlerModule } from "@nestjs/throttler";
import { LoggerModule } from "nestjs-pino";
import { ZodValidationPipe } from "nestjs-zod";
import { requestContext } from "./common/context/request-context";
import { IdempotencyInterceptor } from "./common/http/idempotency.interceptor";
import { ProblemDetailsFilter } from "./common/http/problem-details.filter";
import { UserAwareThrottlerGuard } from "./common/http/user-throttler.guard";
import { ENV, type Env, loadEnv } from "./config/env";
import { devLogTransport } from "./config/logging";
import { InfraModule } from "./infra/infra.module";
import { RedisService } from "./infra/redis/redis.service";
import { AlertsController, NotificationsController } from "./modules/alerts/alerts.controller";
import { AlertsService } from "./modules/alerts/alerts.service";
import { NotificationsService } from "./modules/alerts/notifications.service";
import { RulesService } from "./modules/alerts/rules.service";
import { AuditController } from "./modules/audit/audit.controller";
import { AnalyticsService } from "./modules/reports/analytics.service";
import { ReportsController } from "./modules/reports/reports.controller";
import { ReportsService } from "./modules/reports/reports.service";
import { ComplianceService } from "./modules/maintenance/compliance.service";
import { ComplianceController, MaintenanceController } from "./modules/maintenance/maintenance.controller";
import { MaintenanceService } from "./modules/maintenance/maintenance.service";
import { AuthModule } from "./modules/auth/auth.module";
import { AuthGuard, PermissionsGuard } from "./modules/auth/guards";
import { FilesController } from "./modules/files/files.controller";
import { FilesService } from "./modules/files/files.service";
import { HealthController } from "./modules/health/health.controller";
import { OverviewController } from "./modules/overview/overview.controller";
import { PlatformCoreModule } from "./modules/platform-core.module";
import { PlatformController } from "./modules/tenants/platform.controller";
import { RolesController, UsersController } from "./modules/users/users.controller";
import { UsersService } from "./modules/users/users.service";
import { BranchesController, DevicesController, DocumentsController, DriversController, VehiclesController } from "./modules/fleet/fleet.controller";
import { DevicesService } from "./modules/fleet/devices.service";
import { DocumentsService } from "./modules/fleet/documents.service";
import { DriversService } from "./modules/fleet/drivers.service";
import { VehiclesService } from "./modules/fleet/vehicles.service";
import { BranchesService } from "./modules/master-data/branches.service";
import { CustomersService } from "./modules/master-data/customers.service";
import { CustomersController, SuppliersController, VendorsController } from "./modules/master-data/master-data.controller";
import { SuppliersService } from "./modules/master-data/suppliers.service";
import { VendorsService } from "./modules/master-data/vendors.service";
import { SearchController } from "./modules/search/search.controller";
import { SyncController } from "./modules/sync/sync.controller";
import { GeofencesService } from "./modules/tracking/geofences.service";
import { TelemetryIngest } from "./modules/tracking/telemetry.service";
import { TrackingCoreModule } from "./modules/tracking/tracking-core.module";
import { GeofencesController, GpsController } from "./modules/tracking/tracking.controller";
import { TripsController } from "./modules/trips/trips.controller";
import { FuelController } from "./modules/fuel/fuel.controller";
import { FuelService } from "./modules/fuel/fuel.service";
import { BillingService } from "./modules/finance/billing.service";
import { FinanceController } from "./modules/finance/finance.controller";
import { FinanceService } from "./modules/finance/finance.service";
import { SyncService } from "./modules/sync/sync.service";

const env = loadEnv();

@Module({
  imports: [
    LoggerModule.forRoot({
      pinoHttp: {
        level: env.LOG_LEVEL,
        genReqId: () => requestContext.get()?.correlationId ?? "unknown",
        customProps: () => {
          const auth = requestContext.get()?.auth;
          return auth ? { userId: auth.userId, tenantId: auth.tenantId } : {};
        },
        redact: {
          paths: [
            "req.headers.authorization",
            "req.headers.cookie",
            'res.headers["set-cookie"]',
            "req.body.password",
            "req.body.newPassword",
            "req.body.currentPassword",
            "req.body.refreshToken",
            "req.body.code",
            "req.body.token",
          ],
          censor: "[redacted]",
        },
        autoLogging: { ignore: (req) => req.url?.startsWith("/api/v1/health") ?? false },
        ...devLogTransport(env.NODE_ENV),
      },
    }),
    InfraModule,
    ThrottlerModule.forRootAsync({
      inject: [RedisService, ENV],
      useFactory: (redis: RedisService, e: Env) => ({
        throttlers: [{ name: "default", ttl: 60_000, limit: e.API_RATE_LIMIT_PER_MINUTE }],
        // Integration tests share one IP; rate limiting is exercised by a dedicated test.
        skipIf: () => e.NODE_ENV === "test" && process.env.THROTTLE_IN_TESTS !== "true",
        storage: new ThrottlerStorageRedisService(redis.client),
      }),
    }),
    PlatformCoreModule,
    AuthModule,
    TrackingCoreModule,
  ],
  controllers: [
    HealthController,
    UsersController,
    RolesController,
    VendorsController,
    CustomersController,
    SuppliersController,
    VehiclesController,
    DriversController,
    DevicesController,
    DocumentsController,
    BranchesController,
    SearchController,
    PlatformController,
    FilesController,
    AuditController,
    OverviewController,
    SyncController,
    TripsController,
    GpsController,
    GeofencesController,
    FuelController,
    FinanceController,
    AlertsController,
    NotificationsController,
    MaintenanceController,
    ComplianceController,
    ReportsController,
  ],
  providers: [
    UsersService,
    FilesService,
    VendorsService,
    CustomersService,
    SuppliersService,
    BranchesService,
    VehiclesService,
    DriversService,
    DevicesService,
    DocumentsService,
    SyncService,
    GeofencesService,
    TelemetryIngest,
    FuelService,
    FinanceService,
    BillingService,
    AlertsService,
    RulesService,
    NotificationsService,
    MaintenanceService,
    ComplianceService,
    ReportsService,
    AnalyticsService,
    { provide: APP_PIPE, useClass: ZodValidationPipe },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    // Order matters: authenticate first so rate limits can be tracked per user.
    { provide: APP_GUARD, useExisting: AuthGuard },
    { provide: APP_GUARD, useClass: UserAwareThrottlerGuard },
    { provide: APP_GUARD, useExisting: PermissionsGuard },
    { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
  ],
})
export class AppModule {}
