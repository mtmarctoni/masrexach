/**
 * The key that the contact limit counts a sender under. An IPv6 customer gets a
 * whole /64 network and can use any address in it, so that network counts as
 * one sender. An IPv4 sender counts per address.
 */
export function rateLimitKey(ip: string): string {
  // An IPv4 address can also come inside an IPv6 one: ::ffff:192.0.2.1.
  if (ip.includes(".")) return ip.slice(ip.lastIndexOf(":") + 1);

  // "::" stands for as many zero groups as are missing from the usual eight.
  const [left, right = []] = ip.split("::").map((part) => (part ? part.split(":") : []));
  const zeros = Array.from({ length: 8 - left.length - right.length }, () => "0");
  const network = [...left, ...zeros, ...right].slice(0, 4);
  return `${network.map((group) => Number.parseInt(group, 16).toString(16)).join(":")}::/64`;
}
