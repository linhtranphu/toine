// Pure. Safe text for reports: a ZcaApiError message can carry request context including cookies, so it is never included.
export function describeError(e) {
  if (!(e instanceof Error)) return "lỗi không xác định";
  if (e.name === "ZcaApiError") return e.code == null ? "ZcaApiError" : `ZcaApiError (code ${e.code})`;
  return `${e.name}: ${String(e.message).slice(0, 200)}`;
}
