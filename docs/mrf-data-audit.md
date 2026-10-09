# MRF — application structure, Excel data and synchronization audit

**Date:** 2026-10-09 · **Scope:** steps 1–3 of the brief (audit, findings, design). No code was changed for this audit.
**Branch:** `vms-platform-mongodb` (Next 16 + MongoDB). The workbooks were read only; their formulas were not evaluated (the cached values were read).

---

## 1. How a real MRF operation flows today (traced in code)

| Step | Where it lives | Status |
|---|---|---|
| Vehicle | `vehicles` (fleet module) | Works. Registration is normalised (`TN36BS3139`). |
| Default driver | `vehicle_driver_assignments`, the open row with `endsAt: null` | Works. Set from the truck list, a booking or an indent, or by hand ("Change driver"). |
| Trip | `trips` + `trip_stops` + `trip_segments` (trip driver can differ from the default) | Works. Created on the Daily board ("Load"), on the Trips page, or by booking/indent import. |
| Fuel | `fuel_transactions` → an approved fill posts a `fuel` expense (`postAutomatic`) | Works. |
| Toll | **No toll transactions.** Tolls are either a finance expense in the `toll` category, a booking column, or the toll *estimate* report (`reports/toll-estimate.ts`). | Gap: no real toll record per trip. |
| Advance | `driver_advances`: request → pay (UTR) → posts a `driver` expense | Works. |
| Settlement | `advance_settlements`: spent on / returned / balance | Works (added 2026-10-09). |
| Freight revenue | Posted as `freight` income when a trip completes (source `trip`, one posting per trip) | Works. Importer and app share the same key, so there's no double posting. |
| Other trip costs | Booking columns Loading / Unloading / Diesel / Toll → `finance_entries` with source `manual` (importer) | ⚠ Possible double count (see §3.4). |
| Reports | `reports`, `dashboard`, `exports` read `finance_entries`, trips, fuel and advances | Works. The dashboard totals equal the postings (smoke-tested). |

---

## 2. Current architecture and module boundaries

The modules in `apps/web/src/server/modules/*` map almost one to one to the boundaries in the brief:

| Module | Owns | Boundary verdict |
|---|---|---|
| `fleet` | vehicles, drivers, documents, devices, default-driver assignments | Sound. |
| `trips` | trip lifecycle, stops, segments (trip driver), places | Sound. |
| `board` | Daily board, Vehicle 360 overview (read models over fleet and trips) | Sound: read-only composition. |
| `fuel` | fuel fills, mileage, duplicate detection | Sound. |
| `advances` | advances, settlements, driver month-end | Sound. |
| `finance` | finance entries, categories, invoices, payments, period lock | Sound: everyone posts through `postAutomatic`. |
| `reports` / `dashboard` / `exports` | read-only analytics and Excel exports | Sound. |
| `imports` + `seed/excel-import.ts` | Excel ingestion | **Weak:** see §3.3. The importer writes straight into other modules' collections instead of going through their services. |
| `sync` | **offline device sync** (Dexie on the phone ↔ server) | Not Excel sync. The naming collides with "synchronization status" in this brief. |

The isolation layer is in place and is kept by everything proposed here:
- tenant/vendor isolation (`policyFilter`, the RLS port);
- roles and permissions (`@vms/permissions`);
- a hash-chained audit log;
- `tx()` transactions.

---

## 3. Structural problems found

### 3.1 Navigation and pages

1. **"Data import & documents"** mixes Excel imports with vehicle and driver document uploads (one page, three tabs). Documents belong in Fleet.
2. **"Sync center"** (`/sync`) is offline device sync. If the Excel sync status also used "sync", users would confuse the two. One of them needs a different name.
3. **`/legacy/*`** (13 pages: dashboard, fleet, warehouse, billing…) is the old mock prototype, still deployed and reachable by URL, though not linked. It should be removed.
4. **Fuel & mileage** sits under Fleet; **Expenses & income**, **Billing & GST** and the **Rate card** are split between "Money & reports" and "More". Finance is scattered across three groups.
5. **Reports** (Money & reports) and **Analytics** (More) overlap: both are read-only views over the same data.
6. **Geofences** sits in "Today" (daily use), but it is set-up.
7. **Branches** in "More" has no permission and is shown to everyone.
8. **Multi-vendor controls** appear wherever there is more than one vendor (vehicle filters, Vendors / fleets). For MRF this is real: the bookings have market vendors (SAM TPT, Mahalakshmi TPT). They should stay, but be hidden when only one vendor applies to the user. **Tenants** is already platform-only.

