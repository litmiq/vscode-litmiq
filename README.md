# Litmiq MCP Security for VS Code and Cursor

See the security grade of every MCP server in your config files, and catch risky settings before the server starts.

![A grade above each MCP server and warnings in the Problems panel](https://raw.githubusercontent.com/litmiq/vscode-litmiq/main/images/preview.png)

- **Grades inline.** Each server entry gets its [Litmiq](https://litmiq.com/) grade, A+ to F. Select it to open the full scorecard.
- **Local checks.** Plaintext secrets, unpinned packages, broad folders and plain HTTP show up in the Problems panel as you type.
- **Company inventory, only if you join.** If your company gave you an enrollment token, you can share the list of your MCP servers with your security team.
- **Status bar.** The lowest grade and the number of issues across your MCP servers, always in view.

Grades come from static, pattern-based review of public source code. They are signals for your own review, not proof that a server is safe or unsafe. A grade covers the whole repository, which can hold more than one server.

## Install

The extension is not on the marketplaces yet. Install the file from the [latest release](https://github.com/litmiq/vscode-litmiq/releases/latest):

1. Download `litmiq-mcp-security-0.2.0.vsix`.
2. In VS Code or Cursor, open the Command Palette and run **Extensions: Install from VSIX...**, then pick the file.

Or from a terminal:

```bash
code --install-extension litmiq-mcp-security-0.2.0.vsix     # VS Code
cursor --install-extension litmiq-mcp-security-0.2.0.vsix   # Cursor
```

## Files it reads

`.vscode/mcp.json`, `.cursor/mcp.json`, `.mcp.json` (Claude Code), `claude_desktop_config.json`, `mcp_config.json` (Windsurf), `cline_mcp_settings.json`, `mcp_settings.json` (Roo Code), `.gemini/settings.json` and `.claude/settings.json`.

Files in your open folder are checked automatically. For a config elsewhere, run **Litmiq: Open an MCP Config on This Computer**.

## What it flags

| Code | Level | Meaning |
| --- | --- | --- |
| `plaintext-secret` | Error | A token, key or password written directly in `env`, `headers`, `args` or a URL |
| `insecure-http` | Error | A remote server on `http://` |
| `docker-socket` | Error | A container that mounts the Docker socket |
| `unpinned-package` | Warning | `@latest`, a version range or no version for npx, uvx or Docker |
| `broad-filesystem-root` | Warning | A disk root or a whole home folder given to a server |
| `remote-without-auth` | Information | A remote server with no authentication in the config. Often fine for public or OAuth servers |

## Company inventory (optional)

Run **Litmiq: Enroll in My Company's Litmiq Inventory** and paste the token from your security team. The extension reads the MCP entries of your AI apps on this computer, opens the exact report, and asks before it sends anything. You choose to send it once, or once a day while the editor is open. Your email is added only if you type it.

It sends server names, package names and versions, web addresses without keys, and yes or no answers for risky settings. It never sends keys, values of environment variables or headers, arguments, paths, file contents or prompts. [Every field that is sent](https://github.com/litmiq/mcp-security-scanner/blob/main/INVENTORY.md#what-is-sent).

**Litmiq: Show the Last Inventory Report** shows what was sent. **Litmiq: Leave My Company's Inventory** deletes it and stops.

## Privacy

There is no telemetry. The checks above run on your computer, and your config files never leave it. The company inventory is off unless you enroll.

For grades, the extension makes two kinds of request, both to litmiq.com:

1. It downloads a public list that maps package names to GitHub repositories. The request carries nothing about your config.
2. It asks for the grade of each matching repository, by `owner/repo` name. That includes a GitHub repository you point to directly, such as `git+https://github.com/owner/repo`.

For grades, server names, settings, secrets, paths and server URLs are never sent. As with any website, litmiq.com receives your IP address and the extension version in the request. The API counts calls by country without storing IP addresses or repository names in that count. See the [privacy policy](https://litmiq.com/privacy).

Set `litmiq.gradeLookups` to `false` to run only the local checks, with no network access.

## Settings

| Setting | Default | |
| --- | --- | --- |
| `litmiq.gradeLookups` | `true` | Look up grades on litmiq.com |
| `litmiq.codeLens` | `true` | Show grades above each server |
| `litmiq.diagnostics` | `true` | Show issues in the Problems panel |

## Development

```bash
npm install
npm test               # unit tests
npm run test:vscode    # runs in a real VS Code window
npm run package        # builds the .vsix
```

## License

MIT
