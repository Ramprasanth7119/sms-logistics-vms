# Reference documents

Confidential client and company material. Keep this repository private.

Current state of the project is in `/CLAUDE.md`. These documents are background; where they differ from the code, the code is right.

## requirements/
| File | What it is |
|---|---|
| `client-call-analysis-2026-10-08.md` | The MRF / SMS Logistics call: what the client uses today, field by field, what they asked for, open questions. Its sections 6 and 8 describe an abandoned first build (`standalone-mongodb`); ignore them. Later answers are in `docs/mrf-data-audit.md` §10. |
| `vms-specification-v2.0-end-to-end.docx` | Full platform specification (version 2.0), the broader product vision. |
| `vms-specification-v1.0.docx` | Earlier specification (version 1.0, includes mock data). Superseded by 2.0 where they disagree. |

## client-data/
The client's own sheets. Used by the import and by the API smoke test. Contain driver names and phone numbers.

| File | Contents |
|---|---|
| `MRF truck details.xlsx` | 36 trucks with drivers |
| `Today Booking.xlsx` | Booking sheet (October tab, 49 bookings) |
| `Indent Sheet.xlsx` | Indents and placement status |

Load them from `apps/web` (needs `IMPORT_ADMIN_PASSWORD`):
```
npm run db:import -- --trucks "../../docs/reference/client-data/MRF truck details.xlsx" --booking "../../docs/reference/client-data/Today Booking.xlsx" --indent "../../docs/reference/client-data/Indent Sheet.xlsx"
```

## reports/
Snapshots produced by the app in October 2026. Not live figures.

| File | Summary |
|---|---|
| `fleet-summary-2026-09-08_to_10-08.pdf` | By vendor: 44 active vehicles (MRF 36), none with GPS, 38 trips, revenue ₹13,96,177, expenses ₹2,23,479. |
| `today-booking-validation-2026-10-09.xlsx` | Import check of the booking sheet: 49 of 49 rows valid, all already in VMS. |
| `advances-2026-10-01_to_10-09.xlsx` | Advances and settlements for 1 to 9 October 2026. |

## handover/
`VMS-handover-status-2026-12-11.pdf`: status, architecture, what is waiting, next steps.

Environment files (`.env*`) are deliberately not in the repository; the owner shares them privately.
