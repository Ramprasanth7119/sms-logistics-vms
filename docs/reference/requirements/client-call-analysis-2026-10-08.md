# V-ONE VMS: Client Call Analysis (SMS Logistics / MRF fleet)

**Date of call:** 8 October 2026, 12:16–12:35 IST (two recordings, ~4 min unrecorded gap)
**Analysis produced:** 8 October 2026
**Confidential:** contains the client's driver names, phone numbers and freight rates. Keep local.

---

## 1. The recordings

| | Part 1 | Part 2 |
|---|---|---|
| File | `EMS _ Microsoft Teams - Google Chrome 2026-10-08 12-16-17.mp4` | `EMS _ Microsoft Teams - Google Chrome 2026-10-08 12-26-44.mp4` |
| Duration | 6:09 | 9:11 |
| Size | 313 MB | 694 MB |
| Format | 1920×1032, 60 fps, AAC stereo 48 kHz | same |

**Participants (3):** `sms logistics` (SL, the client, sharing the screen), `Shankar (Guest)` (S), `Ramprasanth S` (RS, recorder).

**Title note:** the Teams meeting is named *"EMS"*, but the whole call is about the **vehicle / fleet system (VMS)** for SMS Logistics' MRF-contracted trucks. Nothing in it concerns the energy-monitoring EMS.

**Method:** every 5-second frame was reviewed (184 frames), with full-resolution crops of each distinct shared screen. The audio is Tamil/Tanglish and was machine-translated to English (Whisper small). Quotes below are indicative, not verbatim; the substance is consistent across both parts.

---

## 2. What was shown: screen timeline

| Time | Screen | What it is |
|---|---|---|
| P1 0:00–0:35 | Excel **INDENT SHEET-26**, tab *October* | Daily customer indents. Monthly tabs Feb → Oct plus a *Freight Framework* tab. |
| P1 0:40–3:30 | **AppSheet "MRF SMS LOGISTICS" → MRF Tracking** | The live vehicle board (36 trucks), grouped by status. A detail view of TN36BT8674 was opened at ~2:56. |
| P1 3:30–3:35 | File-open dialog | Opening the booking workbook |
| P1 3:35–5:55 | Excel **Today Booking**, tab *Oct* | LR / shipment register for trips 30–49 (4–6 Oct) |
| P1 5:55–6:09 | Screen share stopped | |
| P2 0:00–0:40 | INDENT SHEET-26 again | A **driver** amount column is now filled (1500 / 2500) |
| P2 0:45–4:05 | **AppSheet → Advance** | Driver advance ledger, grouped by date (13 Sep → 8 Oct). Detail of an advance at ~2:15; old/legacy rows scrolled at ~2:50–4:00. |
| P2 4:20–5:20 | Excel **June'26 FG Freight**, *Table 1* | The agreed lane rate card (freight framework) |
| P2 5:25 | WhatsApp Web (incidental) | |
| P2 5:30–7:00 | AppSheet → Advance again | |
| P2 7:00–9:11 | Discussion with video tiles only | Wrap-up and next steps |

---

## 3. The client's current system, field by field

### 3.1 AppSheet "MRF SMS LOGISTICS" → *MRF Tracking* (the daily board)
Columns: Vehicle Number · Date · Driver Name · Mobile Number · Customer Name · Department · Origin · Destination · Current Location · Loading Date · Reached Date · Status · Load · Opening KM · Current KM

Status groups on 8 Oct: **Waiting For Loading 12 · Waiting For Unloading 16 · Intransit 6 · No Driver 1 · Maintenance 1**, which adds up to 36. That matches the 36 trucks in *MRF truck details.xlsx* exactly.
- **Customers seen:** MRF, Britannia, Freight Tiger, Evergreen Sainath, JSM Logistics, Raaho TPT. *Department* is always "MRF".
- **Load values:** Load / No Load / Not Assigned.
- **Lanes seen:** Cochin Port, Perambalur TCR/TCC, Kottayam, Medak, Pondicherry, Paramount, Perundurai, Vizag, Malur, Guntur, Nellore, Nelamangala, Shimmoga, Minjur, TVT, Arakonam, Kothur, Salem, Chennai, and destinations in KA/TN/AP/TS/KL.

