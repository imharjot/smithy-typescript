import { describe, expect, test as it } from "vitest";

import { createSerdeContext } from "./serdeContext";

describe(createSerdeContext.name, () => {
  it("exposes config keys and lets later layers override them", () => {
    const config = { a: 1, b: 2 };
    const context = createSerdeContext(config, { b: 3 }, { c: 4 });
    expect(context.a).toBe(1);
    expect(context.b).toBe(3);
    expect(context.c).toBe(4);
  });

  it("does not modify the config", () => {
    const config = { a: 1 };
    createSerdeContext(config, { a: 2 });
    expect(config).toEqual({ a: 1 });
  });

  it("copies the config once per client", () => {
    const config = { a: 1 };
    const first = createSerdeContext(config, {});
    const second = createSerdeContext(config, {});
    expect(Object.getPrototypeOf(first)).toBe(Object.getPrototypeOf(second));
    expect(Object.getPrototypeOf(first)).not.toBe(config);
  });

  it("does not see config changes made after the first request", () => {
    const config: { a: number } = { a: 1 };
    createSerdeContext(config, {});
    config.a = 2;
    expect(createSerdeContext(config, {}).a).toBe(1);
  });
});
