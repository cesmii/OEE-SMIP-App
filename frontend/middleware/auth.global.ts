import { useConnectionStore } from "~/stores/connection";



export default defineNuxtRouteMiddleware((to) => {
  if(to.path !== "/login" && !useConnectionStore().connected) return navigateTo("/login");
});
