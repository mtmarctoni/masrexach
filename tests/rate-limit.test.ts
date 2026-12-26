import { describe, expect, it } from "vitest";
import { rateLimitKey } from "../src/lib/rate-limit";

describe("rateLimitKey", () => {
  it("counts each IPv4 address on its own", () => {
    expect(rateLimitKey("192.0.2.1")).toBe("192.0.2.1");
  });

  it.each([
    "2001:db8:1:2:3:4:5:6",
    "2001:db8:1:2::1",
    "2001:db8:1:2::",
    "2001:0DB8:0001:0002:0000:0000:0000:0001",
  ])("counts %s with its /64 network", (ip) => {
    expect(rateLimitKey(ip)).toBe("2001:db8:1:2::/64");
  });

  it.each([
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["2001:db8::3:4:5:6", "2001:db8:0:0::/64"],
    ["2001::2:3:4:5:6:7", "2001:0:2:3::/64"],
    ["::1", "0:0:0:0::/64"],
  ])("fills in the zeros that %s leaves out", (ip, key) => {
    expect(rateLimitKey(ip)).toBe(key);
  });

  it("counts an IPv4 address inside an IPv6 one as IPv4", () => {
    expect(rateLimitKey("::ffff:192.0.2.1")).toBe("192.0.2.1");
  });
});