### 3.2 Missing or partial features

- **Toll** has no transaction record (see §1). The booking sheet's Toll Charges column is empty in the sample, so nothing is lost today.
- No **organization settings** page (name, timezone, period lock and advance settings live in different places).
- No **reconciliation / review queue** for unmatched vehicles, drivers, places or vendors coming from Excel.

### 3.3 The Excel import engine (most important)

Two import paths exist:
- the older one-step `POST /imports`, with sheet = bookings / indents / trucks / rates;
- the wizard: `/imports/inspect` → `/imports/run` (validate → commit), with datasets bookings, indents, trucks, fuel, expenses and rates.

The wizard reuses the old engine for bookings, indents and trucks.

| What it does well | Problem |
|---|---|
| Preview before saving; per-row outcome (new / update / unchanged / invalid / duplicate in file); a downloadable validation report | **Identity is fragile.** A booking is matched by `booking:<date>:<Trip No or row number>`. Trip No is a serial inside one monthly sheet, and the row-number fallback breaks when rows are sorted or inserted. Indents are matched by `indent:<date>:<origin>:<destination>:<nth occurrence>`, so row order decides identity. |
| One transaction for bookings / indents / trucks | **Provenance is stored in free text:** the match key lives inside the trip's `notes` (`[import:booking:…]`). Editing the notes breaks re-import matching. Fuel and expenses use a proper `import_keys` collection; bookings and indents don't. |
| Reads cached values only (formulas are never executed); 3 MB cap; ZIP signature check; refuses `.xls`; the file is never stored | **Corrections are silently ignored.** A revised booking for a trip already imported (freight changed, LR added) is reported "unchanged". The difference isn't shown and can't be applied. |
| Indent and booking for the same vehicle and day are merged into one trip | **The spreadsheet overwrites newer app data.** Re-uploading an *older* truck list ends a driver change made in VMS since, because the last file always wins. |
| LR numbers already used are not reused | **An LR clash is dropped silently** (the trip is created without its LR). |
| Import runs logged (`import_runs`: file name, counts, who, when) | **No file fingerprint or revision**, so it can't say "this exact file was already imported". No batch undo. No per-row link from a record back to its batch. |
| Unknown vehicles, drivers, vendors and customers are created | **They are created without review.** A new phone number creates a new driver, and a new customer name creates a customer, even when it is a spelling variant (e.g. "SAM TPT" / "SAM TRANSPORT"). The brief says uncertain matches must be confirmed. |

### 3.4 Possible double count: booking costs vs Advances / Fuel

The importer books the Loading / Unloading / Diesel / Toll columns as **expenses**. If the same unloading charge is also paid as an **unloading advance**, or the same diesel is recorded as a **fuel fill**, the cost is counted twice.
- The sample has Unloading Charges on 27 rows and Loading on 17.
- It is not known whether these columns are **costs paid** (to hamali or labour) or **amounts billed** to the customer.

**This needs MRF's answer before more booking files are imported** (open question Q1).

---

## 4. Excel workbook inventory

Only three distinct MRF workbooks are available. `Desktop/vone_vms/data/MRF truck details.xlsx` is a byte-identical copy of the one in Downloads. The historical **trip history, salary advance and "driver club"** files offered on the client call have **not been received**, and **no AppSheet export** is available.

| Workbook | Sheet | Rows | Period | Purpose |
|---|---|---|---|---|
| `Downloads/MRF truck details.xlsx` | Sheet1 | 36 | none (current state) | MRF fleet: vehicle → regular driver → mobile |
| `Documents/Indent Sheet.xlsx` | Sheet1 | 34 | 4–8 Oct 2026 | MRF load orders (indents): placed / pending |
| `Documents/Today Booking.xlsx` | **Oct** (one sheet per month) | 49 | 1–6 Oct 2026 | Trip register: LR, route, vehicle, driver, freight, charges |

### 4.1 Column catalogue and VMS mapping

**MRF truck details (Sheet1)**

