// Imported FIRST by http.ts: marks the process as the HTTP server before index.ts is evaluated, so importing
// index.ts (for createServer) does not also start the stdio transport.
process.env.HNBCRM_MCP_HTTP = "1";
export {};
