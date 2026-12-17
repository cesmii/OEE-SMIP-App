<script setup lang="ts">
import { useTheme } from "vuetify";

import { useConnectionStore } from "~/stores/connection";



const connection = useConnectionStore();
const theme = useTheme();
function disconnect() {
  connection.disconnect();
  navigateTo("/login");
}
</script>

<template>
  <v-app>
    <v-app-bar>
      <v-app-bar-title><NuxtLink to="/" class="app-title">CESMII · i3X OEE</NuxtLink></v-app-bar-title>
      <v-chip v-if="connection.demo" color="info" class="mr-2">Demo data</v-chip>
      <v-btn icon="mdi-theme-light-dark" aria-label="Toggle color theme" @click="theme.global.name.value = theme.global.current.value.dark ? 'light' : 'dark'" />
      <v-btn to="/login" prepend-icon="mdi-connection">Connection</v-btn>
      <v-btn v-if="connection.connected" aria-label="Disconnect" icon="mdi-logout" @click="disconnect" />
    </v-app-bar>
    <v-main><slot /></v-main>
  </v-app>
</template>

<style>
.app-title { color: inherit; text-decoration: none; }
.page-heading { display: flex; justify-content: space-between; align-items: center; gap: 16px; flex-wrap: wrap; margin-bottom: 24px; }
.mono { font-family: monospace; overflow-wrap: anywhere; }
</style>
