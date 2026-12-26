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

Use `--port` to set the starting port, `--host` to bind to a specific loopback address (`localhost`, `127.0.0.1`, `::1`, or any `127.x.y.z`), and `--no-open` to skip opening your browser. The `PORT` environment variable sets the same starting port when `--port` is not given; `--port` takes precedence over `PORT`, and both take precedence over the default port `4173`. If the starting port is busy, the CLI uses the next free loopback port.

```sh
npx stackatlas --port 4300 --no-open
npx stackatlas --host 127.0.0.1 --port 4300 --no-open
PORT=4300 npx stackatlas --no-open
```

Run `doctor` to check your environment before starting the server. It prints the Node.js version (StackAtlas requires Node.js 22.12 or later), the local storage location, the configured host and port, and whether that port is free or in use. Local storage is your browser's IndexedDB database `stackatlas` for the `http://<host>:<port>` origin — there is no server-side data file, so reuse the same host and port or export and import a backup to move a workspace between origins.

```sh
npx stackatlas doctor
npx stackatlas doctor --host 127.0.0.1 --port 4300
PORT=4300 npx stackatlas doctor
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

### Import infrastructure locally

Choose **Paste configuration** or press **Cmd/Ctrl+Shift+V** outside an editor to open the paste dialog. Paste `.env`, `package.json` or Docker Compose text and select **Preview infrastructure import**. Parsing runs locally. For `.env` only variable names are used. Choose an existing project or create one in the preview. No clipboard permission is needed, and cancelling the preview leaves the workspace unchanged.

Choose **Import infrastructure** and select a Docker Compose YAML file or a Terraform v4 `.tfstate` file (up to 1 MiB and 100 imported resources). Review the generated project and linked resources, choose an environment, then confirm **Add to workspace**. Import appends records without replacing existing entries; cancel makes no changes. Imported statuses start as paused because this does not monitor the resources.

The importer reads declarations locally and does not run Compose or Terraform, resolve YAML aliases or includes, or save the source file, image names, environment variables, provider settings, outputs, or instance attributes. Keep original state files private: they may contain credentials, and declaration names are visible in the preview and in workspace exports. Terraform imports a subset of common AWS, Google Cloud and Azure databases, caches, functions and services. Edges connect the project to its generated resources; service-to-service dependencies and Terraform instance-level relationships are not imported.

### Localized Starter Workspace Templates

Open **Load Starter Template** (or **Workspace templates**) and select **Indie SaaS** (Next.js + Postgres + Vercel), **Self-Hosted Homelab**, **Multi-Env App** (linked staging and production resources), **Self-Hosted Docker Stack**, or **IoT / Embedded Pipeline**. Each preset adds a project with a next step and linked infrastructure in one click. Templates are available in English and Brazilian Portuguese and add records alongside your existing workspace data in IndexedDB. The example costs are illustrative.

Your workspace starts empty. Use **Add project** to add your own data, **Load Starter Template** to add a curated starter stack, or **Load Demo Stack** to explore three sample projects and their linked resources. The starter selector appears when the workspace or canvas is empty. Loading the demo asks for confirmation if the workspace already contains resources. **Reset** clears the workspace, and it stays empty on reload.

<details>
<summary>Topology, renewals, and preferences</summary>

The **Topology Canvas** shows the connections between projects and their dependencies. The **Database Map** shows which projects depend on each instance. **Domains & Subscriptions** tracks recurring costs, renewal dates, browser reminders, and calendar exports. **Export all renewals (.ics)** creates one calendar file offline for all domain and subscription dates from today onward, even when the 14-day filter is on.

In the graph view, toggle **Minimap** next to **Fit view** to see all resources and the current viewport. Click a point on the map to center it or drag to pan without changing the zoom level.

In **Topology Canvas**, open **Export** and choose **Export SVG** for a vector image or **Export PNG** for a 2× or 3× raster image. Set the padding and optionally use a transparent background. Choose a Mermaid direction (`flowchart LR` or `graph TD`) and select **Copy Mermaid** to copy the whole graph as a fenced Mermaid diagram for a README; it includes resource names and links, grouped by kind. Exports use the current theme and include the whole graph, regardless of pan or zoom. Export runs offline and includes node labels, visible summaries, and links, not private notes. Very large graphs can still be exported as SVG.

Use **Pause reminders** or **Resume reminders** under **Browser reminders** after granting notification permission. The choice is saved in this browser without changing site permissions or calendar exports.

In **Domains & Subscriptions**, choose USD, BRL, EUR, or GBP under **Workspace currency**. Use that currency for all domain and subscription amounts. Changing it keeps the stored numbers and updates how costs and totals are displayed.

**Recurring costs by category** shows each category’s share of the workspace total, monthly equivalent, and annual cost. Each bill counts once, even if several resources share it. Hosting uses the same provider and plan name checks as the project summary. Other subscriptions linked to a database go under **Databases** and the rest under **SaaS & other**. The 14-day filter only affects the renewal lists.

The interface and the examples are available in **English** and **Brazilian Portuguese**. Choose **Light**, **Matte**, or **Obsidian Black**. StackAtlas remembers the language and theme locally.

![The StackAtlas topology canvas and linked resource inspector](docs/assets/preview-workflow.gif)

</details>

Use **Copy handoff note** on an Execution Queue card to copy its status, next step, blockers, and linked stack names as Markdown. The note stays on your clipboard until you share it. Review private project and resource names before pasting it elsewhere.

In a saved project’s **Linked stack** inspector, copy a fenced Mermaid flowchart for a README or a plain-text ASCII tree. Both exports include only the project name and its linked domains, services, and databases. Check those names before sharing the result.

Press **N** to add a project, **/** to search, **1–4** to switch views, and **?** for the shortcut guide. Single-key shortcuts pause while typing or in a dialog. Use the **Shortcuts** toolbar button to turn them off; **Cmd/Ctrl+K** still opens search.

## Local data and backups

Use **Export JSON** to back up project context, activity history, linked resources, and the workspace currency. **Import JSON** validates the backup before restoring it. The currency field is included for BRL, EUR, and GBP. USD uses the original version 1 format. Keep backups private when they contain infrastructure details.

Before you import a plain or encrypted backup, review the project, node and link counts for each option. **Merge** keeps local-only resources and uses the entire backup record for matching IDs, including activity and links. It rejects conflicting resource types or a mix of currencies for recurring costs. **Replace** restores only the backup and clears reminder history. Cancel to leave your workspace unchanged.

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
