/** Pretty, single-line logs for local development — only when pino-pretty (a dev dependency) is installed. */
export function devLogTransport(nodeEnv: string): { transport?: { target: string; options: Record<string, unknown> } } {
  if (nodeEnv !== "development") return {};
  try {
    require.resolve("pino-pretty");
    return { transport: { target: "pino-pretty", options: { singleLine: true } } };
  } catch {
    return {};
  }
}
