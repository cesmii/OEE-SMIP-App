import { defineStore } from "pinia";
import { computed, markRaw, ref, shallowRef } from "vue";

import { I3xClient, normalizeEndpoint } from "../lib/i3x/client";
import { createDemoFetch, demoConfig } from "../lib/i3x/demo";
import type { I3xObject, I3xObjectType, ServerInfo } from "../lib/i3x/types";
import type { OeeConfig } from "../lib/oee/config";
import { configSchema, sourceIds } from "../lib/oee/config";



const STORAGE_KEY = "oee.i3x.connection.v1";
export const useConnectionStore = defineStore("connection", () => {
  const client = shallowRef<I3xClient>();
  const info = ref<ServerInfo>();
  const objects = ref<I3xObject[]>([]);
  const objectTypes = ref<I3xObjectType[]>([]);
  const config = ref<OeeConfig>();
  const endpoint = ref("");
  const demo = ref(false);
  const connected = computed(() => !!client.value && !!config.value);

  async function discover(url: string, headers: Record<string, string> = {}) {
    const next = new I3xClient(url, { headers });
    const serverInfo = await next.serverInfo();
    const [ serverObjects, serverTypes ] = await Promise.all([
      next.objects(),
      next.objectTypes(),
      next.namespaces(),
    ]);

    return {
      client: next,
      info: serverInfo,
      objects: serverObjects,
      objectTypes: serverTypes,
    };
  }

  function apply(
    discovery: Awaited<ReturnType<typeof discover>>,
    mapping: unknown,
    isDemo = false,
  ) {
    const validated = configSchema.parse(mapping);
    const knownIds = new Set(
      discovery.objects.map((object) => object.elementId),
    );
    const unknown = sourceIds(validated.machines).filter(
      (id) => !knownIds.has(id),
    );
    if(unknown.length)
      throw new Error(
        `Bindings refer to undiscovered objects: ${unknown.join(", ")}`,
      );
    client.value = markRaw(discovery.client);
    info.value = discovery.info;
    objects.value = discovery.objects;
    objectTypes.value = discovery.objectTypes;
    config.value = validated;
    endpoint.value = discovery.client.endpoint;
    demo.value = isDemo;
    // Only endpoint and mappings persist; credentials remain in memory.
    if(!isDemo) {
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify({ endpoint: endpoint.value, config: validated }));
      } catch{
        // Storage restrictions must not prevent an in-memory connection.
      }
    }
  }

  async function openDemo() {
    const next = new I3xClient("https://demo.invalid/v1", {
      fetch: createDemoFetch(),
    });
    const [ serverInfo, serverObjects, serverTypes ] = await Promise.all([
      next.serverInfo(),
      next.objects(),
      next.objectTypes(),
    ]);
    apply(
      {
        client: next,
        info: serverInfo,
        objects: serverObjects,
        objectTypes: serverTypes,
      },
      demoConfig,
      true,
    );
  }

  function savedSettings(): { endpoint: string; config?: OeeConfig } {
    try {
      const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");

      return {
        endpoint: normalizeEndpoint(saved.endpoint),
        config: configSchema.parse(saved.config),
      };
    } catch{
      return { endpoint: "" };
    }
  }

  function disconnect() {
    client.value = undefined;
    info.value = undefined;
    objects.value = [];
    objectTypes.value = [];
    config.value = undefined;
    endpoint.value = "";
    demo.value = false;
  }
  return {
    client,
    info,
    objects,
    objectTypes,
    config,
    endpoint,
    demo,
    connected,
    discover,
    apply,
    openDemo,
    savedSettings,
    disconnect,
  };
});
