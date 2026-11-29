export const MAX_REQUEST_BYTES = 4096;

export const cleanText = (value, maxLength) =>
  typeof value === "string" ? value.trim().slice(0, maxLength) : "";

export async function readJson(request) {
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get("content-type") || "",
    )
  ) {
    return { error: "Send JSON in the request body.", status: 415 };
  }
  const origin = request.headers.get("origin");
  if (origin && origin !== new URL(request.url).origin) {
    return { error: "Cross-origin requests are not allowed.", status: 403 };
  }
  if (Number(request.headers.get("content-length")) > MAX_REQUEST_BYTES) {
    return { error: "Request is too large.", status: 413 };
  }
  const reader = request.body?.getReader();
  if (!reader) return { error: "Request body is required.", status: 400 };
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > MAX_REQUEST_BYTES) {
      await reader.cancel();
      return { error: "Request is too large.", status: 413 };
    }
    text += decoder.decode(value, { stream: true });
  }
  try {
    return { data: JSON.parse(text + decoder.decode()) };
  } catch {
    return { error: "Invalid JSON.", status: 400 };
  }
}