| Column | Type / fill | → VMS | Notes |
|---|---|---|---|
| S No | number 1–36 | — | Row serial; not an identifier |
| Vehicle Number | text, 36 unique | `vehicles.registrationNumber` | **Key.** Clean format |
| Driver Name | text | `drivers.name` (+ tag) | Names carry tags: "Ramamoorthy MRF", "Ragupathi New Dry", "S Seenivasan Dry". The importer splits the tag off (`splitName`) |
| Mobile Number | number, 36 unique | `drivers.phone` (+91…) | **Driver key.** Stored as a number in Excel; read as text |

**Indent Sheet (Sheet1)**

| Column | Type / fill | → VMS | Notes |
|---|---|---|---|
| INDENT DATE | date 34/34 | trip `plannedDepartureAt` | Real Excel dates |
| TYPE | "ACTUAL" only | trip note | Other values unknown |
| ORIGIN | plant **code** (AKM, TVT, PDY, TCR, TCC, MDK) | pickup stop / place | Codes; the bookings use names (see §5) |
| DESTINATION | name (13) | drop stop / place | "TCC", "TCR" also appear as destinations |
| VEHICLE NO | 21/34 | vehicle | Placeholder text **"Place 20ft Trucks"** = not yet placed |
| DRIVER NAME / MOBILE NUMBER | 16/34, 19/34 | trip driver | |
| STATUS | PLACED / PENDING | trip status assigned / scheduled | |
| *(no ID column)* | | | **No stable identifier**: identity = date + origin + destination + vehicle (when placed) |

**Today Booking (sheet "Oct")**: 60 columns, of which **33 are empty in the sample**.

