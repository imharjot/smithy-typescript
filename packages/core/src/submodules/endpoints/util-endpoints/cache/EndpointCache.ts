import type { EndpointParams, EndpointV2 } from "@smithy/types";

import { CLIENT_PARAMS, type ClientParamsState, ENDPOINT_INPUT, type EndpointInput } from "./clientParams";

interface CacheArea {
  data: Map<string, EndpointV2>;
  byInput: Map<string, EndpointV2>;
  operationParameters: string[];
}

/**
 * Cache for endpoint ruleSet resolution.
 *
 * @internal
 */
export class EndpointCache {
  private capacity: number;
  private data = new Map<string, EndpointV2>();
  private parameters: string[] = [];
  private areas = new Map<string, CacheArea>();

  /**
   * @param [size] - desired average maximum capacity. A buffer of 10 additional keys will be allowed
   *                 before keys are dropped.
   * @param [params] - list of params to consider as part of the cache key.
   *
   * If the params list is not populated, no caching will happen.
   * This may be out of order depending on how the object is created and arrives to this class.
   */
  public constructor({ size, params }: { size?: number; params?: string[] }) {
    this.capacity = size ?? 50;
    if (params) {
      this.parameters = params;
    }
  }

  /**
   * @param endpointParams - query for endpoint.
   * @param resolver - provider of the value if not present.
   * @returns endpoint corresponding to the query.
   */
  public get(endpointParams: EndpointParams, resolver: () => EndpointV2): EndpointV2 {
    const clientState = (endpointParams as any)[CLIENT_PARAMS] as ClientParamsState | undefined;
    if (clientState && this.parameters.length > 0) {
      const input = (endpointParams as any)[ENDPOINT_INPUT] as EndpointInput | undefined;
      if (input?.params !== endpointParams || input.cache !== this) {
        return this.getFromArea(clientState, endpointParams, resolver);
      }
      if (input.endpoint) {
        return input.endpoint;
      }
      const endpoint = this.getFromArea(clientState, endpointParams, resolver);
      this.store(input.state, input.key, endpoint);
      return endpoint;
    }
    const key = this.hash(endpointParams);
    if (key === false) {
      return resolver();
    }

    if (!this.data.has(key)) {
      if (this.data.size > this.capacity + 10) {
        const keys = this.data.keys();
        let i = 0;
        while (true) {
          const { value, done } = keys.next();
          this.data.delete(value as string);
          if (done || ++i > 10) {
            break;
          }
        }
      }
      this.data.set(key, resolver());
    }
    return this.data.get(key)!;
  }

  public size() {
    let size = this.data.size;
    for (const area of this.areas.values()) {
      size += area.data.size + area.byInput.size;
    }
    return size;
  }

  public getOperationParameters(clientState: ClientParamsState): string[] {
    return this.getArea(clientState).operationParameters;
  }

  /**
   * Lets a request skip resolving the full parameter set when its inputs were seen before.
   */
  public lookup(clientState: ClientParamsState, key: string): EndpointV2 | undefined {
    return this.getArea(clientState).byInput.get(key);
  }

  public store(clientState: ClientParamsState, key: string, endpoint: EndpointV2): void {
    const { byInput } = this.getArea(clientState);
    if (byInput.size > this.capacity + 10) {
      let i = 0;
      for (const evicted of byInput.keys()) {
        byInput.delete(evicted);
        if (++i > 10) {
          break;
        }
      }
    }
    byInput.set(key, endpoint);
  }

  private getArea(clientState: ClientParamsState): CacheArea {
    let area = this.areas.get(clientState.areaKey);
    if (!area) {
      if (this.areas.size > this.capacity) {
        this.areas.delete(this.areas.keys().next().value as string);
      }
      const { values } = clientState;
      area = {
        data: new Map(),
        byInput: new Map(),
        operationParameters: this.parameters.filter((param) => !(param in values)),
      };
      this.areas.set(clientState.areaKey, area);
    }
    return area;
  }

  /**
   * A client-level parameter that the request overrides (e.g. path style forced by the bucket name) joins the key.
   */
  private getFromArea(
    clientState: ClientParamsState,
    endpointParams: EndpointParams,
    resolver: () => EndpointV2
  ): EndpointV2 {
    const { values } = clientState;
    const area = this.getArea(clientState);

    let key = "";
    for (const param of area.operationParameters) {
      const raw = endpointParams[param];
      const val = raw == null ? "\0" : String(raw);
      if (val.includes("|;")) {
        return resolver();
      }
      key += val + "|;";
    }
    for (const param of Object.keys(values)) {
      const raw = endpointParams[param];
      if (raw !== values[param]) {
        const val = raw == null ? "\0" : String(raw);
        if (val.includes("|;")) {
          return resolver();
        }
        key += param + "=" + val + "|;";
      }
    }

    const { data } = area;
    let endpoint = data.get(key);
    if (endpoint === undefined) {
      if (data.size > this.capacity + 10) {
        let i = 0;
        for (const evicted of data.keys()) {
          data.delete(evicted);
          if (++i > 10) {
            break;
          }
        }
      }
      endpoint = resolver();
      data.set(key, endpoint);
    }
    return endpoint;
  }

  /**
   * @returns cache key or false if not cachable.
   */
  private hash(endpointParams: EndpointParams): string | false {
    let buffer = "";
    const { parameters } = this;
    if (parameters.length === 0) {
      return false;
    }
    for (const param of parameters) {
      const raw = endpointParams[param];
      const val = raw == null ? "\0" : String(raw);
      if (val.includes("|;")) {
        return false;
      }
      buffer += val + "|;";
    }
    return buffer;
  }
}
