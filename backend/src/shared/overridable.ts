/** Lets a config object made of getters be assigned to: an assigned value wins over the configuration source. */
export function overridable<T extends object>(config: T): T {
  for (const [key, property] of Object.entries(Object.getOwnPropertyDescriptors(config))) {
    const read = property.get;
    if (!read) continue;
    let assigned: { value: unknown } | null = null;
    Object.defineProperty(config, key, {
      enumerable: true,
      get: () => (assigned ? assigned.value : read.call(config)),
      set: (value) => {
        assigned = { value };
      },
    });
  }
  return config;
}