| Column | Type / fill | → VMS | Notes |
|---|---|---|---|
| Date | **text** "01.10.26" (dd.mm.yy) | trip date | Not an Excel date; parsed as dd.mm.yy |
| Reference No. | "N/A" on every row | — | Unused |
| Month | date (1 Oct) | — | Redundant with Date |
| Trip No | 1–49 | provenance | Serial **within this month's sheet** only |
| LR NO | 39 unique + 10 "N/A"/blank; mixed number/text; two series (342…382 and 24170…25103) | `trips.lrNumber` | **Best trip key when present.** "N/A" is treated as empty |
| Shipment ID | 28 unique + "N/A" | trip custom field | Second key (customer's shipment) |
| Consignor / Consignee | 7 names | `customers` | Same value on both in 47 of 49 rows |
| Origin / Destination | 23 / 21 names | stops / places | Spelling variants: ARAKKONAM / ARAKONAM; TRICHY / TRICHY FDC; CHENNAI / CHENNAI FDC / CHENNAI ISO |
| Vehicle No. | 35 unique | vehicle | 4 market vehicles not in the truck list |
| Opening / Closing / Total Km, Mileage | **empty** | odometer | Not available yet |
| Own / Market Vehicle | OWN 45 / MARKET 4 | vehicle ownership / vendor | |
| Vehicle Type / Vertical / Product / Actual Weight / Rate Type | single values | trip custom fields | "32 FT MXL", "CLOSED CONTAINER", "TYRES", "13-15MT", "FIXED" |
| Trip Advance | **1500 on every row** | `driver_advances` (paid, type trip) | Probably a default rather than the real amount (open question Q2) |
| Toll Charges / Diesel Liters / Diesel Charges | **empty** | toll / fuel | See §3.4 |
| Duty times, wages, RTO, penalty, detention, document charges | **empty** | — | |
| Loading Charges / Unloading Charges | 17 / 27 rows | expense (today) | **Meaning to confirm (Q1)** |
| Commssion | 200 / 700 | ? | Not imported today; meaning to confirm (Q3) |
| Freight Amount | 46/49; **2 rows are formulas** giving 25827.906666… | trip income | Kept to 2 decimals; 3 blank rows take the rate card |
| Mode of Customer | "MRF TVT", "MRF AKM"… | customer plant / billing | **Carries the plant code** that the indent uses as origin |
| Driver Name / Mobile No. | 45/49 | trip driver | Tags as in the truck list ("Raman Egg") |
| Vendor Name | SMS LOGISTICS (own), market vendors | vendor | **"SAM TPT" vs "SAM TRANSPORT"**: probably one vendor (needs review) |
| Vendor Freight | 2 rows | market vendor cost | |
| Indent Type … Invoice Amount (16 columns) | **empty** | billing / POD | Not filled in yet |

### 4.2 Relationships between the workbooks

- **Truck list ↔ bookings / indents:** the same driver for the same vehicle in every row (0 conflicts in these copies). One phone appears under two spellings (9487558294: "NANDHA KUMAR M" / "Nandhakumar"). The phone is the reliable key; the name isn't.
- **Indents ↔ bookings overlap (4–6 Oct):** 12 of the 21 placed indents have a booking for the same vehicle, so a load appears first as an indent and later as a booking. The importer merges them into one trip (same vehicle, same day). Indents carry no LR, so the merge rule (vehicle + day + destination) is the only link.
- **Origin codes ↔ names:** the indent says `AKM`, the booking says `ARAKKONAM` with "Mode of Customer" = `MRF AKM`. The places catalogue (`trips/places.ts`) already ties code ↔ name ↔ aliases.

### 4.3 What can be imported, and how

| Data | Automatic | Needs transformation | Needs user review |
|---|---|---|---|
| Vehicles (truck list, booking) | Known registrations | Spaces and lower case removed | New registrations; "Place 20ft Trucks" placeholders |
| Drivers | Known phone | Name tags split off ("… MRF", "… Dry"); phone → +91 | New phone numbers; one phone with two names |
| Default driver | When VMS has no newer change | — | **When VMS changed the driver after the file was made** |
| Trips (bookings) | Rows with an LR (39/49) | dd.mm.yy dates; "N/A" → empty; 2 decimals | Rows without LR and Shipment ID; a changed freight or route on a known LR |
| Trips (indents) | New indents | Codes → places | Placed indents later booked (merged automatically, shown in the preview) |
| Places | Known codes and aliases | ARAKONAM → ARAKKONAM | New names (TC BALAM, PUZHAL…) |
| Customers / vendors | Exact known names | — | Variants (SAM TPT / SAM TRANSPORT) |
| Freight | Filled values | Formula cached value rounded | Blank (rate card used; shown) or differing from the rate card (flagged today) |
| Trip advance | Paid advance | — | Every row is 1500 (Q2) |
| Loading / unloading / commission | — | — | **Hold until Q1 and Q3 are answered** |

---

## 5. Data quality issues (sample)

1. **Booking Date** is text in dd.mm.yy, while Month is a real date.
2. **"N/A"** is used for "unknown" in Reference No., LR and Shipment ID. It must be read as *unknown*, not as a value.
3. **Empty money columns** must stay *unknown* (null), not ₹0. The importer already skips empty values instead of posting zero.
4. **Freight** has two formula cells with long decimals (25827.906666…).
5. **Names with tags**, one phone with two spellings, and the vendor variant SAM TPT / SAM TRANSPORT.
6. **Place spellings:** ARAKKONAM / ARAKONAM / ARAKONAM RM; TRICHY / TRICHY FDC; CHENNAI / CHENNAI FDC / CHENNAI ISO.
7. **Placeholder** "Place 20ft Trucks" in the indent Vehicle No.
8. **Trip Advance = 1500 on every row:** most likely a default value.
9. **No stable ID for indents**, and Trip No only within a month's sheet.
10. **No duplicates** inside these files (0 exact duplicate rows; LR and Shipment ID unique).

---

## 6. Excel ↔ VMS synchronization: options

**What can't work:** an uploaded workbook is a copy. If someone edits the original on their PC afterwards, VMS cannot know. Only a file kept in a shared cloud location that VMS is allowed to read can be watched.

**MRF's environment is not confirmed.** The files we have came by hand. The advance book on the call was in **AppSheet**, whose users signed in with Gmail addresses. AppSheet apps run on spreadsheets in Google Drive, Office 365, Dropbox, Box or Smartsheet ([AppSheet IT FAQ](https://support.google.com/appsheet/answer/10104707)). The Gmail sign-ins hint at Google Drive / Google Sheets, but this is **unverified** (open question Q4).

| Option | How it detects changes (documented) | Set-up | Permissions / credentials | Cost | Reliability and audit | For non-technical users |
|---|---|---|---|---|---|---|
| **1. Manual upload** (exists) | None: the user uploads the new copy | None | VMS login with `data.import` | None | Good *if* every run is previewed, fingerprinted and logged | Easy; needs discipline ("upload the latest file") |
| **2. Watched folder / email inbox** | VMS polls a folder or mailbox | Medium | A service account or mailbox password stored in VMS | Low | Medium: file names and versions are guessed | Easy (save into the folder / mail it) |
| **3. OneDrive / SharePoint via Microsoft Graph** | `driveItem: delta` returns changed items since a saved `deltaLink` ([Graph docs](https://learn.microsoft.com/en-us/graph/api/driveitem-delta)); items are tracked by id. An old token gets `410 Gone` and needs a full resync | Medium–high: an Entra app registration, admin consent | `Files.Read` (delegated) or `Files.Read.All` (application) | Needs Microsoft 365 | High: item id + eTag per revision | Transparent once set up |
| **4. Google Drive API** | `changes.getStartPageToken` → `changes.list` with the saved token; `changes.watch` push notifications carry no details, so `changes.list` must still be called ([Drive changes](https://developers.google.com/workspace/drive/api/guides/manage-changes)). For an uploaded **.xlsx**, `md5Checksum` and `headRevisionId` identify the version; both exist only for binary files. A **native Google Sheet** has only `modifiedTime` and `version` ([files resource](https://developers.google.com/workspace/drive/api/reference/rest/v3/files)) | Medium: Google Cloud project, OAuth consent or service account shared on the folder | A read-only Drive scope on that folder | Free at this volume | High | Transparent once set up |
| **5. Power Query / export from VMS** | One-way only: Excel *reads* VMS exports | Low | A VMS export link or file | None | Good for reports | Familiar for Excel users |
| **6. VMS as the place of entry** | No sync needed | Training | Existing logins | None | Highest: every change audited | Easiest for daily work once adopted |

### Recommendation

1. **Now (Stage A): make the manual upload safe and repeatable.** Every input is under our control, and it covers historical files, which no connector can do. This is the real gap today (§3.3).
2. **Next (Stage B): one connector, only once Q4 is answered.** Use Google Drive if the files live in Google Drive or Sheets, or Microsoft Graph if they are in OneDrive or SharePoint. Either one only *fetches the new version* and feeds it into the same preview → confirm pipeline as an upload. Nothing is applied without review until the matching rules have proven reliable.
3. **Long term (Stage C): VMS becomes the source of truth** for trips, advances, fuel and fleet changes. Excel is kept for history imports, bulk updates and exports in the client's layouts (`/exports` already produces the Today Booking and advance layouts).

---

## 7. Source-of-truth policy (proposed)

| Data | Authoritative now | After go-live | Rule when both changed |
|---|---|---|---|
| Vehicle master (registration, type, ownership) | VMS (seeded from the truck list) | VMS | A file adds missing vehicles after review; never renames or removes |
| Default driver | **VMS** (changes are made on the board) | VMS | A file that disagrees with a change made in VMS *after* the file's date → **conflict for review**, never applied automatically |
| Driver profiles (name, phone, bank) | VMS | VMS | A file can propose a new driver; a name variant on a known phone is ignored (phone is the key) |
| Trips: history up to the cut-over date | **Excel** (bookings, indents) | Excel history is read-only | Corrections in a later file → shown as a diff; applied only on approval |
| Trips: new after cut-over | **VMS** | VMS | A booking row matching a VMS trip (same LR) fills only empty fields; differences → conflict |
| Fuel / toll | VMS (Fuel module) | VMS | Booking diesel / toll columns are imported only when no fill exists for that trip (Q1) |
| Advances and settlements | **VMS** (from 2026-10-09) | VMS | Booking "Trip Advance" is history only (before the settlement start date) |
| Expenses and revenue | VMS (postings from the modules) | VMS | Never posted twice: one source record → one posting (`fe_source_uq`) |
| Documents and compliance | VMS | VMS | Not in any workbook |

**Cut-over date:** proposed to be the same as "Track settlement from" (2026-10-09), so one date is easy to explain. MRF to confirm (Q5).

---

## 8. Design

### 8.1 Navigation (reusing existing routes)

| Group | Pages (existing route) | Change |
|---|---|---|
| **Operations** | Dashboard `/dashboard`, Daily board `/board`, Trips `/trips`, Live tracking `/tracking` | Geofences sits under Live tracking in Operations (the client wants it in plain sight; it was briefly under "More") |
| **Fleet** | Vehicles, Drivers, Documents & compliance `/documents`, Maintenance, GPS devices | Documents leaves the import page |
| **Finance** | Advances & settlements `/advances`, Fuel & toll `/fuel`, Expenses & income `/finance`, Billing & payments `/billing`, Rate card `/rates` | Finance gathered in one group; Fuel gets a Toll tab |
| **Analytics** | Reports `/reports` (Analytics `/analytics` becomes a tab) | One entry |
| **Data** | Excel imports `/imports` (tabs: Import · History · Review & conflicts · Sources) | "Sources" holds a connected location only after Stage B |
| **Admin** | Users & access, Organization `/settings` (branches, alert rules, GPS integrations, vendors, customers, suppliers, appearance), Audit log | "Sync center" renamed **"Offline data on this device"** (top-bar only) |
| *(removed)* | `/legacy/*` | Deleted |

The rules from earlier work are kept: every route keeps its address, Ctrl K finds everything, and rarely used pages stay folded.

### 8.2 Data flow

```
 Workbook (upload now · cloud location in Stage B)
        │  fingerprint (SHA-256), size, sheet layout
        ▼
 ┌──────────── Import batch (staged, nothing applied) ─────────────┐
 │ detect dataset + reuse saved mapping → parse → normalise        │
 │ match each row:  LR → Shipment ID → (date, vehicle, route)       │
 │ classify: new · already imported · changed · conflict ·          │
 │           duplicate in file · invalid · needs a match            │
 └───────────────┬─────────────────────────────────────────────────┘
                 ▼  user reviews: resolves matches, picks which changes to apply
         Apply (one transaction, through the module services)
                 ▼
  trips · fleet · fuel · advances  ──► finance postings (once per source) ──► reports
                 │
                 └► provenance per record: batch, workbook, sheet, row key, file hash
```

### 8.3 Import workflow (Stage A, reusing the wizard)

1. **Upload:** check type, size and ZIP signature (as today). Compute a SHA-256: "this exact file was imported on … by …".
2. **Detect:** sheet, header row and dataset (as today). **Reuse the saved mapping** for that layout (new: mappings saved per header signature).
3. **Purpose and period:** current or historical, with the date range found in the file. Historical rows keep their own dates (as today).
4. **Preview** with counts and filters:
   - new;
   - already imported;
   - **changed** (field-by-field diff);
   - **conflict** (VMS changed it later);
   - duplicate in file;
   - invalid;
   - **needs a match** (unknown vehicle, driver, place or vendor, with suggestions).
5. **Resolve:** choose the vehicle, driver, place or vendor for unmatched rows (or "create new"). Choose apply or keep for each change and conflict. Destructive changes need explicit ticks.
6. **Apply** in one transaction through the module services. Then record the batch with counts, file hash, user and time.
7. **History:** each batch lists its records. A batch that went wrong can be **reversed**: its created records are cancelled, finance postings reversed through the existing reversal process, and nothing is deleted outright.

### 8.4 Matching and conflict rules

- **Booking → trip:** LR No (when not "N/A") → Shipment ID → (date, vehicle, destination). Trip No and the row number are never used as identity.
- **Indent → trip:** (date, origin code, destination, vehicle if placed). A later booking for the same vehicle and day merges (as today).
- **Vehicle:** normalised registration. **Driver:** phone. Names are only shown as hints.
- **Changed record:** fields that VMS hasn't changed since the last import are updated on approval. Fields VMS *has* changed → conflict ("VMS: ₹42,000 by Ravi on 9 Oct · file: ₹40,000"). Nothing is applied silently.
- **Missing rows** in a later or historical file never delete anything.
- **Overlap:** two files covering the same dates are matched by the same keys, so overlapping rows show as "already imported", not as new.

### 8.5 Status view (Data → Imports)

For each dataset the view shows:
- the last successful import, with the file name and **its import time** (never "synced" for an upload);
- inserted, updated, skipped and rejected counts;
- open conflicts and unresolved matches;
- failed runs, with a retry that re-validates.

After Stage B, it also shows the connected location, the last revision processed and the time of the last check.

### 8.6 Phased plan (one module per "continue")

| # | Module | Contents |
|---|---|---|
| 1 | **Navigation clean-up** | Regroup the sidebar (§8.1); move Documents to Fleet; rename the offline "Sync center"; delete `/legacy`; Branches permission. No data changes. |
| 2 | **Import provenance and batches** | `import_batches` + per-record provenance (replacing the `[import:…]` notes, with a migration of existing trips); file hash; saved mappings per layout; the older `/imports` path folded into the wizard. |
| 3 | **Matching, diff and conflicts** | LR / Shipment ID keys; changed and conflict outcomes with field diffs; truck list conflicts against VMS driver changes; review-before-create for vehicles, drivers, places and vendors. |
| 4 | **Review queue, reversal and status** | Review & conflicts tab, batch reversal, status view (§8.5). |
| 5 | **Booking cost columns** | After Q1 and Q3: import Loading, Unloading, Diesel, Toll and Commission correctly, with double-count protection against advances and fuel. Toll tab under Fuel & toll. |
| 6 | **Stage B connector** | Only after Q4: Google Drive *or* Microsoft Graph, read-only, feeding module 2's pipeline. |
| 7 | **Historical files** | Import the trip history, salary advance and driver club workbooks once received, and validate against the rules above. |

---

## 9. Open questions for MRF / SMS Logistics

- **Q1:** Booking "Loading Charges" / "Unloading Charges": money **paid out** (hamali, labour) or **billed** to the customer? Are they also paid as loading/unloading advances?
- **Q2:** "Trip Advance" is 1500 on every row. Is that the real amount paid, or a default?
- **Q3:** "Commssion" (200 / 700): who pays whom?
- **Q4:** Where do the master workbooks live: on a PC, Google Drive / Sheets (the AppSheet source), OneDrive / SharePoint, or email?
- **Q5:** From which date should VMS be the source of truth for trips (proposed: 2026-10-09)?
- **Q6:** Please send the historical workbooks offered on the call (trip history, salary advance, driver club).
- **Q7:** Are "SAM TPT" and "SAM TRANSPORT" the same vendor?

---

## 10. Answers (2026-10-09) and what was built

| Q | Answer from SMS Logistics | Effect |
|---|---|---|
| Q1 Loading / unloading | Paid, depending on the lane | Treated as lane **costs**. If the same charge is paid as a loading/unloading advance, the booking sheet's line is reversed (the payment wins). A booking imported for a trip that already has that advance doesn't post the charge again. |
| Q2 Trip advance 1500 | Default for some lanes; varies by lane | The rate card has a **Trip advance** per lane (column "Trip advance" in the rate sheet too). A trip, loading or unloading advance request is pre-filled from the trip's lane. |
| Q3 Commission | Leave it | Unchanged. |
| Q4 Workbook location | No access to their storage | No connector built (module 6 waits). A direct fetch is reliable only through a connector to a shared cloud file with version tracking (§6). Until then: upload. |
| Q5 Cut-over date | 2026-10-09 accepted | Same date as settlement tracking. |
| Q6 Historical workbooks | Not yet | Module 7 waits. |
| Q7 SAM TPT / SAM TRANSPORT | Same vendor | Vendor names are matched with TPT = TRANSPORT(S). |

### Module status

| # | Module | Status |
|---|---|---|
| 1 | Navigation | **Done:**<br>- Groups: Operations · Fleet · Finance · Analytics · Data · Admin · More.<br>- "Excel imports" page (documents moved to Documents & compliance; the old `?tab=documents` link redirects there).<br>- "Offline data on this device" replaces "Sync center"; the top-bar label says "Up to date" only after a completed sync.<br>- `/legacy` removed. |
| 2 | Batches and provenance | **Done:**<br>- SHA-256 fingerprint; "this exact file was imported on …".<br>- Saved column mapping per sheet layout (`import_mappings`).<br>- Batch id on every record created (`importBatchId`).<br>- `importKeys`, `importSnapshot` and `importSource` on trips (replacing keys in notes; old trips are recognised and moved over as they are seen).<br>- Period found in the file. |
| 3 | Matching, changes, conflicts | **Done:**<br>- Booking identity: LR → Shipment ID → date + vehicle + destination.<br>- New outcomes: changed, conflict and review. Changes are applied only with "Apply the changes"; conflicts never; freight already posted is a conflict.<br>- A truck list never replaces a driver changed in VMS.<br>- Unknown vehicles, drivers, customers and transporters → "Needs review" until "Create them" is ticked.<br>- An LR already in VMS → the same trip (it was silently dropped before). |
| 4 | Review, undo, status | **Done:**<br>- Status & history tab: last import per kind of data with its time (never "synced") and rows to review.<br>- Batch panel with the rows not applied.<br>- Undo: trips and advances withdrawn, postings reversed, default drivers ended, new vehicles and drivers withdrawn when unused. Refused if anything was done with them in VMS. |
| 5 | Booking cost columns | **Done** per Q1–Q3; Toll tab on Fuel & toll. |
| 6 | Cloud connector | **Waiting** for access to MRF's storage (Q4). |
| 7 | Historical workbooks | **Waiting** for the files (Q6). |

