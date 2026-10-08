import { describe, expect, it } from "vitest";
import { shortPlaceName } from "./trip";

describe("short place names", () => {
  it("uses the city when known", () => {
    expect(shortPlaceName("Chakan Chilling Centre", "Pune")).toBe("Pune");
  });

  it("takes the locality after a comma", () => {
    expect(shortPlaceName("MRF Plant, Sriperumbudur")).toBe("Sriperumbudur");
  });

  it("drops facility words from the end, never the whole name", () => {
    expect(shortPlaceName("Chakan Chilling Centre")).toBe("Chakan");
    expect(shortPlaceName("Vashi APMC Market")).toBe("Vashi");
    expect(shortPlaceName("Mysuru Distribution Centre")).toBe("Mysuru");
    expect(shortPlaceName("Nashik Dairy Hub")).toBe("Nashik");
    expect(shortPlaceName("Hosur Road DC")).toBe("Hosur Road");
    expect(shortPlaceName("Electronic City")).toBe("Electronic City");
    expect(shortPlaceName("Ennore Port Gate")).toBe("Ennore Port");
    expect(shortPlaceName("Depot")).toBe("Depot");
    expect(shortPlaceName("Mumbai")).toBe("Mumbai");
  });
});
