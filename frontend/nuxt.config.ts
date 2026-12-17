import vuetify, { transformAssetUrls } from "vite-plugin-vuetify";



const DESCRIPTION = "Portable OEE dashboard for i3X 1.0 manufacturing information platforms.";
const THEME_COLOR = "#212121";
const BACKGROUND_COLOR = "#000000";

// https://nuxt.com/docs/api/configuration/nuxt-config
export default defineNuxtConfig({
  ssr: false,
  devtools: { enabled: true },
  build: {
    transpile: [ "vuetify" ],
  },
  app: {
    head: {
      charset: "utf-8",
      viewport: "width=device-width, initial-scale=1",
      title: "CESMII i3X OEE Dashboard",
      meta: [
        { name: "description", content: DESCRIPTION },
        { name: "theme-color", content: THEME_COLOR },
      ],
      link: [
        { rel: "icon", href: "/favicon.ico", sizes: "48x48" },
        { rel: "apple-touch-icon", href: "/icon-180-bg-black.png" },
      ],
    },
  },
  modules: [
    (_options, nuxt) => {
      nuxt.hooks.hook("vite:extendConfig", (config) => {
        config.plugins!.push(vuetify({ autoImport: true }));
      });
    },
    "@nuxt/eslint",
    "@vite-pwa/nuxt",
  ],
  pwa: {
    registerType: "autoUpdate",
    devOptions: {
      enabled: false,
    },
    manifest: {
      name: "CESMII i3X OEE Dashboard",
      short_name: "OEEApp",
      description: DESCRIPTION,
      theme_color: THEME_COLOR,
      background_color: BACKGROUND_COLOR,

      icons: [
        { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
        { src: "/icon-512-bg-black.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
        { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icon-64.png", sizes: "64x64", type: "image/png" },
      ],
    },
  },
  routeRules: {
    "/": { ssr: false },
  },
  eslint: {
    config: {
      stylistic: true,
    },
  },
  vite: {
    vue: {
      template: {
        transformAssetUrls,
      },
    },
  },
});
