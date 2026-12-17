import {
  defineEventHandler,
  getRequestURL,
  proxyRequest,
  setResponseStatus,
} from "h3";



/**
 * Same-origin forwarder for i3X servers whose CORS handling blocks browsers.
 *
 * Timebase 2.0 answers the CORS preflight of authenticated i3X routes with
 * 401 and no Access-Control headers, so a browser on another origin cannot
 * call them. When I3X_PROXY_TARGET is set (e.g. https://localhost:4512/i3x/v1),
 * the app can use <this app>/i3x-proxy as its API base URL instead. The
 * browser then only talks to this origin; the bearer token is forwarded as-is.
 * Requests go only to the configured target, never to a caller-supplied host.
 */
function failure(status: number, title: string, detail: string) {
  return { success: false, responseDetail: { title, status, detail } };
}

export default defineEventHandler(async (event) => {
  const target = process.env.I3X_PROXY_TARGET?.replace(/\/+$/, "");
  if(!target) {
    setResponseStatus(event, 404);

    return failure(
      404,
      "Not Found",
      "The i3X proxy is not configured. Start the app with I3X_PROXY_TARGET set to the server's API base URL.",
    );
  }
  const url = getRequestURL(event);
  const rest = url.pathname.replace(/^\/i3x-proxy/, "");
  try {
    return await proxyRequest(event, `${target}${rest}${url.search}`);
  } catch{
    setResponseStatus(event, 502);

    return failure(
      502,
      "Bad Gateway",
      `The app's server could not reach ${target}. If it uses HTTPS with a private certificate authority (such as Timebase Pulse), start the app with NODE_EXTRA_CA_CERTS pointing at that CA's certificate file.`,
    );
  }
});
