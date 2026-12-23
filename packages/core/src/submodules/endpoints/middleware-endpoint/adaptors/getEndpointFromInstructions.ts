import type {
  Endpoint,
  EndpointParameterInstructions,
  EndpointParameters,
  EndpointV2,
  HandlerExecutionContext,
} from "@smithy/types";

import type { EndpointCache } from "../../util-endpoints/cache/EndpointCache";
import type { EndpointResolvedConfig } from "../resolveEndpointConfig";
import { resolveParamsForS3 } from "../service-customizations";
import {
  CLIENT_PARAMS,
  type ClientParamsState,
  ENDPOINT_INPUT,
  type EndpointInput,
} from "../../util-endpoints/cache/clientParams";
import { createConfigValueProvider } from "./createConfigValueProvider";
import { toEndpointV1 } from "./toEndpointV1";

/**
 * @internal
 */
export type EndpointParameterInstructionsSupplier = Partial<{
  getEndpointParameterInstructions(): EndpointParameterInstructions;
}>;

/**
 * @internal
 */
export type GetEndpointFromConfig = (serviceId?: string) => Promise<string | undefined>;

/**
 * @internal
 */
export function bindGetEndpointFromInstructions(getEndpointFromConfig: GetEndpointFromConfig) {
  /**
   * This step in the endpoint resolution process is exposed as a function
   * to allow packages such as signers, lib-upload, etc. to get
   * the V2 Endpoint associated to an instance of some api operation command
   * without needing to send it or resolve its middleware stack.
   *
   * @internal
   * @param commandInput         - the input of the Command in question.
   * @param instructionsSupplier - this is typically a Command constructor. A static function supplying the
   *                               endpoint parameter instructions will exist for commands in services
   *                               having an endpoints ruleset trait.
   * @param clientConfig         - config of the service client.
   * @param context              - optional context.
   */
  const withConfiguredEndpoint = async <T extends EndpointParameters, Config extends object>(
    clientConfig: Partial<EndpointResolvedConfig<T>> & Config,
    context?: HandlerExecutionContext
  ): Promise<Partial<EndpointResolvedConfig<T>> & Config> => {
    if (clientConfig.isCustomEndpoint || clientConfig.ignoreConfiguredEndpointUrls) {
      return clientConfig;
    }
    const known = configuredEndpoints.get(clientConfig);
    if (known) {
      return known as typeof clientConfig;
    }

    let endpointFromConfig: string | undefined;
    // serviceConfiguredEndpoint is guaranteed by the config resolver, but standalone
    // callers may not provide it.
    if (clientConfig.serviceConfiguredEndpoint) {
      endpointFromConfig = await clientConfig.serviceConfiguredEndpoint();
    } else {
      endpointFromConfig = await getEndpointFromConfig(clientConfig.serviceId);
    }

    let resolved = clientConfig;
    if (endpointFromConfig) {
      resolved = {
        ...clientConfig,
        endpoint: () => Promise.resolve(toEndpointV1(endpointFromConfig!)),
        isCustomEndpoint: true,
      };
      context?.logger?.debug?.(`@smithy/core/endpoints - resolved endpoint from config: ${endpointFromConfig}`);
    }
    if (clientConfig.serviceConfiguredEndpoint) {
      configuredEndpoints.set(clientConfig, resolved);
    }
    return resolved;
  };

  return async <T extends EndpointParameters, CommandInput extends object, Config extends object>(
    commandInput: CommandInput,
    instructionsSupplier: EndpointParameterInstructionsSupplier,
    clientConfig: Partial<EndpointResolvedConfig<T>> & Config,
    context?: HandlerExecutionContext
  ): Promise<EndpointV2> => {
    const config = await withConfiguredEndpoint(clientConfig, context);

    if (typeof config.endpointProvider !== "function") {
      throw new Error("config.endpointProvider is not set.");
    }

    // The default endpoint provider exposes its cache, which lets repeated inputs skip parameter resolution.
    const cache: EndpointCache | undefined = (config.endpointProvider as { cache?: EndpointCache }).cache;
    const instructions = instructionsSupplier?.getEndpointParameterInstructions?.();
    let state: ClientState | undefined;
    let key: string | undefined;
    let endpoint: EndpointV2 | undefined;
    if (cache && instructions && Object.keys(instructions).length > 0) {
      let pending = getClientState(config, instructions);
      if (pending instanceof Promise) {
        pending = await pending;
      }
      state = pending;
      key = getInputKey(cache.getOperationParameters(state), state, commandInput);
      if (key !== undefined) {
        endpoint = cache.lookup(state, key);
      }
    }

    if (!endpoint) {
      const endpointParams = await resolveParams(commandInput, instructionsSupplier, config);
      endpoint = config.endpointProvider!(endpointParams as T, context);
    }

    // Merge headers from custom endpoint if present
    if (config.isCustomEndpoint && config.endpoint) {
      let headers = customEndpointHeaders.get(config);
      if (headers === undefined) {
        headers = (await config.endpoint())?.headers ?? null;
        customEndpointHeaders.set(config, headers);
      }
      if (headers) {
        endpoint.headers ??= {};
        for (const [name, value] of Object.entries(headers)) {
          endpoint.headers[name] = Array.isArray(value) ? value : [value];
        }
      }
    }

    return endpoint;
  };
}

