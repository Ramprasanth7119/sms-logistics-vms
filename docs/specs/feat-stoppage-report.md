# Stoppage and distance report

Status: built, awaiting lead review
Branch: feat/stoppage-report

## What
Client ask (meeting of 2026-12-16): "Stoppage, distance, zone and device status". Reports > Tracking > **Stoppage and distance**: one vehicle, up to 31 days (default the last 7). Number of stops, total stopped time, longest stop with its zone, distance driven, running time, idle time, then every stop (from, to, duration, zone or coordinates). Print, CSV and Excel use the existing report export.

API: the existing `GET /reports/stoppage` and `/reports/stoppage/export`. Access: `report.read` + `tracking.read` (export also `report.export`). Tenant and vendor scope through `col()`. No new collection, index, permission or package.

## Data source
`telemetry_points` with quality `ok` (the same positions as trip distance and GPS history; index `vehicleId, ts`). Today these are simulated or demo positions; live GPS starts after TigerJump access. A report that includes Demo simulation positions says "Simulated (demo)". With no positions it says "No GPS points for this vehicle in these dates. Live GPS starts after TigerJump access."

## Stop rule (`server/modules/tracking/stoppage.ts`)
- Standing: speed below 5 km/h (`MOVING_SPEED_KPH`, as on Live tracking). Without a reported speed, it is worked out from the positions.
- Stop: standing for at least 5 minutes (`MIN_STOP_MS`). It ends at the first position on the move.
- A silence over 30 minutes (`MAX_GPS_GAP_MS`) is not counted as running or idle. A stop continues across it only if the vehicle reappears within 200 m (`STOP_RADIUS_KM`).
- Idle: standing with ignition on, of any length. "Not reported by GPS" if the tracker never sends ignition.
- Distance: the existing `extendDrivenDistance` (ignores drift and jumps; a gap is counted as a straight line, as for trips).
- Zone: active geofences (tenant-wide or the vehicle's vendor) containing the position where the stop began.
- A stop already under way at the start of the period is counted from the first position inside it.

## Checks
1. Unit: `stoppage.test.ts` (minimum length, gaps, missing speed, idle, distance).
2. Integration: `test/integration/stoppage-report.test.ts` (summary and zone, Excel, empty dates, 422, 401, 403, other tenant 404).
3. A vehicle with demo positions shows stops and the zone on screen (not yet checked in a browser).

## Questions for the lead
1. Are 5 minutes, 30 minutes and 200 m right for MRF? Should the minimum stop be a tenant setting?
2. Is one vehicle at a time enough, or is a fleet-wide summary (all vehicles, one row each) needed?
3. Should unnamed stops show a place name? Today they show coordinates unless inside a geofence; names need a geocoding service.
4. Device status (the fourth word of the ask) is covered by the existing GPS health screen and is not part of this report.
