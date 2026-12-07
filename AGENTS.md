# AGENTS.md, anyCMS

Entry point for coding agents (Claude Code, Codex, Cursor and others) in this repository.

- **Connect a customer's blog or CMS to Visibly:** follow [docs/AGENT_CONNECTOR_SETUP.md](docs/AGENT_CONNECTOR_SETUP.md) top to bottom. It covers the MCP way and the UI way.
- **Protocol** (events, signature, responses, the 202 rule): [docs/CONTRACT.md](docs/CONTRACT.md).
- **Variables, webhook paths, error table:** [README.md](README.md#start-building).
- **Tests:** the commands under [Tested](README.md#tested); CI runs the same chain ([ci.yml](.github/workflows/ci.yml)).
- **Updates and versions:** [docs/UPDATE.md](docs/UPDATE.md) (files the customer never edits, update per stack, compatibility with Visibly), changes per component in [CHANGELOG.md](CHANGELOG.md). A release raises the version and adds a CHANGELOG entry; the tag `wordpress-v<version>` builds the WordPress ZIP ([release.yml](.github/workflows/release.yml)).
- **Secrets** (webhook secret, `cp_` key, GitHub token) go straight into the host's secret store, never into chat, logs, reports or commits.
- **Changing a field, status code, signature or endpoint:** the connector sync rule in [CLAUDE.md](CLAUDE.md).
