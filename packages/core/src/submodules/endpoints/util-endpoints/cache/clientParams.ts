import type { EndpointParameters, EndpointV2 } from "@smithy/types";

/**
 * Symbol.for lets duplicate copies of this package agree on the key.
 *
 * @internal
 */
export const CLIENT_PARAMS: unique symbol = Symbol.for("@smithy/core/endpoints/clientParams") as any;

/**
 * @internal
 */
export interface ClientParamsState {
  values: EndpointParameters;
  /**
   * Clients with equal values share a cache area.
   */
  areaKey: string;
}

/**
 * @internal
 */
export const ENDPOINT_INPUT: unique symbol = Symbol.for("@smithy/core/endpoints/endpointInput") as any;

/**
 * @internal
 */
export interface EndpointInput {
  /**
   * CAUTION: a copy of the parameters, which may have been changed, does not match.
   */
  params: object;
  cache: object;
  state: ClientParamsState;
  key: string;
  endpoint?: EndpointV2;
}
