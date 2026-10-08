import { Module } from "@nestjs/common";
import { TripsService } from "../trips/trips.service";
import { GpsService } from "./gps.service";
import { LiveBus } from "./live-bus.service";
import { TelemetryProcessor } from "./telemetry.service";

/** Trip lifecycle and the telemetry pipeline: shared by the API and the worker. */
@Module({
  providers: [TripsService, GpsService, LiveBus, TelemetryProcessor],
  exports: [TripsService, GpsService, LiveBus, TelemetryProcessor],
})
export class TrackingCoreModule {}
