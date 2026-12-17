<script setup lang="ts">
import { ZodError } from "zod";

import { isInsecureEndpoint } from "~/lib/i3x/client";
import { demoConfig } from "~/lib/i3x/demo";
import { useConnectionStore } from "~/stores/connection";



definePageMeta({ title: "i3X connection" });
const connection = useConnectionStore();
const endpoint = ref("");
const auth = ref("bearer");
const headerName = ref("X-API-Key");
const credential = ref("");
const mapping = ref(
  JSON.stringify({ version: 1, machines: [ demoConfig.machines[0] ] }, null, 2),
);
const loading = ref(false);
const insecure = computed(() => {
  try {
    return isInsecureEndpoint(endpoint.value.trim());
  } catch{
    return false;
  }
});
const error = ref("");
const search = ref("");
const discovery = shallowRef<Awaited<ReturnType<typeof connection.discover>>>();
const selectedType = ref("");
const selectedSchema = computed(
  () =>
    discovery.value?.objectTypes.find(
      (type) => type.elementId === selectedType.value,
    )?.schema,
);
const objectRows = computed(
  () =>
    discovery.value?.objects.filter((object) =>
      `${object.elementId} ${object.displayName} ${object.typeElementId}`
        .toLowerCase()
        .includes(search.value.toLowerCase())) ?? [],
);
watch([ endpoint, auth, headerName, credential ], () => {
  discovery.value = undefined;
  error.value = "";
});
onMounted(() => {
  const saved = connection.savedSettings();
  endpoint.value = connection.demo
    ? saved.endpoint
    : connection.endpoint || saved.endpoint;
  const config = connection.demo
    ? saved.config
    : connection.config || saved.config;
  if(config) mapping.value = JSON.stringify(config, null, 2);
});
function message(err: unknown) {
  return err instanceof ZodError
    ? err.issues
      .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
      .join("; ")
    : err instanceof Error
      ? err.message
      : "Connection failed";
}
async function discover() {
  loading.value = true;
  error.value = "";
  discovery.value = undefined;
  try {
    const headers: Record<string, string> = {};
    if(auth.value !== "none" && !credential.value.trim())
      throw new Error("Enter a credential or choose anonymous access.");
    if(auth.value !== "none" && insecure.value)
      throw new Error(
        "Credentials are only sent over HTTPS. Use an https:// URL or choose anonymous access.",
      );
    if(auth.value === "bearer")
      headers.Authorization = `Bearer ${credential.value.trim()}`;
    if(auth.value === "apiKey") {
      if(
        !/^[A-Za-z][A-Za-z0-9-]*$/.test(headerName.value)
        || /^(content-type|accept|host|cookie|origin|referer)$/i.test(
          headerName.value,
        )
      )
        throw new Error("Choose a valid API-key header name.");
      headers[headerName.value] = credential.value.trim();
    }
    discovery.value = await connection.discover(endpoint.value.trim(), headers);
  } catch(err) {
    error.value = message(err);
  } finally {
    loading.value = false;
  }
}
function apply() {
  if(!discovery.value) return;
  try {
    connection.apply(discovery.value, JSON.parse(mapping.value));
    credential.value = "";
    navigateTo("/");
  } catch(err) {
    error.value = message(err);
  }
}
async function demo() {
  loading.value = true;
  error.value = "";
  try {
    await connection.openDemo();
    credential.value = "";
    navigateTo("/");
  } catch(err) {
    error.value = message(err);
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <v-container style="max-width: 1200px">
    <div class="page-heading">
      <div>
        <h1 class="text-h4 mb-2">Connect your equipment</h1>
        <p>
          Read manufacturing data through i3X 1.0 and calculate OEE using
          explicit machine mappings.
        </p>
      </div>
      <v-btn variant="tonal" :loading="loading" @click="demo"
      >Explore demo</v-btn
      >
    </div>
    <v-alert v-if="error" type="error" class="mb-4" role="alert">{{
      error
    }}</v-alert>
    <v-row>
      <v-col cols="12" md="5">
        <v-card>
          <v-card-title>1. Discover an i3X server</v-card-title>
          <v-card-text>
            <v-form @submit.prevent="discover">
              <v-text-field
                v-model="endpoint"
                label="API base URL"
                placeholder="https://your-server.example/v1 or http://historian:4511/i3x/v1"
                hint="Include the server's API version path."
                persistent-hint
                class="mb-3"
              />
              <v-alert
                v-if="insecure"
                type="warning"
                variant="tonal"
                density="compact"
                class="mb-3"
              >
                Plain HTTP: data travels unencrypted. Fine on a trusted plant
                network for anonymous access; credentials require HTTPS.
              </v-alert>
              <v-select
                v-model="auth"
                label="Authentication"
                :items="[
                  { title: 'Bearer token', value: 'bearer' },
                  { title: 'API key', value: 'apiKey' },
                  { title: 'Anonymous', value: 'none' },
                ]"
              />
              <v-text-field
                v-if="auth === 'apiKey'"
                v-model="headerName"
                label="API-key header"
              />
              <v-text-field
                v-if="auth !== 'none'"
                v-model="credential"
                label="Credential"
                type="password"
                autocomplete="off"
                hint="Held in memory for this session. Re-enter after a reload."
                persistent-hint
                class="mb-3"
              />
              <v-btn type="submit" :loading="loading" color="primary" block
              >Discover server</v-btn
              >
            </v-form>
            <p class="mt-4 text-body-2">
              The server must allow browser access from this app's origin
              (CORS). Authentication is provided by your platform.
            </p>
          </v-card-text>
        </v-card>
      </v-col>
      <v-col cols="12" md="7">
        <v-card>
          <v-card-title>2. Map your OEE inputs</v-card-title>
          <v-card-text>
            <p class="mb-3">
              Bind each input to an object ID and a JSON Pointer into its value.
              Use an empty pointer for a scalar object. The example IDs must be
              replaced with your server's objects.
            </p>
            <v-textarea
              v-model="mapping"
              label="Machine mappings (JSON)"
              rows="15"
              spellcheck="false"
              class="mono"
            />
            <p class="text-body-2 mb-3">
              Calculated mode requires elapsed planned time, run time, counts,
              ideal cycle time, and reporting-period boundaries. Durations use
              seconds. Precomputed mode reads all four metrics from the server.
            </p>
            <v-btn
              :disabled="!discovery || loading"
              color="primary"
              block
              @click="apply"
            >Open dashboard</v-btn
            >
          </v-card-text>
        </v-card>
      </v-col>
    </v-row>
    <v-card v-if="discovery" class="mt-4">
      <v-card-title
      >{{ discovery.info.serverName || "i3X server" }} ·
        {{ discovery.objects.length }} objects</v-card-title
      >
      <v-card-text>
        <template v-if="discovery.info.reported">
          <v-chip class="mr-2">i3X {{ discovery.info.specVersion }}</v-chip>
          <v-chip>{{
            discovery.info.capabilities.query.history
              ? "History available"
              : "Current values only"
          }}</v-chip>
        </template>
        <template v-else>
          <v-chip class="mr-2">Version not reported</v-chip>
          <v-alert type="info" variant="tonal" density="compact" class="mt-3">
            This server has no /info endpoint, so its i3X version and
            capabilities are unknown. The dashboard will try history and fall
            back to polling every 15 seconds for live values.
          </v-alert>
        </template>
        <v-text-field
          v-model="search"
          class="mt-4"
          label="Search discovered objects"
          prepend-inner-icon="mdi-magnify"
        />
        <v-table fixed-header height="280">
          <thead>
            <tr>
              <th>Name</th>
              <th>Object ID</th>
              <th>Type ID</th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="object in objectRows" :key="object.elementId">
              <td>{{ object.displayName }}</td>
              <td class="mono">{{ object.elementId }}</td>
              <td class="mono">{{ object.typeElementId }}</td>
            </tr>
          </tbody>
        </v-table>
        <v-select
          v-model="selectedType"
          class="mt-4"
          label="Inspect a type schema"
          :items="discovery.objectTypes"
          item-title="displayName"
          item-value="elementId"
        />
        <pre v-if="selectedSchema" class="mono">{{
          JSON.stringify(selectedSchema, null, 2)
        }}</pre>
      </v-card-text>
    </v-card>
  </v-container>
</template>
