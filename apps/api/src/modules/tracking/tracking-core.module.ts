import { Module } from "@nestjs/common";
import { AlertEngine } from "../alerts/alert-engine";
import { EmailProvider, TelegramProvider, WhatsAppProvider } from "../alerts/providers";
import { TripsService } from "../trips/trips.service";
import { GpsService } from "./gps.service";
import { LiveBus } from "./live-bus.service";
import { TelemetryProcessor } from "./telemetry.service";

/** Trip lifecycle, the telemetry pipeline and the alert engine: shared by the API and the worker. */
@Module({
  providers: [TripsService, GpsService, LiveBus, TelemetryProcessor, AlertEngine, EmailProvider, TelegramProvider, WhatsAppProvider],
  exports: [TripsService, GpsService, LiveBus, TelemetryProcessor, AlertEngine, EmailProvider, TelegramProvider, WhatsAppProvider],
})
export class TrackingCoreModule {}
