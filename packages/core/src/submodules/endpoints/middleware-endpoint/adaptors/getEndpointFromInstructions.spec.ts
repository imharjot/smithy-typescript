import { afterAll, afterEach, beforeEach, describe, expect, test as it, vi } from "vitest";

import { EndpointCache, getEndpointFromInstructions, mergeEndpointParameters, resolveParams } from "../../index";

describe(getEndpointFromInstructions.name, () => {
  afterAll(async () => {
    delete process.env.AWS_ENDPOINT_URL;
  });

  it("should pass the isCustomEndpoint flag to the provider without changing the client config", async () => {
    process.env.AWS_ENDPOINT_URL = "https://localhost";

    const config = {
      serviceId: "service id",
      isCustomEndpoint: false,
      endpointProvider: vi.fn(),
    };

    await getEndpointFromInstructions(
      {},
      {
        getEndpointParameterInstructions() {
          return {};
        },
      },
      config
    );

    expect(config.endpointProvider).toHaveBeenCalledWith(
      expect.objectContaining({ isCustomEndpoint: true }),
      undefined
    );
    expect(config.isCustomEndpoint).toBe(false);
  });

  it("should not use externally configured endpoint if code-level endpoint was set", async () => {
    process.env.AWS_ENDPOINT_URL = "https://localhost";

    const config = {
      serviceId: "service id",
      isCustomEndpoint: true,
      endpointProvider: vi.fn().mockReturnValue(Symbol.for("endpoint")),
    };

    const endpoint = await getEndpointFromInstructions(
      {},
      {
        getEndpointParameterInstructions() {
          return {};
        },
      },
      config
    );

    expect(config.isCustomEndpoint).toBe(true);
    expect(endpoint).toBe(Symbol.for("endpoint"));
  });

  describe("logging", () => {
    beforeEach(() => {
      process.env.AWS_ENDPOINT_URL = "https://localhost";
    });

    afterEach(() => {
      delete process.env.AWS_ENDPOINT_URL;
    });

    it("should log the resolved configured endpoint", async () => {
      const debug = vi.fn();
      const config = {
        serviceId: "service id",
        isCustomEndpoint: false,
        endpointProvider: vi.fn(),
      };
      const context = { logger: { debug } };

      await getEndpointFromInstructions(
        {},
        {
          getEndpointParameterInstructions() {
            return {};
          },
        },
        config,
        context as any
      );

      expect(debug).toHaveBeenCalledWith(expect.stringContaining("resolved endpoint from config: https://localhost"));
    });
  });

  describe("endpoint provider with a cache", () => {
    const instructions = {
      getEndpointParameterInstructions: () => ({
        Region: { type: "builtInParams", name: "region" } as const,
        Bucket: { type: "contextParams", name: "Bucket" } as const,
      }),
    };

    const createConfig = (region: string) => {
      const cache = new EndpointCache({ size: 50, params: ["Region", "Bucket"] });
      const provider = vi.fn((params: any) => cache.get(params, () => ({ url: new URL(`https://${params.Bucket}`) })));
      return {
        provider,
        config: { region, endpointProvider: Object.assign(provider, { cache }), isCustomEndpoint: false },
      };
    };

    it("skips parameter resolution and the provider for inputs seen before", async () => {
      const { provider, config } = createConfig("us-west-2");

      const first = await getEndpointFromInstructions({ Bucket: "a" }, instructions, config);
      const second = await getEndpointFromInstructions({ Bucket: "a" }, instructions, config);
      const other = await getEndpointFromInstructions({ Bucket: "b" }, instructions, config);

      expect(second).toBe(first);
      expect(other).not.toBe(first);
      expect(provider).toHaveBeenCalledTimes(2);
    });

    it("shares one resolution between an auth scheme provider and the endpoint middleware", async () => {
      const cache = new EndpointCache({ size: 50, params: ["Region", "Bucket"] });
      const rules = vi.fn((params: any) => ({ url: new URL(`https://${params.Bucket}`) }));
      const provider = (params: any) => cache.get(params, () => rules(params));
      const config = {
        region: "us-west-2",
        endpointProvider: Object.assign(provider, { cache }),
        isCustomEndpoint: false,
      };
      const input = { Bucket: "a" };

      for (let i = 0; i < 2; ++i) {
        const authParameters = mergeEndpointParameters(
          { operation: "HeadObject" },
          await resolveParams(input, instructions, config)
        );
        provider(authParameters);
        await getEndpointFromInstructions(input, instructions, config);
      }

      expect(rules).toHaveBeenCalledTimes(1);
      expect(cache.size()).toEqual(2);
    });

    it("follows a config entry that middleware replaces for one request", async () => {
      const { config } = createConfig("us-west-2");
      const regionProvider = () => Promise.resolve("us-west-2");
      const redirected = () => Promise.resolve("eu-west-1");
      (config as any).region = regionProvider;
      const instructionsWithProvider = instructions;
      const regionOf = async () =>
        (await getEndpointFromInstructions({ Bucket: "a" }, instructionsWithProvider, config)).url.href;

      const before = await regionOf();
      (config as any).region = redirected;
      const during = await regionOf();
      (config as any).region = regionProvider;
      const after = await regionOf();

      expect(config.endpointProvider).toHaveBeenCalledTimes(2);
      expect(during).toBe(before);
      expect(after).toBe(before);
      const calls = (config.endpointProvider as any).mock.calls.map((c: any[]) => c[0].Region);
      expect(calls).toEqual(["us-west-2", "eu-west-1"]);
    });

    it("keeps endpoints of clients with different client values apart", async () => {
      const west = createConfig("us-west-2").config;
      const east = createConfig("us-east-1").config;

      await getEndpointFromInstructions({ Bucket: "a" }, instructions, west);
      await getEndpointFromInstructions({ Bucket: "a" }, instructions, east);

      expect(west.endpointProvider).toHaveBeenCalledTimes(1);
      expect(east.endpointProvider).toHaveBeenCalledTimes(1);
    });
  });
});
