<script setup lang="ts">
import { useOeeDashboard } from "~/lib/hooks";
import { metricKeys } from "~/lib/oee/config";



definePageMeta({ title: "Equipment details" });
const route = useRoute();
const {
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
} = useOeeDashboard(route.params.equipmentID as string);
const item = computed(() => equipment.value[0]);
const series = computed(() =>
  metricKeys.map((key) => ({
    name: key === "oee" ? "OEE" : key[0].toUpperCase() + key.slice(1),
    data:
      history.value?.points.map((point) => ({
        x: point.timestamp,
        y: point.metrics[key],
      })) ?? [],
  })));
function display(value: unknown) {
  if(value === null || value === undefined) return "Unavailable";
  return typeof value === "number"
    ? new Intl.NumberFormat("en", { maximumFractionDigits: 2 }).format(value)
    : String(value);
}
function time(value?: string) {
  if(!value) return "Unavailable";
  return new Date(value).toLocaleString("en-US", {
    timeZone: item.value?.machine.timeZone,
    timeZoneName: "short",
  });
}
</script>

<template>
  <v-container>
    <NuxtLink to="/" class="d-inline-block mb-4">← All equipment</NuxtLink>
    <v-progress-linear v-if="loading" indeterminate />
    <v-alert v-if="error" type="error" class="mb-4">{{ error }}</v-alert>
    <v-alert v-if="notice" type="warning" class="mb-4">{{ notice }}</v-alert>
    <v-alert v-if="readErrors.length" type="warning" class="mb-4">{{
      readErrors.join("; ")
    }}</v-alert>
    <v-alert v-if="!item && !loading" type="warning"
    >This machine is not present in the connection mappings.</v-alert
    >
    <template v-if="item">
      <div class="page-heading">
        <div>
          <h1 class="text-h4 mb-2">{{ item.machine.displayName }}</h1>
          <p>
            {{ item.machine.timeZone }} ·
            {{
              item.machine.mode === "calculated"
                ? "Calculated from period inputs"
                : "Reported by the source platform"
            }}
          </p>
        </div>
        <div class="d-flex ga-3 align-center">
          <v-chip>{{ transport }}</v-chip
          ><v-btn
            @click="
              refresh();
              refreshHistory();
            "
          >Refresh</v-btn
          >
        </div>
      </div>
      <v-alert
        v-if="item.result.issues.length"
        :type="item.result.status === 'invalid' ? 'error' : 'warning'"
        class="mb-4"
      >
        <p v-for="issue in item.result.issues" :key="issue">{{ issue }}</p>
      </v-alert>
      <v-row>
        <v-col v-for="key in metricKeys" :key="key" cols="6" md="3"
        ><v-card class="text-center py-5"
        ><MetricProgressCircular
          :label="
            key === 'oee' ? 'OEE' : key[0].toUpperCase() + key.slice(1)
          "
          :value="item.result.metrics[key]"
          :pending="loading" /></v-card
        ></v-col>
        <v-col cols="12">
          <v-card>
            <v-card-title>Production-day trend</v-card-title>
            <v-card-text>
              <v-progress-linear
                v-if="historyLoading && !history"
                indeterminate
              />
              <v-alert v-if="historyError" type="info">{{
                historyError
              }}</v-alert>
              <ApexchartTimeseries
                v-else-if="history?.points.length"
                :series="series"
                :xmin="history.window.start.getTime()"
                :xmax="now.getTime()"
                :time-zone="item.machine.timeZone"
              />
              <p v-else-if="!historyLoading">
                No historical samples are available for this production day.
              </p>
              <p class="text-caption mt-3">
                Machine local time. Invalid or missing inputs produce gaps;
                values are never backfilled from the latest snapshot.
              </p>
            </v-card-text>
          </v-card>
        </v-col>
        <v-col cols="12" md="5">
          <v-card
          ><v-card-title>Reporting period</v-card-title
          ><v-card-text>
            <p class="mb-2">
              Status: <strong>{{ item.result.status }}</strong>
            </p>
            <p class="mb-2">From: {{ time(item.result.periodStart) }}</p>
            <p class="mb-2">Through: {{ time(item.result.periodEnd) }}</p>
            <p>Oldest input: {{ time(item.result.timestamp) }}</p>
          </v-card-text></v-card
          >
        </v-col>
        <v-col cols="12" md="7">
          <v-card
          ><v-card-title>Calculation inputs</v-card-title
          ><v-card-text>
            <v-table
            ><thead>
               <tr>
                 <th>Input</th>
                 <th>Value</th>
               </tr>
             </thead>
              <tbody>
                <tr v-for="(value, key) in item.result.inputs" :key="key">
                  <td>{{ key }}</td>
                  <td class="mono">{{ display(value) }}</td>
                </tr>
              </tbody></v-table
            >
            <p class="text-caption mt-3">
              Durations: seconds. Counts: completed units. OEE = Availability
              × Performance × Quality.
            </p>
          </v-card-text></v-card
          >
        </v-col>
      </v-row>
    </template>
  </v-container>
</template>
