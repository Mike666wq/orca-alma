/** Strips `undefined` members (and turns `undefined` array items into `null`) so a value is pure JSON. */
export function json<T>(value: T): T
