const snapshots = new WeakMap<object, object>();

/**
 * @internal
 * CAUTION: later changes to the config are not visible, and the config keys are inherited, not own properties.
 */
export const createSerdeContext = <T = any>(config: object, ...layers: object[]): T => {
  let snapshot = snapshots.get(config);
  if (snapshot === undefined) {
    snapshot = { ...config };
    snapshots.set(config, snapshot);
  }
  return Object.assign(Object.create(snapshot), ...layers);
};
