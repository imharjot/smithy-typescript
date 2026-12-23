import { describe, expect, test as it } from "vitest";

import { EndpointCache } from "./EndpointCache";
import { CLIENT_PARAMS } from "./clientParams";

describe(EndpointCache.name, () => {
  const endpoint1: any = {};
  const endpoint2: any = {};

  it("should store and retrieve items", () => {
    const cache = new EndpointCache({
      size: 50,
      params: ["A", "B", "C"],
    });

    expect(cache.get({ A: "b", B: "b" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.get({ A: "b", B: "b" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.get({ A: "b", B: "b", C: "c" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.get({ A: "b", B: "b", C: "c" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.get({ A: "b", B: "b", C: "cc" }, () => endpoint2)).toBe(endpoint2);
    expect(cache.get({ A: "b", B: "b", C: "cc" }, () => endpoint2)).toBe(endpoint2);

    expect(cache.size()).toEqual(3);
  });

  it("should accept a custom parameter list", () => {
    const cache = new EndpointCache({
      size: 50,
      params: ["A", "B"],
    });

    expect(cache.get({ A: "b", B: "b" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.get({ A: "b", B: "b", C: "c" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.get({ A: "b", B: "b", C: "cc" }, () => endpoint2)).toBe(endpoint1);

    expect(cache.size()).toEqual(1);
  });

  it("bypasses caching if param values include the cache key delimiter", () => {
    const cache = new EndpointCache({
      size: 50,
      params: ["A", "B"],
    });

    expect(cache.get({ A: "b", B: "aaa|;aaa" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.size()).toEqual(0);
  });

  it("bypasses caching if param list is empty", () => {
    const cache = new EndpointCache({
      size: 50,
      params: [],
    });

    expect(cache.get({ A: "b", B: "b" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.size()).toEqual(0);
  });

  it("bypasses caching if no param list is supplied", () => {
    const cache = new EndpointCache({
      size: 50,
    });

    expect(cache.get({ A: "b", B: "b" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.size()).toEqual(0);
  });

  it("distinguishes an empty-string param from an absent one", () => {
    const cache = new EndpointCache({
      size: 50,
      params: ["A", "B"],
    });

    expect(cache.get({ A: "b", B: "" }, () => endpoint1)).toBe(endpoint1);
    expect(cache.get({ A: "b" }, () => endpoint2)).toBe(endpoint2);
    expect(cache.get({ A: "b", B: "" }, () => endpoint2)).toBe(endpoint1);
    expect(cache.get({ A: "b" }, () => endpoint1)).toBe(endpoint2);

    expect(cache.size()).toEqual(2);
  });

  it("should be an LRU cache", () => {
    const cache = new EndpointCache({
      size: 5,
      params: ["A", "B"],
    });

    for (let i = 0; i < 50; ++i) {
      cache.get({ A: "b", B: "b" + i }, () => endpoint1);
    }

    const size = cache.size();
    expect(size).toBeLessThan(16);
    expect(cache.get({ A: "b", B: "b49" }, () => endpoint2)).toBe(endpoint1);
    expect(cache.size()).toEqual(size);

    expect(cache.get({ A: "b", B: "b1" }, () => endpoint2)).toBe(endpoint2);
    expect(cache.size()).toEqual(size + 1);
  });

  describe("client areas", () => {
    const area = (region: string) => ({ values: { Region: region }, areaKey: JSON.stringify([["Region", region]]) });
    const params = (region: string, extra: Record<string, unknown>) => ({
      Region: region,
      ...extra,
      [CLIENT_PARAMS]: area(region),
    });

    it("separates entries by client values and shares them between equal clients", () => {
      const cache = new EndpointCache({ size: 50, params: ["Region", "Bucket"] });

      expect(cache.get(params("us-east-1", { Bucket: "a" }), () => endpoint1)).toBe(endpoint1);
      expect(cache.get(params("us-east-1", { Bucket: "a" }), () => endpoint2)).toBe(endpoint1);
      expect(cache.get(params("eu-west-1", { Bucket: "a" }), () => endpoint2)).toBe(endpoint2);
      expect(cache.size()).toEqual(2);
    });

    it("keys on a client value that the request overrides", () => {
      const cache = new EndpointCache({ size: 50, params: ["Region", "Bucket"] });

      expect(cache.get(params("us-east-1", { Bucket: "a" }), () => endpoint1)).toBe(endpoint1);
      expect(cache.get({ ...params("us-east-1", { Bucket: "a" }), Region: "other" }, () => endpoint2)).toBe(endpoint2);
    });
  });
});
