/** Values already copied and frozen here, so passing one on costs nothing. */
const owned = new WeakSet<object>();

/**
 * A copy of plain JSON that nobody can change any more. Everything else, a
 * date or a map as much as a function, could still change behind the world's
 * back or would not survive the journey to a player, and is refused.
 */
export const ownJson = (value: unknown, path: string): unknown => {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "object") {
    if (owned.has(value)) return value;
    const prototype = Object.getPrototypeOf(value) as unknown;
    if (Array.isArray(value))
      return keep(
        value.map((item, index) => ownJson(item, `${path}[${index}]`)),
      );
    if (prototype === Object.prototype || prototype === null)
      return keep(
        Object.fromEntries(
          Object.entries(value)
            .filter(([, inner]) => inner !== undefined)
            .map(([name, inner]) => [name, ownJson(inner, `${path}.${name}`)]),
        ),
      );
  }
  throw new Error(
    `${path} takes plain JSON: text, finite numbers, true, false, null, lists and simple objects.`,
  );
};

const keep = (value: object): object => {
  owned.add(value);
  return Object.freeze(value);
};
