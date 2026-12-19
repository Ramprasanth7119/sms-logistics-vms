# Payment follow-up: sidebar, and ask finance why a trip is pending

Status: in review
Branch: feat/payment-follow-up (on top of feat/trip-payments-view)
Approved-by: Ramprasanth, 2026-12-19

## 1. Outcome
Admin clicks View trips next to Overdue, sees the trips in a sidebar, ticks some, and sends "Why is this pending?" to finance. Finance gets it in the bell, replies in the same sidebar, and admin gets the reply in the bell.

## 2. Goals and non-goals
- Part 1 (screen only, asked for by Ramprasanth 2026-12-19): View trips on analytics and the payment tiles on the dashboard open a sidebar with a short list. A trip opens its own page. A link opens the full list.
- Part 2: ask finance, and reply, inside the app.
- Non-goal: email, WhatsApp or SMS. The bell only.
- Non-goal: a chat. One question, one reply. A new question can follow a reply.
- Non-goal: changing who sets the payment status. It stays `invoice.manage`.

## 3. Actors and permissions
No new permission and no role change.

| Who | Ask | Reply | Read |
|---|---|---|---|
| signed out | 401 | 401 | 401 |
| tenant_admin | yes | yes | yes |
| finance_manager | yes | yes | yes |
| vendor_admin (has `finance.read`, but for its own trucks only) | 403 | 403 | 403 |
| everyone else, and client logins | 403 | 403 | 403 |

Ask and read need `finance.read` and tenant scope. Reply needs `invoice.manage`.

## 4. Happy path
1. Admin opens the sidebar for Overdue, Billed or Unbilled and ticks one or more trips.
2. Admin presses Ask finance. The message is already filled in ("Why is this payment pending?") and can be edited.
3. Every finance user gets one notification: "Admin asks about 3 trips".
4. Finance clicks it. The sidebar opens with the question, the trips and a reply box. Each trip links to its page, where the payment status is updated as today.
5. Finance replies. Admin gets "Finance replied", with the text, and the trip shows the reply.

## 5. Contract
- New collection `payment_questions`, policy `tenant`: `tripIds` (1 to 50), `message`, `status` (`open` or `answered`), `askedBy`, `askedAt`, `reply`, `repliedBy`, `repliedAt`. Unique index `payment_questions_open_trip_uq` on tenant and tripIds while open (one open question per trip); indexes `payment_questions_trip_idx` and `payment_questions_status_idx` for the lists.
- `POST /payment-questions` `{ tripIds, message }`: message 1 to 500 characters.
- `GET /payment-questions?status=&tripId=`: newest first, paged.
- `POST /payment-questions/:id/reply` `{ reply }`: 1 to 500 characters.
- `GET /payment-questions/:id`: one question, for the bell's link.
- `GET /trips?payment=` also returns `paymentQuestion` (latest question of each trip) to the office and finance.
- `notification_deliveries` gains a nullable `link`, returned by the inbox, so the bell opens the sidebar. Old rows have none and behave as today.
- Audit events: `payment_question.asked`, `payment_question.answered`.

## 6. Acceptance criteria (to be written first, in `apps/web/test/integration/payment-questions.test.ts`)
1. Signed out 401; driver, operator, viewer, vendor admin and client login 403 on every route.
2. A question notifies each active finance user once, however many trips it holds, and not the person who asked.
3. A trip that is paid, not completed, unknown or from another tenant is refused and nothing is stored.
4. A trip with an open question cannot be asked about again (409 that names the trip).
5. A reply notifies the person who asked and closes the question. A second reply gets 409.
6. Both actions write an audit row in the same transaction.
7. Another tenant sees none of it.

## 7. Edge cases decided
| Case | Decision |
|---|---|
| No active finance user exists | Refused with "There is no finance login yet", so a question is never lost |
| Trip becomes Paid while the question is open | The question closes itself, with "Marked as paid" as the reply |
| Double click on Send | Second one gets the 409 of rule 4 |
| Offline | Asking and replying need a connection; the button says so |
| More than 50 trips ticked | The button asks to choose 50 or fewer |

The edge-case catalogue was swept by the author, not by the separate analyst agent.

## 8. Alternatives considered
1. Use the alerts module: rejected, because finance has no `alert.read`, and giving it is a role change.
2. A comment thread on each trip: rejected, because one question about 20 trips would need 20 messages.

## 9. Questions for the lead
- Is it right that admin and finance can both ask and reply, with the existing `finance.read` and `invoice.manage`? Built that way unless told otherwise.
- The three indexes are on a new, empty collection, so there is no migration of existing data. They are created the same way as for every other collection.

## Changes after approval
- The person who asked cannot reply to their own question (409).
- Finance logins do not see the tick boxes: they are the ones who answer. The API still allows it.
- A question about several trips closes by itself only when all of them are paid.
- Ramprasanth approved the summary in chat on 2026-12-19; the details above are in this file for Karthick.

## Checkpoints
Checkpoint: PASS c3dc2af 2026-12-19 independent review, 1 must-fix fixed
- Must fix, fixed: no test covered a question closing when a VMS invoice is paid in full. Test added; the code was already right.
- Optional, fixed: a bell link opens only if it is a page of this site; a trip already asked about says why its tick box is off.
- Optional, kept: trip-billing and payment-questions import each other; both are used only when called.
