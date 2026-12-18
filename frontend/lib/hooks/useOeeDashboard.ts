import { computed, onMounted, onScopeDispose, ref, shallowRef } from "vue";

import { useConnectionStore } from "../../stores/connection";
import { I3xError, ValueSubscription } from "../i3x/client";
import type { VQT } from "../i3x/types";
import { sourceIds } from "../oee/config";
import type { OeeResult } from "../oee/engine";
import { evaluateOee } from "../oee/engine";
import { OeeService } from "../oee/service";
import { reportingWindow } from "../oee/time";



export function useOeeDashboard(machineId?: string) {
  const connection = useConnectionStore();
  const values = shallowRef(new Map<string, VQT>());
  const loading = ref(true);
  const error = ref("");
  const notice = ref("");
  const readErrors = ref<string[]>([]);
  const now = ref(new Date());
  const transport = ref("Connecting");
  const history = shallowRef<Awaited<ReturnType<OeeService["history"]>>>();
  const historyError = ref("");
  const historyLoading = ref(false);
  const machines = computed(
    () =>
      connection.config?.machines.filter(
        (machine) => !machineId || machine.id === machineId,
      ) ?? [],
  );
  // Signals-mode machines are calculated from history on each full refresh.
  const signalResults = shallowRef(new Map<string, OeeResult>());
  const pendingSignals = (): OeeResult => ({
    metrics: { availability: null, performance: null, quality: null, oee: null },
    status: "incomplete",
    issues: [ "Reading signal history" ],
    inputs: {},
  });
  const equipment = computed(() =>
    machines.value.map((machine) => ({
      machine,
      result:
        machine.mode === "signals"
          ? signalResults.value.get(machine.id) ?? pendingSignals()
          : evaluateOee(machine, values.value, now.value),
    })));
  let disposed = false;
  let busy = false;
  let historyBusy = false;
  let refreshTimer: ReturnType<typeof setTimeout> | undefined;
  let clockTimer: ReturnType<typeof setInterval> | undefined;
  let subscription: ValueSubscription | undefined;
  let lastFullRead = 0;
  let lastHistoryRead = 0;
  let service: OeeService;

  async function refresh() {
    if(!service || busy || disposed) return;
    busy = true;
    try {
      const snapshot = await service.current(machines.value);
      if(disposed) return;
      values.value = snapshot.values;
      readErrors.value = snapshot.errors;
      await refreshSignals();
      if(disposed) return;
      error.value = "";
      now.value = new Date();
      lastFullRead = Date.now();
    } catch(err) {
      if(!disposed) {
        values.value = new Map();
        error.value
          = err instanceof Error ? err.message : "Could not refresh equipment";
      }
    } finally {
      busy = false;
      loading.value = false;
    }
  }

  async function refreshSignals() {
    const signalMachines = machines.value.filter((machine) => machine.mode === "signals");
    if(!signalMachines.length) return;
    const at = new Date();
    const next = new Map<string, OeeResult>();
    await Promise.all(
      signalMachines.map(async (machine) => {
        if(!connection.info?.capabilities.query.history) {
          next.set(machine.id, {
            ...pendingSignals(),
            issues: [ "Signals mode needs a server that keeps history" ],
          });
          return;
        }
        const day = reportingWindow(at, machine.timeZone, machine.dayStart);
        try {
          next.set(
            machine.id,
            await service.signalWindow(machine, { start: day.start.getTime(), end: at.getTime() }),
          );
        } catch(err) {
          next.set(machine.id, {
            ...pendingSignals(),
            issues: [ err instanceof Error ? err.message : "Could not read signal history" ],
          });
        }
      }),
    );
    signalResults.value = next;
  }

  async function refreshHistory() {
    if(!service || !machineId || disposed || historyBusy) return;
    if(!connection.info?.capabilities.query.history) {
      historyError.value = "This server does not retain history.";
      return;
    }
    const machine = machines.value[0];
    if(!machine) return;
    if(machine.mode === "signals") {
      historyError.value = "The trend chart for signals-mode machines is not built yet.";
      return;
    }
    historyBusy = true;
    historyLoading.value = true;
    try {
      const data = await service.history(machine);
      if(!disposed) {
        history.value = data;
        historyError.value = "";
        lastHistoryRead = Date.now();
      }
    } catch(err) {
      if(!disposed) {
        history.value = undefined;
        historyError.value
          = err instanceof Error ? err.message : "Could not retrieve history";
      }
    } finally {
      historyBusy = false;
      historyLoading.value = false;
    }
  }

  async function tick() {
    if(disposed) return;
    if(subscription) {
      try {
        await subscription.read(async (updates, gap) => {
          if(disposed) return;
          if(gap) {
            notice.value
              = "The update queue lost data. Current values have been re-read; check history for gaps.";
            await refresh();
            await refreshHistory();
            return;
          }
          const next = new Map(values.value);
          for(const update of updates) {
            const previous = next.get(update.elementId);
            if(
              !previous
              || Date.parse(previous.timestamp) <= Date.parse(update.timestamp)
            )
              next.set(update.elementId, update);
          }
          values.value = next;
          now.value = new Date();
        });
        transport.value = "Live · i3X sync";
      } catch(err) {
        if(disposed) return;
        if(err instanceof I3xError && err.status === 404) {
          await subscription.close();
          try {
            await subscription.open();
          } catch{
            subscription = undefined;
          }
        } else {
          await subscription.close();
          subscription = undefined;
        }
        transport.value = "Polling · 15 seconds";
        notice.value
          = "Live subscription interrupted. Reading current values while reconnecting.";
        await refresh();
      }
    }
    if(Date.now() - lastFullRead >= (subscription ? 30000 : 15000))
      await refresh();
    if(machineId && Date.now() - lastHistoryRead >= 60000)
      await refreshHistory();
    if(!disposed)
      refreshTimer = setTimeout(
        () => {
          void tick();
        },
        subscription ? 5000 : 15000,
      );
  }

  onMounted(async () => {
    if(!connection.client || machines.value.length === 0) {
      loading.value = false;
      return;
    }
    service = new OeeService(connection.client);
    clockTimer = setInterval(() => {
      now.value = new Date();
    }, 1000);
    await refresh();
    if(disposed) return;
    subscription = new ValueSubscription(
      connection.client,
      sourceIds(machines.value),
    );
    try {
      await subscription.open();
      if(disposed) {
        await subscription.close();
        return;
      }
      transport.value = "Live · i3X sync";
    } catch{
      subscription = undefined;
      transport.value = "Polling · 15 seconds";
      notice.value
        = "Subscriptions are unavailable. Current values refresh every 15 seconds.";
    }
    if(disposed) return;
    await refreshHistory();
    if(!disposed) void tick();
  });

  onScopeDispose(() => {
    disposed = true;
    if(refreshTimer) clearTimeout(refreshTimer);
    if(clockTimer) clearInterval(clockTimer);
    void subscription?.close();
  });
  return {
    equipment,
    loading,
    error,
    notice,
    readErrors,
    transport,
    now,
    history,
    historyError,
    historyLoading,
    refresh,
    refreshHistory,
  };
}
