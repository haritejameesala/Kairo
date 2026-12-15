declare module "mammoth/mammoth.browser" {
  type ExtractRawTextResult = { value: string; messages: unknown[] };
  export function extractRawText(input: { arrayBuffer: ArrayBuffer }): Promise<ExtractRawTextResult>;
}
