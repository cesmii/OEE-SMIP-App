<script setup lang="ts">
import { useOeeDashboard } from "~/lib/hooks";
import { useConnectionStore } from "~/stores/connection";



definePageMeta({ title: "Equipment dashboard" });
const connection = useConnectionStore();
const { equipment, loading, error, notice, readErrors, transport, refresh }
  = useOeeDashboard();
</script>

<template>
  <v-container>
    <div class="page-heading">
      <div>
        <h1 class="text-h4 mb-2">Equipment dashboard</h1>
        <p>{{ connection.info?.serverName }}</p>
      </div>
      <div class="d-flex align-center ga-3">
        <v-chip>{{ transport }}</v-chip
        ><v-btn :loading="loading" prepend-icon="mdi-refresh" @click="refresh"
        >Refresh</v-btn
        >
      </div>
    </div>
    <v-alert v-if="connection.demo" type="info" variant="tonal" class="mb-4"
    >Demonstration: one healthy machine, one with missing quality data, and
      one with stale source data.</v-alert
    >
    <v-alert v-if="error" type="error" class="mb-4" role="alert">{{
      error
    }}</v-alert>
    <v-alert v-if="notice" type="warning" class="mb-4">{{ notice }}</v-alert>
    <v-alert v-if="readErrors.length" type="warning" class="mb-4">{{
      readErrors.join("; ")
    }}</v-alert>
    <v-progress-linear
      v-if="loading"
      indeterminate
      aria-label="Loading equipment"
    />
    <v-row v-else>
      <v-col
        v-for="item in equipment"
        :key="item.machine.id"
        cols="12"
        md="6"
        xl="4"
      >
        <EquipmentCard :machine="item.machine" :result="item.result" />
      </v-col>
    </v-row>
  </v-container>
</template>
