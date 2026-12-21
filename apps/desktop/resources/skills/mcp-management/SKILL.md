---
name: mcp-management
description: View, create, update, or remove Cairn MCP servers from chat with the MCP management tools. Use when the user wants to connect MCP, add tools from an external server, or asks you to configure MCP for them.
---

# MCP management

You can manage MCP servers directly in the conversation, similar to Agent management. Settings still show the same servers, connection status, and exposed tools.

| Tool | Kind | Use it for |
| --- | --- | --- |
| `list_mcp_servers` | read | List configured servers with id, name, transport, status, and tool count. |
| `get_mcp_server` | read | Read one server's configuration (no secret values). |
| `create_mcp_server` | write | Add a new stdio or HTTP server. |
| `update_mcp_server` | write | Change name, transport, enablement, or auth mode. |
| `delete_mcp_server` | write | Remove a server and its stored credentials. |

## Tool availability

`create_mcp_server`, `update_mcp_server`, and `delete_mcp_server` are write tools. If they are not in your tool list, the current agent is read-only or the run is not interactive (unattended). Say so and suggest switching to an agent with write tools (for example the built-in Coder). Do not pretend an operation succeeded without a tool result.

## Secrets and chat

Never ask the user to paste API tokens, passwords, or environment secret values into chat so you can "save" them. The management tools do not accept secret values in parameters.

- After you create or update a server that needs secrets, tell the user to open **Settings → MCP**, edit the server, and fill **credentials** / environment secret fields there.
- `get_mcp_server` only reports whether each env var or HTTP token is **configured**, not the value.

## Transports

**stdio** — local process the app starts:

- **command** (required), optional **args**, optional **cwd**.
- Optional **env** entries: pass variable **names** only; values belong in the credential UI.

**HTTP** — remote endpoint:

- **url** (required).
- **auth**: `none`, `bearer`, or `header` with **headerName** when needed; tokens are set only in Settings credentials.

After save, mention **connection status** and **Reconnect** in Settings if the server stays disconnected. **Tools from a server appear on the next agent turn** as `mcp_<server>_<tool>`.

## Viewing servers

1. Call `list_mcp_servers` to find targets (by name or id).
2. Call `get_mcp_server` before updates so you know the current transport and what is already configured.

## Creating a server

Collect:

1. Display **name** and transport (**stdio** or **http**).
2. For stdio: command, optional args/cwd, optional env variable names.
3. For http: URL and auth mode.
4. Whether it should start **enabled** (default yes).

Call `create_mcp_server`. If auth or env secrets are required, direct the user to Settings to finish credentials, then offer to `list_mcp_servers` / reconnect guidance.

## Updating and deleting

- **update_mcp_server**: send only fields that change; omit secrets. Use `clearToken: true` only when the user wants to remove a stored HTTP token.
- **delete_mcp_server**: permanent; confirm with the user when unsure.

## Agents and permissions

The built-in **Coder** allows all tools (`*`). Custom agents with restricted tool lists may need explicit allow rules such as `mcp:<serverId>` or specific `mcp_<server>_<tool>` names before MCP **tool** calls work (separate from these management tools).

## Reply language

Reply in the user's language.