/**
 * @internal
 */
export const resolveParams = async <T extends EndpointParameters, CommandInput, Config>(
  commandInput: CommandInput,
  instructionsSupplier: EndpointParameterInstructionsSupplier,
  clientConfig: Partial<EndpointResolvedConfig<T>> & Config
) => {
  const endpointParams: EndpointParameters = {};
  const instructions: EndpointParameterInstructions = instructionsSupplier?.getEndpointParameterInstructions?.() || {};

  if (Object.keys(instructions).length === 0) {
    Object.assign(endpointParams, clientConfig);
  } else {
    let state = getClientState(clientConfig, instructions);
    if (state instanceof Promise) {
      state = await state;
    }
    Object.assign(endpointParams, state.values);
    (endpointParams as any)[CLIENT_PARAMS] = state;

    for (const [name, instruction] of state.operationInstructions) {
      switch (instruction.type) {
        case "staticContextParams":
          endpointParams[name] = instruction.value;
          break;
        case "contextParams":
          endpointParams[name] = (commandInput as any)[instruction.name] as string | boolean;
          break;
        case "operationContextParams":
          endpointParams[name] = instruction.get(commandInput);
          break;
        case "clientContextParams":
        case "builtInParams":
          endpointParams[name] = await createConfigValueProvider<Config & Record<string, unknown>>(
            instruction.name,
            name,
            clientConfig,
            instruction.type !== "builtInParams"
          )();
          break;
        default:
          throw new Error("Unrecognized endpoint parameter instruction: " + JSON.stringify(instruction));
      }
    }
  }

  if (String(clientConfig.serviceId).toLowerCase() === "s3") {
    await resolveParamsForS3(endpointParams);
  }

  const cache: EndpointCache | undefined = (clientConfig.endpointProvider as { cache?: EndpointCache } | undefined)
    ?.cache;
  const state = (endpointParams as any)[CLIENT_PARAMS] as ClientState | undefined;
  if (cache && state) {
    const key = getInputKey(cache.getOperationParameters(state), state, commandInput);
    if (key !== undefined) {
      const input: EndpointInput = { params: endpointParams, cache, state, key, endpoint: cache.lookup(state, key) };
      (endpointParams as any)[ENDPOINT_INPUT] = input;
    }
  }

  return endpointParams;
};

/**
 * @internal
 */
export const mergeEndpointParameters = <T extends object>(
  target: T,
  endpointParameters: EndpointParameters
): T & EndpointParameters => {
  Object.assign(target, endpointParameters);
  const input = (endpointParameters as any)[ENDPOINT_INPUT] as EndpointInput | undefined;
  if (input?.params === endpointParameters) {
    input.params = target;
  }
  return target as T & EndpointParameters;
};

interface ClientState extends ClientParamsState {
  operationInstructions: [string, EndpointParameterInstructions[string]][];
  operationByName: Map<string, EndpointParameterInstructions[string]>;
  watchedOwners: Record<string, unknown>[];
  watchedKeys: string[];
  watchedValues: unknown[];
}

const configuredEndpoints = new WeakMap<object, object>();
const customEndpointHeaders = new WeakMap<object, Endpoint["headers"] | null>();
const clientStates = new WeakMap<object, WeakMap<object, ClientState | Promise<ClientState>>>();