### 3.2 AppSheet → *Advance*
Columns: Date · Advance ID · User · Request Date · Vehicle No · Driver Name · Mobile Number · Status (Request / Paid) · Advance Amount · Advance Type · Total Advance · Narration

- **Detail view adds:** Last Advance Date · Total Advance Month · Month · Bank Name · Account Holder Name · Account Number · IFSC Code.
- **Advance types:** Trip, Food, Unloading, Salary, Maintenance Team, Clerk Other (vehicle "OTHER").
- **Volume:** 7–65 entries a day (date rail: 13/09 = 14, 16/09 = 52, 26/09 = 65, 08/10 = 30 and growing during the call).
- **Scope:** advances go to MRF drivers and also to "Milk" and "Egg" drivers and non-fleet vehicles (TN36AU…, AP03TJ…, KA50A2051), so the advance book covers more than the 36 MRF trucks.

### 3.3 Excel *INDENT SHEET-26*
INDENT DATE · TYPE (ACTUAL) · ORIGIN (plant code: AKM, TVT, MDK, PDY, TCR) · DESTINATION · VEHICLE NO · DRIVER NAME · MOBILE NUMBER · STATUS (PLACED green / PENDING amber) · driver (₹1,500 / ₹2,500) · KM · Freight/KM · Assumed Profit

The last three columns were empty on screen. On 8 Oct there were 6 indents, 5 placed and 1 pending (MDK → Krishnagiri ISO).

### 3.4 Excel *Today Booking*
Date (dd.mm.yy) · Reference No (N/A) · Month (Oct-26) · Trip No · LR NO · Shipment ID · Consignor · Consignee · Origin · Destination · Vehicle No · Opening KM …

Trips 30–49 run 4–6 Oct. Consignors are MRF and Britannia Industries Ltd. Some vehicles are **not in the fleet** (TN45CV9933, TN12AQ4348, TN45CV0628), so these are **market-hire** trips.

### 3.5 Excel *June'26 FG Freight*
Cluster (S1) · Source (AKM) · Destination · Transit Time (days) · Vehicle Type (32ft MA) · Jun'26 Total Freight · Loading · Unloading · Net freight June (= total − loading − unloading) · Market Freight

22 lanes from AKM were visible (₹12,974 Sri City OE → ₹64,023 Paravoor Export).

---

## 4. What the client asked for (from the audio)

1. **Indents should come in automatically.** "The customer's order… MRF will be in plan… if I give this mail… if it is automatic, it should be loaded." Indents arrive by **email**. They can send them "in any way" (Excel). *Built now:* Excel import. *Later:* parsing the email.
2. **One board with the current details,** with customer, origin, destination, loading date and current location; "this is the fix". Driver and order **change during the day, up to 3 times**, so updates have to be quick.
3. **Daily Excel feed.** "We upload it daily… if we feed in XL we can put every expense… it is automatically available… we will get one number." They want the daily booking Excel imported and the expenses to roll up into one P&L figure.
4. **Advance flow** (Part 2, 0:35–3:20):
   - Advances are paid **from the SMS account to the driver's bank account**.
   - Operations raises the **request list**. Accounts logs in, sees the **payment list**, pays, and the entry shows the **payment ID**.
   - Operations must see that it was paid, so they know when a driver calls.
   - "You have to choose the **half amount**" when selecting origin (AKM) → destination → driver number. **Unclear; see open questions.**
5. **Driver monthly history:** "I will get total advance… I will know I have given so much advance to the driver… month end, automatically". Includes month-end expenses and maintenance.
6. **Freight framework drives validation:** "This is our agreement freight… loading and unloading… if you feed this data it will validate automatically… we will automatically take it" into the trip.
7. **Unloading in the morning.** Drivers travel overnight and reach in the morning, so the unloading request comes then.
   - **Geofence auto-request** (raise the request when the truck nears its destination) was discussed and **deliberately deferred**: "for now… manual… after a few days if it is reliable."
