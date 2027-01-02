/** What one connection has. An IPv6 connection has more addresses than anybody can count, and changes them by itself: the first half is what stays. */
export function connection(address: string): string {
  const a = address.trim().toLowerCase().replace(/%.*$/, ''), v4 = /^(?:::ffff:)?(\d+\.\d+\.\d+\.\d+)$/.exec(a)?.[1]; if (v4) return v4; if (!a.includes(':')) return a;
  const [front = '', back] = a.split('::'), f = front.split(':').filter(Boolean), b = (back ?? '').split(':').filter(Boolean), all = back === undefined ? f : [...f, ...Array<string>(Math.max(8 - f.length - b.length, 0)).fill('0'), ...b];
  return `${all.slice(0, 4).map((x) => x.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}
