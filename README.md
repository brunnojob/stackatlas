<p align="center">
  <img src="public/mark.svg" width="88" height="88" alt="Atlas holding a celestial network"/>
</p>

<h1 align="center">StackAtlas</h1>

<p align="center">
  <a href="https://www.npmjs.com/package/stackatlas"><img alt="npm version" src="https://img.shields.io/npm/v/stackatlas"></a>
  <a href="LICENSE"><img alt="MIT license" src="https://img.shields.io/badge/license-MIT-blue"></a>
  <img alt="Local-first" src="https://img.shields.io/badge/storage-local--first-087568">
  <img alt="Zero backend" src="https://img.shields.io/badge/backend-zero-242936">
  <img alt="Português do Brasil and English" src="https://img.shields.io/badge/languages-PT--BR%20%2F%20EN-6041a6">
  <a href="https://github.com/brunnojob/stackatlas/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/brunnojob/stackatlas?style=flat&amp;logo=github&amp;label=Stars&amp;color=1f6feb"></a>
  <a href="https://github.com/sponsors/brunnojob"><img alt="Sponsor" src="https://img.shields.io/badge/Sponsor-%E2%9D%A4-ea4aaa?style=flat&amp;logo=githubsponsors"></a>
</p>

<p align="center">
  <a href="https://stackatlas.me/">Live App</a> ·
  <a href="https://www.npmjs.com/package/stackatlas">npm Package</a> ·
  <a href="#github-action">GitHub Action</a>
</p>

<p align="center">
  <img src="./docs/demo.gif" alt="StackAtlas live demo — zero login, zero API tokens, instant browser topology and Cmd/Ctrl+K search" width="100%" />
</p>

StackAtlas is the first tab you open before touching code. See where each project stopped, what its next step is, and which domains, databases, and services it depends on. It runs on localhost with zero login and zero API tokens. Your workspace stays in your browser's IndexedDB.

## Quick start

```sh
npx stackatlas
```

Use Node.js 22.12 or later. The CLI opens `http://localhost:4173` and uses the next free loopback port if 4173 is occupied. The same app is available at [https://stackatlas.me/](https://stackatlas.me/).

<details>
<summary>CLI options</summary>

Use `--port` to set the starting port and `--no-open` to skip opening your browser.

```sh
npx stackatlas --port 4300 --no-open
```

</details>

## Pick up a project

1. Open **Execution Queue**. Read the last activity and next step, or check what needs to happen before a paused project can resume.
2. Open the repository or click a linked domain, database, cache, worker, or API. **Focus on canvas** centers the project in the topology graph and opens its inspector. Use **View in Execution Queue** to jump back to the card.
3. Mark the current step done and write its replacement. Use **Quick log context** from either view to record what you just finished and optionally connect a new or existing dependency.

Use a diff-review tool such as `patchscope` when you need to review the code change and a CI diagnosis tool such as `cifuse` when the build fails. Put the outcome and the next action in StackAtlas so you can resume them after switching projects.

Use **Duplicate** on a project card or its Topology Canvas node to reuse its context and linked stack. The copy has independent domains, databases, services, and subscriptions. Copied domains use placeholder `.example` names with auto-renew off. Renewal dates carry over for review, and copied costs start at zero until you enter the new amounts.

### Quick Search Command Palette

Press `Cmd+K` on macOS or `Ctrl+K` on Windows and Linux, or select **Search**. Fuzzy search projects, domains, databases, services, subscriptions, and queued tasks by name, type, or domain. Quick actions create a project, export a JSON backup, toggle the theme, or filter renewals expiring within 14 days. Use the arrow keys and `Enter` to run an action or focus a project in the Execution Queue or center a node and open its inspector in the Topology Canvas.

### Localized Starter Workspace Templates

Open **Workspace templates** and select **Indie SaaS**, **Self-Hosted Homelab**, or **Multi-Env App**. Each preset adds a project with a next step and linked infrastructure in one click. Templates are available in English and Brazilian Portuguese and add records alongside your existing workspace data in IndexedDB. The example costs are illustrative.

Your workspace starts empty. Use **Add project** to add your own data, **Workspace templates** to add a starter stack, or **Load Demo Stack** to explore three sample projects and their linked resources. Loading the demo asks for confirmation if the workspace already contains resources. **Reset** clears the workspace, and it stays empty on reload.

<details>
<summary>Topology, renewals, and preferences</summary>

The **Topology Canvas** shows the connections between projects and their dependencies. The **Database Map** shows which projects depend on each instance. **Domains & Subscriptions** tracks recurring costs, renewal dates, browser reminders, and calendar exports.

In **Topology Canvas**, choose **Export SVG** for a vector image or **Export PNG** for a 2× raster image. Both use the current theme and include the whole graph, regardless of pan or zoom. Export runs offline and includes node labels, visible summaries, and links, not private notes. Very large graphs can still be exported as SVG.

Use **Pause reminders** or **Resume reminders** under **Browser reminders** after granting notification permission. The choice is saved in this browser without changing site permissions or calendar exports.

In **Domains & Subscriptions**, choose USD, BRL, EUR, or GBP under **Workspace currency**. Use that currency for all domain and subscription amounts. Changing it keeps the stored numbers and updates how costs and totals are displayed.

The interface and the examples are available in **English** and **Brazilian Portuguese**. Choose **Light**, **Matte**, or **Obsidian Black**. StackAtlas remembers the language and theme locally.

![The StackAtlas topology canvas and linked resource inspector](docs/assets/preview-workflow.gif)

</details>

Use **Copy handoff note** on an Execution Queue card to copy its status, next step, blockers, and linked stack names as Markdown. The note stays on your clipboard until you share it. Review private project and resource names before pasting it elsewhere.

In a saved project’s **Linked stack** inspector, copy a fenced Mermaid flowchart for a README or a plain-text ASCII tree. Both exports include only the project name and its linked domains, services, and databases. Check those names before sharing the result.

Press **N** to add a project, **/** to search, **1–4** to switch views, and **?** for the shortcut guide. Single-key shortcuts pause while typing or in a dialog. Use the **Shortcuts** toolbar button to turn them off; **Cmd/Ctrl+K** still opens search.

## Local data and backups

Use **Export JSON** to back up project context, activity history, linked resources, and the workspace currency. **Import JSON** validates the backup before restoring it. The currency field is included for BRL, EUR, and GBP. USD uses the original version 1 format. Keep backups private when they contain infrastructure details.

Each browser origin holds its own workspace. Reuse the same localhost port, or export and import a backup to move between ports, the hosted app, or devices.

## GitHub Action

[StackAtlas Workspace Check](https://github.com/marketplace/actions/stackatlas-workspace-check) validates a workspace backup, warns about upcoming domain renewals and unlinked recurring costs, and writes a GitHub Step Summary.

Export a backup, name it `stackatlas-workspace.json`, and provide it in the runner's checkout. Use `@main` for backups in BRL, EUR, or GBP. Workflows pinned to `@v0.4.0` can validate USD exports. Workflows pinned to `@v0.2.0` support backups from that version.

```yaml
name: StackAtlas check
on:
  pull_request:
  workflow_dispatch:

jobs:
  workspace:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
      - uses: brunnojob/stackatlas@main
        with:
          workspace: stackatlas-workspace.json
          warn-days: '30'
```

Run the same validator locally.

```sh
node bin/action.js --warn-days 30 stackatlas-workspace.json
```

## Development

```sh
npm ci
npm run dev
npm run build
npm pack --dry-run
```

The same relative production build serves GitHub Pages and the npm CLI. [Pages workflow](.github/workflows/pages.yml)
