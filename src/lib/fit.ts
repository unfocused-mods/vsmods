/** Those of a list that fit into so many characters, from its start. An answer has an end, however much somebody wrote. */
export function fitting<T>(l: T[], textOf: (x: T) => string, most: number): Set<T> { let n = 0; return new Set(l.filter((x) => (n += textOf(x).length) <= most)); }
