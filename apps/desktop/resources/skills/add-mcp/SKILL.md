---
name: add-mcp
description: Explain how the user adds an MCP server in Cairn Settings (stdio or HTTP, market or manual). Use when the user wants to connect MCP, add tools from an external server, or asks the model to configure MCP for them.
---

# Add MCP

**You cannot add or edit MCP servers yourself.** There is no `propose_mcp_server`, `write_mcp`, or similar tool. Configuration is stored in the desktop app (SQLite `mcp_servers`) and only changes when the user saves in Settings.

## What to tell the user

1. Open **Settings → MCP** (MCP services).
2. Choose one path:
   - **Add service** — manual form for a custom server.
   - **Market** — search the official MCP Registry (`https://registry.modelcontextprotocol.io`); picking an entry fills the form and connects after the user confirms.

## Manual form (Add service)

**Transport**

- **stdio** — local process the app starts:
  - **Command** (required), optional **arguments**, optional **working directory**.
  - Optional **environment** entries; secret values belong in the credential UI, not in chat.
- **HTTP** — remote endpoint:
  - **URL** (required).
  - **Auth**: none, bearer token, or custom header — tokens and secrets are entered in the credential form and stored in the credential store, not in plain config.

After save, the user should check **connection status** and use **Reconnect** if needed. **Tools from a server appear on the next agent turn**, exposed as `mcp_<server>_<tool>` (names are derived from the server id and tool name).

## Secrets and chat

Never ask the user to paste API tokens or passwords into chat so you can “save” them. Direct them to the MCP server’s credential / environment fields in Settings, where values are stored securely.

## Agents and permissions

The built-in **Coder** agent allows all tools (`*`) and skills. Custom agents with restricted tool lists may need an explicit allow rule such as `mcp:<serverId>` (and optionally specific `mcp_<server>_<tool>` names) before MCP tools are usable.

## After the user connects

Once the server is connected and enabled, you can call its tools like any other allowed tool on subsequent turns. If tools are missing, ask the user to verify the server is enabled, reconnected, and that their agent allows MCP tools.

## Reply language

Reply in the user's language. Do not open or prefill the Settings dialog from the model side.