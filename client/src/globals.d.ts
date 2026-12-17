declare module "*.css";
declare module "*?url" { const src: string; export default src; }
declare module "mammoth/mammoth.browser" {
  const mammoth: { extractRawText: (o: { arrayBuffer: ArrayBuffer }) => Promise<{ value: string }> };
  export default mammoth;
}
