import { I3xClient } from "../lib/i3x/client";



const endpoint = process.env.I3X_ENDPOINT;
if(!endpoint)
  throw new Error(
    "Set I3X_ENDPOINT to the server API base URL, including /v1.",
  );
const token = process.env.I3X_TOKEN;
const client = new I3xClient(endpoint, {
  headers: token ? { Authorization: `Bearer ${token}` } : {},
});
const info = await client.serverInfo();
const [ namespaces, types, objects ] = await Promise.all([
  client.namespaces(),
  client.objectTypes(),
  client.objects(),
]);
console.log(
  JSON.stringify({
    specVersion: info.specVersion ?? "not reported (no /info)",
    capabilities: info.capabilities,
    namespaces: namespaces.length,
    types: types.length,
    objects: objects.length,
  }),
);
const first = objects.find((object) => !object.isComposition);
if(first) {
  const response = await client.values([ first.elementId ]);
  if(response.partial || response.items[0].error)
    throw new Error(response.items[0].error ?? "Snapshot was truncated");
  console.log(
    JSON.stringify({ sampleQuality: response.items[0].value?.quality }),
  );
}
