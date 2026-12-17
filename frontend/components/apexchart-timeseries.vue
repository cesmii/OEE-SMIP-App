<script setup lang="ts">
import type { ApexOptions } from "apexcharts";
import { useTheme } from "vuetify";



const props = defineProps<{ series: { name: string; data: { x: number; y: number | null }[] }[]; xmin: number; xmax: number; timeZone: string }>();
const theme = useTheme();
const options = computed<ApexOptions>(() => ({
  chart: { type: "line", height: 340, background: "transparent", zoom: { enabled: true, type: "x" }, animations: { enabled: false } },
  theme: { mode: theme.global.current.value.dark ? "dark" : "light" },
  colors: [ "#ab7df6", "#48b5c8", "#7391f7", "#5abd70" ],
  dataLabels: { enabled: false },
  markers: { size: 0 },
  stroke: { width: 2, curve: "straight" },
  xaxis: { type: "datetime", min: props.xmin, max: props.xmax, labels: { formatter: (_value, timestamp) => timestamp === undefined ? "" : new Date(timestamp).toLocaleTimeString("en-US", { timeZone: props.timeZone, hour: "2-digit", minute: "2-digit", hour12: false }) } },
  yaxis: { min: 0, max: 100, labels: { formatter: (value) => `${value.toFixed(0)}%` } },
  tooltip: { x: { formatter: (value) => new Date(value).toLocaleString("en-US", { timeZone: props.timeZone, timeZoneName: "short" }) } },
  noData: { text: "No valid historical values" },
}));
</script>

<template><ClientOnly><apexchart type="line" height="340" :series="series" :options="options" /></ClientOnly></template>
