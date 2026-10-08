import "server-only";
// Module "alerts": alert engine, rules, notifications (channels, targets, deliveries, inbox,
// WhatsApp webhook) and the background jobs (alert scanner, notification dispatcher,
// housekeeping, outbox relay, event-log consumer).
import "./collections";
import "./routes";
import "./jobs";