/**
 * Client-level parameters are resolved once per client and command, operation-level ones on each request.
 *
 * CAUTION: client-level values are read from the config once. Changing the config after the first
 * request does not change the endpoint of that client.
 */
function getClientState(
  config: object,
  instructions: EndpointParameterInstructions
): ClientState | Promise<ClientState> {
  let byInstructions = clientStates.get(config);
  if (!byInstructions) {
    byInstructions = new WeakMap();
    clientStates.set(config, byInstructions);
  }
  let state = byInstructions.get(instructions);
  if (!state) {
    const pending = resolveClientState(config as Record<string, unknown>, instructions);
    state = pending;
    byInstructions.set(instructions, pending);
    const slot = byInstructions;
    pending.then(
      (resolved) => {
        slot.set(instructions, resolved);
      },
      () => {
        slot.delete(instructions);
      }
    );
    return state;
  }
  if (state instanceof Promise) {
    return state.then((resolved) =>
      isCurrent(resolved) ? resolved : resolveClientState(config as Record<string, unknown>, instructions)
    );
  }
  return isCurrent(state) ? state : resolveClientState(config as Record<string, unknown>, instructions);
}

/**
 * CAUTION: some middleware replaces a config entry for the duration of one request, such as the
 * S3 region redirect replacing the region provider. State read from the replaced entry is not reused.
 */
function isCurrent(state: ClientState): boolean {
  const { watchedOwners, watchedKeys, watchedValues } = state;
  for (let i = 0; i < watchedKeys.length; ++i) {
    if (watchedOwners[i][watchedKeys[i]] !== watchedValues[i]) {
      return false;
    }
  }
  return true;
}

async function resolveClientState(
  config: Record<string, unknown>,
  instructions: EndpointParameterInstructions
): Promise<ClientState> {
  const values: EndpointParameters = {};
  const operationInstructions: ClientState["operationInstructions"] = [];
  const watchedOwners: ClientState["watchedOwners"] = [];
  const watchedKeys: string[] = [];
  const watchedValues: unknown[] = [];
  const watch = (owner: Record<string, unknown> | undefined, key: string) => {
    if (!owner) {
      return;
    }
    for (let i = 0; i < watchedKeys.length; ++i) {
      if (watchedOwners[i] === owner && watchedKeys[i] === key) {
        return;
      }
    }
    watchedOwners.push(owner);
    watchedKeys.push(key);
    watchedValues.push(owner[key]);
  };
  watch(config, "clientContextParams");
  watch(config, "isCustomEndpoint");
  for (const [name, instruction] of Object.entries(instructions)) {
    if (
      (instruction.type === "clientContextParams" || instruction.type === "builtInParams") &&
      !isCredentialDerived(name, instruction.name)
    ) {
      watch(config, instruction.name);
      watch(config, name);
      watch(config.clientContextParams as Record<string, unknown> | undefined, instruction.name);
      values[name] = await createConfigValueProvider(
        instruction.name,
        name,
        config,
        instruction.type !== "builtInParams"
      )();
    } else {
      operationInstructions.push([name, instruction]);
    }
  }
  return {
    values,
    areaKey: JSON.stringify(Object.entries(values)),
    operationInstructions,
    operationByName: new Map(operationInstructions),
    watchedOwners,
    watchedKeys,
    watchedValues,
  };
}

function isCredentialDerived(paramName: string, configName: string): boolean {
  return (
    paramName === "AccountId" ||
    paramName === "CredentialScope" ||
    configName === "accountId" ||
    configName === "credentialScope"
  );
}

// Undefined when a value needs async resolution or contains the key delimiter.
function getInputKey(names: string[], state: ClientState, commandInput: unknown): string | undefined {
  let key = "";
  for (const name of names) {
    const instruction = state.operationByName.get(name);
    let raw: unknown;
    if (instruction) {
      switch (instruction.type) {
        case "staticContextParams":
          raw = instruction.value;
          break;
        case "contextParams":
          raw = (commandInput as any)[instruction.name];
          break;
        case "operationContextParams":
          raw = instruction.get(commandInput);
          break;
        default:
          return undefined;
      }
    }
    const val = raw == null ? "\0" : String(raw);
    if (val.includes("|;")) {
      return undefined;
    }
    key += val + "|;";
  }
  return key;
}