8. **Misuse control:** "One side driver has taken the unloading charge… he has gone out… they will misuse." The answer was "We can keep the **upper and lower**" limits on advances.
9. **Trip creation:** "First you are creating the load, then assigning… in the creation of the trip the driver is default; the driver is the only one who changes."
10. **Month-end reports** as Excel or live P&L, **in the same format** they use today. They will send samples of trip history, salary advance and the "driver club" report Excel so data can be fed in.

---

## 5. Data-quality problems visible in the current tools

| Where | Problem |
|---|---|
| Advance detail | **Month = 46296.** An Excel serial date leaked into a text field. |
| Advance detail | **Total Advance Month = "$4,000.00".** Shown in dollars, not ₹. |
| Advance detail | **Account number shown as "32,471,779,445".** Formatted as a number; leading zeros would be lost. |
| Advance list (legacy rows) | Blank Date and Driver Name. User is a personal Gmail address. Vehicle written as "TN 36 CZ 2404" with spaces. |
| Tracking vs truck list | **TN36BS9048:** AppSheet says NAGARAJAN M, the truck list and indent sheet say A SANKAR. Driver changes aren't propagating. |
| Tracking | Trucks in **Waiting For Loading** with *No Load* / *Not Assigned* and no destination (TN36BS8168, TN36BS6033). The status means "free", not "loading". |
| Indent sheet | Freight / Freight-per-KM / Assumed Profit columns exist but are empty, so profit can't be seen. |

---

## 6. How the new build answers this (`Desktop\vone_vms`, branch `standalone-mongodb`)

| Client need | In the app |
|---|---|
| Daily board | **Vehicle Tracking** page: same columns and status groups, with one-tap location/KM update. A trip moving on updates the board automatically. |
| Indents | **Indents** page: monthly view. *Place vehicle* creates the trip. Excel import of the indent sheet. |
| Bookings / LR | **Trips & LR**: Excel import of *Today Booking*. Market-hire vehicles are kept. |
| Advance flow | **Advances**: request → accounts *Mark paid* with **UTR / payment reference** (required) → locked. Payment list filter, driver's month total and bank details shown. |
| Upper / lower limits | **Settings → Advance limits** per type, enforced on the server. |
| Driver month-end | **Drivers** page: month-by-month advance statement. Month-end Excel has a *Driver Totals* sheet. |
| Freight validation | **Freight Framework**: new trips take freight + loading/unloading from the lane rate. Excel import reads the month from the `Jun'26` header. |
| Driver default | The trip form defaults the driver from the vehicle and lets you change it. |
| One number / month-end | **P&L Reports** by trip → vehicle → customer → company, with Excel export. |
| Data quality | Dates stored as dates, ₹ everywhere, account numbers kept as text, registration numbers normalised, IFSC validated. |

---

## 7. Open questions for the client

1. **"Half amount".** Is the trip advance fixed at 50% of the indent's driver amount (₹1,500 → ₹750)? If so, the form can pre-fill it.
2. **Who is the tenant?** Is "Department = MRF" the vendor (with Milk / Egg / Dry / Apollo as other departments) and are Britannia, Freight Tiger etc. *customers*? This decides how the multi-vendor P&L is split.
3. **Rate card coverage.** Only AKM-source lanes were shown. Trips from Perambalur, Cochin, Kottayam and others will show ₹0 freight until those lanes are added. Please send the full framework, all sources.
4. **Market-hire trips.** Is *Market Freight* what SMS pays the hired truck? If so, it should be a cost on those trips.
5. **Indent email.** Can we get two or three sample indent emails, to plan automatic import?
6. **Historical data.** Please send trip history, salary advance and driver club report Excel (as they offered) for loading.
7. **Notifications.** Who should get WhatsApp/Telegram alerts (advance requested, paid, document expiry)?
8. **GRN view.** The AppSheet has a *GRN* view that wasn't opened. What does it hold?

## 8. Next steps

- Send the client a staging link with logins for operations and accounts (needs a cloud MongoDB plus hosting).
- Collect the files in §7 and load them.
- Phase 2: email indent import, notifications, document upload (RC/insurance/PODs), GPS provider adapter, and geofenced unloading requests, which the client deferred until manual use is stable.
