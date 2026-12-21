# Call or WhatsApp the driver from the screen

Status: in review
Branch: feat/driver-call-whatsapp (on top of feat/payment-follow-up)
Approved-by: Ramprasanth, 2026-12-19 (asked for in chat; screen-only, short form)

## Outcome
Next to a driver, staff press **Call** and the phone's call app opens with the number, or press **WhatsApp** and the chat with that driver opens with a message already typed. No number is copied or typed.

## What changes
1. Call opens `tel:`. WhatsApp opens `https://wa.me/<number>?text=...` in a new tab. On a phone this opens the WhatsApp app; on a computer, WhatsApp Web or the desktop app.
2. Places: the trips board, the trip page, the truck panel on the live map, and the vehicle's own page. Elsewhere the phone number stays a link that calls.
3. The message names the trip, the route and the truck, and asks for the current location and arrival time. Without a trip it is only a greeting. The person can change it, and must press Send in WhatsApp.

## Rules
- A 10-digit Indian number gets 91 in front. A number with a country code is used as it is. If a number cannot be a mobile number, only Call is shown.
- On trips the buttons show for assigned, dispatched and running trips, as Call does today.
- No amount goes into the message.
- VMS does not know whether the call was answered or the message was sent, so it records neither.

## Not in this change
- TigerJump: waiting for access.
- Automatic calls or automatic WhatsApp messages. They need a paid calling or WhatsApp Business service.

## Questions for the lead
- The "Auto-call ... answered, confirmed <place>" lines on late trips are a simulation: no call is made. Remove them, or label them "Demo"? Recommended: remove them now that staff have real buttons. Left as they are until decided.

## Checkpoints
Checkpoint: PASS 0d836df 2026-12-19 independent review, 0 must-fix
- Kept: a foreign number typed without its + or 00 can look like an Indian number (65 9123 4567). Drivers here have Indian numbers; type the + for any other.
- Kept: on the trips list the row is itself a link, so Call and WhatsApp there are buttons, as Call was before.
