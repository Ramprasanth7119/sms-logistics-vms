# Driver score sheet, weekly and monthly

Status: built, weights awaiting the lead
Branch: feat/driver-score
Asked by: client, 16-12-2026: "Driver performance: attendance, overspeed, harsh braking, idling, mileage and on-time running. Weekly and monthly score. Consider traffic and road also."

## 1. Outcome
Drivers page, tab "Driver scores": Week or Month, a period picker, one row per driver with trips, on-time %, distance, overspeed, harsh braking, idling, mileage, days worked and a score out of 100 with the reasons, and an Excel download. No amounts.

## 2. Who
`driver.read` and `report.read` (both). Self-scoped logins (drivers) are refused. Tenant and vendor scope come from `col()`.

## 3. Contract
- `GET /api/v1/driver-scores?period=week|month&date=YYYY-MM-DD` gives `{ period, from, to, rows }`. Unknown fields are refused.
- `GET /api/v1/driver-scores/export` (same query) gives .xlsx, audited as `list.exported`.
- The schema and types are in `apps/web/src/lib/driver-score.ts`, not `@vms/contracts`, so no shared package changes.
- `registerListExport` now accepts several permissions and `denySelf`; a sheet cell holding "—" is written as text.
- No collection, index or permission change.

## 4. What is counted
- Week is Monday to Sunday, month is the calendar month, in the tenant's time zone.
- Trips, distance, on time, alerts and idling: the driver's trips **completed** in the period.
- On time: arrived no later than 15 minutes after the planned arrival. Trips without both times are not counted.
- Overspeed and harsh braking: alerts raised on those trips (`overspeed`; `driver_event` with `harsh_braking`), counting each repeat.
- A trip is "tracked" when it has GPS positions or an alert. Rates use tracked distance only.
- Idling: engine on and under 5 km/h, from the positions between start and arrival; a gap counts for at most 10 minutes. Needs ignition data.
- Mileage: trip distance divided by the litres entered against the driver in the period.
- Days worked: days on which one of the driver's trips was under way.
- Rows: every driver who is not inactive, plus anyone with activity in the period.

## 5. Formula and weights (`DRIVER_SCORE`)
| Factor | Weight | 100 points | 0 points |
|---|---|---|---|
| On-time running | 35 | every timed trip on time (points = on-time %) | none on time |
| Overspeed per 100 km | 20 | 0 | 2 or more |
| Harsh braking per 100 km | 15 | 0 | 2 or more |
| Idle minutes per 100 km | 10 | 15 or less | 75 or more |
| Mileage against the middle figure for the vehicle type | 10 | at or above it | 25 % or more below |
| Attendance | 10 | 6 of every 7 days so far | no days |

Score = weighted average of the factors that have data. A factor without data is left out, not counted as zero. No score without a completed trip, or with attendance alone. A run under 100 km counts as 100 km. Mileage is scored from 300 km and with at least 3 drivers on the same vehicle type.

Traffic and road: the 15-minute allowance, comparison per 100 km and the free idling minutes. Trips carry no recorded delay reason, so a delay caused by traffic or road cannot be excused yet.

## 6. Known limits
- A harsh braking alert stays open until someone resolves it. Later events on that vehicle are added to it, so they count on the trip, week and driver of the first one. An exact count needs each event stored (future).
- A trip is credited to its final driver and vehicle; a mid-trip swap is not split (as in the Driver performance report).
- Fill-ups do not line up with weeks, so weekly mileage is rough. A month is better.
- A driver on leave loses attendance points: there is no leave calendar.
- This score differs from the older one in Analytics and the Driver performance report (60 % on time, 40 % events), which are unchanged.
- One GPS aggregation per completed trip. Not measured on live-sized data; a large month could approach the 60 s limit.

## Questions for the lead
1. Are the weights and limits in section 5 right? They are a business decision.
2. Should attendance follow a leave or duty calendar instead of 6 days in 7?
3. Should a delay reason (traffic, road, loading) be recorded on trips, so those trips are excused?
4. Should Analytics and the Driver performance report use this score too?

## Checks
1. Scoring rule: `src/lib/driver-score.test.ts`.
2. Totals, missing data, week bounds, vendor and tenant scope, 401/403, Excel and audit row: `test/integration/driver-scores.test.ts`.
3. Not checked: the screen in a browser.
