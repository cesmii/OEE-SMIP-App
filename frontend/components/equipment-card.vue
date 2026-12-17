<script setup lang="ts">
import { computed } from "vue";

import MetricProgressCircular from "./metric-progress-circular.vue";
import type { MachineConfig } from "~/lib/oee/config";
import type { OeeResult } from "~/lib/oee/engine";



const props = defineProps<{ machine: MachineConfig; result: OeeResult }>();
const metrics = computed(() => [
  { label: "Availability", value: props.result.metrics.availability },
  { label: "Performance", value: props.result.metrics.performance },
  { label: "Quality", value: props.result.metrics.quality },
]);
</script>

<template>
  <v-card border="md" :to="{ name: 'equipment-equipmentID', params: { equipmentID: machine.id } }" class="h-100">
    <v-card-title class="d-flex justify-space-between align-center ga-2">
      {{ machine.displayName }}
      <v-chip :color="result.status === 'valid' ? 'success' : result.status === 'invalid' ? 'error' : 'warn'" size="small">{{ result.status }}</v-chip>
    </v-card-title>
    <v-card-text>
      <div class="d-flex align-center justify-space-around ga-4 mb-4">
        <MetricProgressCircular label="OEE" :value="result.metrics.oee" />
        <div><div v-for="metric in metrics" :key="metric.label" class="mb-3"><span>{{ metric.label }}</span><strong class="d-block text-h6">{{ metric.value === null ? 'Unavailable' : `${metric.value.toFixed(1)}%` }}</strong></div></div>
      </div>
      <p class="text-caption">{{ machine.timeZone }} · production day starts {{ machine.dayStart }}</p>
      <p class="mt-2">{{ result.issues[0] || 'All required inputs are valid.' }}</p>
    </v-card-text>
  </v-card>
</template>
