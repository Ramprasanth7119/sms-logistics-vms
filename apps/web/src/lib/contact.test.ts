import { describe, expect, it } from "vitest";
import { driverMessage, telUrl, whatsappUrl } from "./contact";

describe("telUrl", () => {
  it("keeps digits and the plus sign only", () => {
    expect(telUrl("+91 98765 43210")).toBe("tel:+919876543210");
    expect(telUrl("098765-43210")).toBe("tel:09876543210");
  });
});

describe("whatsappUrl", () => {
  it("adds 91 to an Indian mobile number, however it was typed", () => {
    for (const p of ["9876543210", "09876543210", "+91 98765 43210", "919876543210", "0091 98765 43210"]) expect(whatsappUrl(p, "Hi")).toBe("https://wa.me/919876543210?text=Hi");
  });
  it("keeps another country's code", () => {
    expect(whatsappUrl("+65 9123 4567", "Hi")).toBe("https://wa.me/6591234567?text=Hi");
  });
  it("has no link for a missing number, a landline or a short number", () => {
    for (const p of [null, undefined, "", "12345", "044 2345 6789", "+91 12345"]) expect(whatsappUrl(p, "Hi")).toBeNull();
  });
  it("encodes the message", () => {
    expect(whatsappUrl("9876543210", "A & B?\nC")).toBe("https://wa.me/919876543210?text=A%20%26%20B%3F%0AC");
  });
});

describe("driverMessage", () => {
  it("names the trip, route and truck, and asks for the location and arrival time", () => {
    expect(driverMessage("Ravi", { code: "TRP-1", origin: "Chennai", destination: "Salem", truck: "TN 01 AB 1234" })).toBe(
      "Hello Ravi, this is about trip TRP-1, Chennai to Salem, truck TN 01 AB 1234. Please send your current location and expected arrival time.",
    );
  });
  it("leaves out what is not known", () => {
    expect(driverMessage("Ravi", { code: "TRP-1" })).toBe("Hello Ravi, this is about trip TRP-1. Please send your current location and expected arrival time.");
    expect(driverMessage("Ravi")).toBe("Hello Ravi,");
  });
});
