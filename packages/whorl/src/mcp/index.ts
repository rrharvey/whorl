/**
 * MCP: an MCP server's tools as handlers for an agent's `tools`.
 *
 * `listMcpTools` reads a server's tools once, as JSON a host can save.
 * `mcpTools` builds handlers from that list, so every run, rebuild and replay
 * offers the same tools. `compareMcpTools` tells a host when the live server
 * no longer matches the saved list.
 *
 * @packageDocumentation
 */

export {
  MCP_NAME_SEPARATOR,
  compareMcpTools,
  listMcpTools,
  mcpTools,
  type McpCallResult,
  type McpClient,
  type McpContentBlock,
  type McpToolDrift,
  type McpToolInfo,
  type McpToolList,
  type McpToolsOptions,
} from './tools.js'
