/** Links that call a driver or open WhatsApp with a message typed in. Nothing is sent by VMS itself. */

export const telUrl = (phone: string): string => `tel:${phone.replace(/[^\d+]/g, "")}`;

/** Digits with the country code, or null when the number cannot be a mobile number. */
function whatsappNumber(phone: string | null | undefined): string | null {
  const raw = (phone ?? "").replace(/[^\d+]/g, "").replace(/^00/, "+");
  const digits = raw.replace(/\D/g, "");
  if (raw.startsWith("+") && !digits.startsWith("91")) return /^[1-9]\d{7,14}$/.test(digits) ? digits : null;
  const local = digits.replace(/^(?:91(?=\d{10}$)|0)/, "");
  return /^[6-9]\d{9}$/.test(local) ? `91${local}` : null;
}

export function whatsappUrl(phone: string | null | undefined, message: string): string | null {
  const number = whatsappNumber(phone);
  return number ? `https://wa.me/${number}?text=${encodeURIComponent(message)}` : null;
}

export type ContactTrip = { code: string; origin?: string | null; destination?: string | null; truck?: string | null };

export function driverMessage(name: string, trip?: ContactTrip | null): string {
  if (!trip) return `Hello ${name},`;
  const about = [`trip ${trip.code}`, trip.origin && trip.destination ? `${trip.origin} to ${trip.destination}` : null, trip.truck ? `truck ${trip.truck}` : null].filter(Boolean).join(", ");
  return `Hello ${name}, this is about ${about}. Please send your current location and expected arrival time.`;
}
