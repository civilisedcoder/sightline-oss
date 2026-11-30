# MCP server: Sightline in your AI assistant

Sightline includes a [Model Context Protocol](https://modelcontextprotocol.io) server at `/api/mcp` (Streamable HTTP, JSON responses, no sessions). Point Claude, Cursor, VS Code or any MCP client at it and ask about savings, reports or budgets in plain language. The assistant only sees tools your key's scopes allow, and every number comes from Sightline's deterministic data.

## 1. Create a scoped key

In Sightline open **Admin → API keys**, create a key with only the scopes you need (for read-only use: `scans:read`, `opportunities:read`, `reports:read`, `budgets:read`) and copy it once. Keys are stored as SHA-256 hashes; revoke one at any time.

## 2. Add the server to your client

Replace the URL with your deployment and keep the key in an environment variable or your client's secret store, not in a shared file.

**Claude Code**

```sh
claude mcp add --transport http sightline https://sightline.example.com/api/mcp \
  --header "Authorization: Bearer $SIGHTLINE_API_KEY"
```

**Cursor** (`~/.cursor/mcp.json`) and other clients that accept a URL with headers:

```json
{
  "mcpServers": {
    "sightline": {
      "url": "https://sightline.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${env:SIGHTLINE_API_KEY}" }
    }
  }
}
```

**VS Code** (`.vscode/mcp.json`):

```json
{
  "servers": {
    "sightline": {
      "type": "http",
      "url": "https://sightline.example.com/api/mcp",
      "headers": { "Authorization": "Bearer ${input:sightline-key}" }
    }
  },
  "inputs": [{ "id": "sightline-key", "type": "promptString", "description": "Sightline API key", "password": true }]
}
```

**Clients that only speak stdio** can bridge with `npx mcp-remote https://sightline.example.com/api/mcp --header "Authorization: Bearer ${SIGHTLINE_API_KEY}"`.

## 3. Try it

- "What are my top five savings opportunities, and how much would they save a year?"
- "Create a monthly budget of 5,000 USD for EC2 with an alert at 80%."
- "List my saved reports in the Finance folder."

## Tools and limits

Read tools include `get_latest_scan`, `list_opportunities`, `list_reports`, `list_budgets`, `list_dashboards`, `list_virtual_tags`, `list_custom_providers` and `list_unit_metrics`; write tools create, update and delete the same configuration objects the REST API manages. Nothing an MCP tool does changes AWS, sends a message or runs a scan. The 120 requests a minute per key limit is shared with REST. The full tool list and argument shapes are in the [Developer Guide](developer-guide.md#6-mcp-server-setup); the REST equivalents are in the [API reference](api-reference.md).
