// @vitest-environment happy-dom
import { flushPromises, mount } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, describe, expect, it, vi } from "vitest";
import { defineComponent, h } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";

import EquipmentCard from "../components/equipment-card.vue";
import MetricProgressCircular from "../components/metric-progress-circular.vue";
import { useOeeDashboard } from "../lib/hooks/useOeeDashboard";
import { I3xClient } from "../lib/i3x/client";
import { createDemoFetch, demoConfig } from "../lib/i3x/demo";
import { evaluateOee } from "../lib/oee/engine";
import { useConnectionStore } from "../stores/connection";



const stubs = {
  VCardTitle: { template: "<div><slot /></div>" },
  VCardText: { template: "<div><slot /></div>" },
  VChip: { template: "<span><slot /></span>" },
  VProgressCircular: { template: "<div><slot /></div>" },
};
const mounted: { unmount: () => void }[] = [];
afterEach(() => {
  mounted.splice(0).forEach((wrapper) => wrapper.unmount());
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("dashboard components", () => {
  it.each([ null, undefined, NaN, Infinity ])(
    "renders %s as unavailable rather than a healthy percentage",
    (value) => {
      const wrapper = mount(MetricProgressCircular, {
        props: { label: "OEE", value },
        global: { stubs },
      });
      mounted.push(wrapper);
      expect(wrapper.text()).toContain("Unavailable");
      expect(wrapper.text()).not.toContain("100%");
    },
  );
  it("reacts to changed metrics and encodes opaque machine IDs in links", async () => {
    const machine = demoConfig.machines[0];
    const result = evaluateOee(machine, new Map());
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: "/", component: { template: "<div />" } },
        {
          path: "/equipment/:equipmentID",
          name: "equipment-equipmentID",
          component: { template: "<div />" },
        },
      ],
    });
    const wrapper = mount(EquipmentCard, {
      props: { machine, result },
      global: {
        plugins: [ router ],
        stubs: {
          ...stubs,
          VCard: {
            props: [ "to" ],
            template: "<router-link :to=\"to\"><slot /></router-link>",
          },
        },
      },
    });
    mounted.push(wrapper);
    expect(wrapper.find("a").attributes("href")).toBe(
      "/equipment/demo%2Fmachine%201",
    );
    expect(wrapper.text()).toContain("incomplete");
    await wrapper.setProps({
      result: {
        ...result,
        status: "valid",
        issues: [],
        metrics: { availability: 80, performance: 90, quality: 95, oee: 68.4 },
      },
    });
    expect(wrapper.text()).toContain("68.4%");
    expect(wrapper.text()).toContain("80.0%");
    await wrapper.find("a").trigger("click");
    await flushPromises();
    expect(router.currentRoute.value.params.equipmentID).toBe(machine.id);
  });
});

describe("connection and page lifecycle", () => {
  it("loads real demo snapshots, reacts to live data, and cleans up its subscription", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const connection = useConnectionStore();
    await connection.openDemo();
    let state: ReturnType<typeof useOeeDashboard>;
    const wrapper = mount(
      defineComponent({
        setup() {
          state = useOeeDashboard();
          return () => h("div");
        },
      }),
      { global: { plugins: [ pinia ] } },
    );
    await flushPromises();
    expect(state!.equipment.value.map((item) => item.result.status)).toEqual([
      "valid",
      "incomplete",
      "stale",
    ]);
    expect(state!.transport.value).toBe("Live · i3X sync");
    wrapper.unmount();
    await flushPromises();
    connection.disconnect();
    expect(connection.connected).toBe(false);
  });
  it("persists mappings without persisting authentication", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const connection = useConnectionStore();
    const client = new I3xClient("https://fixture.example/v1", {
      fetch: createDemoFetch(),
      headers: { Authorization: "Bearer TEST_SECRET_DO_NOT_SAVE" },
    });
    connection.apply(
      {
        client,
        info: await client.serverInfo(),
        objects: await client.objects(),
        objectTypes: await client.objectTypes(),
      },
      demoConfig,
    );
    const saved = localStorage.getItem("oee.i3x.connection.v1")!;
    expect(saved).toContain("fixture.example");
    expect(saved).not.toContain("TEST_SECRET_DO_NOT_SAVE");
    expect(saved).not.toContain("Authorization");
    expect(connection.savedSettings().config?.machines).toHaveLength(3);
  });
  it("withholds cached values when a refresh fails", async () => {
    const pinia = createPinia();
    setActivePinia(pinia);
    const connection = useConnectionStore();
    const wire = createDemoFetch();
    let failing = false;
    const client = new I3xClient("https://fixture.example/v1", {
      fetch: async (url, init) => {
        if(failing && url.endsWith("/objects/value"))
          throw new Error("offline");
        return wire(url, init);
      },
    });
    connection.apply(
      {
        client,
        info: await client.serverInfo(),
        objects: await client.objects(),
        objectTypes: await client.objectTypes(),
      },
      demoConfig,
      true,
    );
    let state: ReturnType<typeof useOeeDashboard>;
    const wrapper = mount(
      defineComponent({
        setup() {
          state = useOeeDashboard();
          return () => h("div");
        },
      }),
      { global: { plugins: [ pinia ] } },
    );
    mounted.push(wrapper);
    await flushPromises();
    expect(state!.equipment.value[0].result.metrics.oee).not.toBeNull();
    failing = true;
    await state!.refresh();
    expect(state!.error.value).toContain("Could not reach");
    expect(state!.equipment.value[0].result.metrics.oee).toBeNull();
  });
});
