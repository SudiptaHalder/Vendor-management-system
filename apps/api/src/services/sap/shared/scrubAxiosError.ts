/**
 * A failed axios call carries the request config (basic-auth username and
 * password) and the raw request, whose redirect URL embeds them as
 * "https://USER:PASSWORD@host/...". Code that logs the whole error with
 * console.error(error) was writing SAP credentials into the server log.
 * Strip those parts before the error leaves the SAP client; status, message
 * and the response body (SAP's error details) are kept.
 */
export function scrubAxiosError<T>(error: T): T {
  const e = error as any;
  if (!e || typeof e !== 'object') return error;

  const scrubConfig = (config: any) => {
    if (!config) return;
    delete config.auth;
    if (config.headers) {
      delete config.headers.Authorization;
      delete config.headers.authorization;
    }
  };

  scrubConfig(e.config);
  if (e.response) {
    scrubConfig(e.response.config);
    e.response.request = undefined;
  }
  e.request = undefined;
  return error;
}
