/**
 * Test helper: turn the URL a service passed to requestJira / requestConfluence into its path,
 * and fail the way Forge does when the URL is a plain string.
 *
 * Forge refuses any product request whose URL was not built with the `route` tag from
 * @forge/api ("You must create your route using the 'route' export"). The fakes used to accept
 * plain strings, which hid exactly that bug until a live run. `route` returns an object whose
 * `value` is the encoded path; String() on it gives "[object Object]", so tests read `value`.
 * @param {unknown} url What the service passed as the request URL.
 * @returns {string} The encoded path, for example "/rest/api/3/search/jql?jql=...".
 */
export function routePath(url) {
  if (typeof url === 'string' || !url || typeof url.value !== 'string') {
    throw new Error("You must create your route using the 'route' export from '@forge/api'.");
  }
  return url.value;
}
