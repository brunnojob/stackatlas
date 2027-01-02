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

After the first visit, StackAtlas works offline and the browser can install it as an app. **Ready to use offline** appears once every file is cached. Updates replace only those cached files. Your workspace is in IndexedDB, which they do not touch.

```sh
npx stackatlas doctor
npx stackatlas doctor --host 127.0.0.1 --port 4300
PORT=4300 npx stackatlas doctor
```

Use `--print-path` to print only the working directory you invoked the CLI from and exit, without starting the server. Capture it in a script when you need to anchor backup files to the caller's directory:

```sh
WORKSPACE="$(npx stackatlas --print-path)"
ls "$WORKSPACE"
```

Use `--export-json` to print local state and diagnostics as JSON and exit, with or without `doctor`. It reports the Node.js version, working directory, bundled app path and build status, host and port (and where each came from), port status, URL, and the browser IndexedDB location for that origin. Pipe it to a file or a JSON tool in backup and diagnostics scripts:

```sh
npx stackatlas doctor --export-json --host 127.0.0.1 --port 4300 > stackatlas-doctor.json
npx stackatlas --export-json --port 4300 | jq .portStatus
PORT=4300 npx stackatlas --export-json > stackatlas-doctor.json
```

The CLI cannot read your browser IndexedDB, so `--export-json` does not contain the workspace backup. Export the backup from the browser UI with **Export JSON**, keep reusing the same host and port, and save the JSON diagnostics next to the backup file when you script a backup. `--export-json` and `--print-path` cannot be used together.

Use `--validate <path>` to check a workspace JSON file you commit in your repository, without starting the server and without reading your browser storage. It verifies the required fields of every resource, duplicate node IDs, dangling links and edge labels, and cost values. It exits `0` when the file is valid and a non-zero code when it is not, printing each problem on its own line. The check runs offline and needs no extra dependencies, so it fits a CI step:

```sh
npx stackatlas --validate stackatlas.json
npx stackatlas --validate ./workspace/stackatlas.json && echo "workspace is valid"
```

The file must be an unencrypted version 1 export produced by **Export JSON**; decrypt encrypted backups in the browser first. `--validate` cannot be used together with `--print-path` or `--export-json`.

</details>

## Pick up a project

1. Open **Execution Queue**. Read the last activity and next step, or check what needs to happen before a paused project can resume.
2. Open the repository or click a linked domain, database, cache, worker, or API. **Focus on canvas** centers the project in the topology graph and opens its inspector. Use **View in Execution Queue** to jump back to the card.
3. Mark the current step done and write its replacement. Use **Quick log context** from either view to record what you just finished and optionally connect a new or existing dependency.

Use a diff-review tool such as `patchscope` when you need to review the code change and a CI diagnosis tool such as `cifuse` when the build fails. Put the outcome and the next action in StackAtlas so you can resume them after switching projects.

Choose **All**, **Active**, **Paused**, or **Blocked** in the Execution Queue to filter projects. Drag the handle on a project card, or use its up/down buttons, to reorder it within its status lane. Manual priority is saved locally in IndexedDB. Searching for a project clears the filter so the result is visible.

Use **Duplicate** on a project card or its Topology Canvas node to reuse its context and linked stack. The copy has independent domains, databases, services, and subscriptions. Copied domains use placeholder `.example` names with auto-renew off. Renewal dates carry over for review, and copied costs start at zero until you enter the new amounts.

### Quick Search Command Palette

Press `Cmd+K` on macOS or `Ctrl+K` on Windows and Linux, or select **Search**. Fuzzy search projects, domains, databases, services, subscriptions, and queued tasks by name, type, or domain. Quick actions create a project, export a JSON backup, toggle the theme, or filter for renewals due within 14 days and SSL certificates expiring within 30 days. Use the arrow keys and `Enter` to run an action or focus a project in the Execution Queue or center a node and open its inspector in the Topology Canvas. In Topology Canvas, use Ctrl/Cmd+Z, Ctrl/Cmd+Shift+Z, or the Undo and Redo buttons to reverse up to 50 local resource changes (including connections and edits) and layout moves in chronological order. Ctrl+Y also redoes. Text editors and open dialogs keep their normal keyboard behavior. History is stored only in memory for the current tab; replacing or importing a backup clears it, and a conflicting resource update from another tab cancels the undo instead of overwriting that update.

### Import infrastructure locally

Choose **Paste configuration** or press **Cmd/Ctrl+Shift+V** outside an editor to open the paste dialog. Paste `.env`, `package.json`, `pyproject.toml`, `Dockerfile`, Docker Compose or PaaS config, `Procfile` or `supervisord.conf`, Kubernetes manifest or Helm values text and select **Preview infrastructure import**. Parsing runs locally. For `.env` only variable names are used. Choose an existing project or create one in the preview. No clipboard permission is needed, and cancelling the preview leaves the workspace unchanged.

Choose **Import infrastructure** and select a Docker Compose YAML file, Kubernetes manifest, Helm `values.yaml`, a GitHub Actions workflow, a `Dockerfile`, a `Procfile`, a `supervisord.conf`, a `package.json` or `pyproject.toml` manifest, a Terraform v4 `.tfstate` file or `.tf` configuration, an ORM schema or a PaaS config (`vercel.json`, `netlify.toml`, `fly.toml`, `render.yaml`, `railway.json`) (up to 1 MiB and 100 imported resources). Review the generated project and linked resources, choose an environment, then confirm **Add to workspace**. Import appends records without replacing existing entries; cancel makes no changes. Imported statuses start as paused because this does not monitor the resources.

Manifest imports add a Node.js or Python service. The preview and service notes list recognized dependency names and script entries as comma-separated runtime tags. Node imports also detect the project stack and linked resources such as PostgreSQL and Redis. The importer uses a validated project name when available and skips unknown dependencies, versions, paths and URLs.

The `scripts` object in `package.json` and the `[project.scripts]` table in `pyproject.toml` can supply `script:start`, `script:serve` and `script:worker` even when the manifest has no recognized dependencies. Only these names and the optional `script:dev` tag are eligible. Script values and other keys are discarded.

For `package.json`, the importer checks `dependencies`, `optionalDependencies` and `peerDependencies`. Select **Include manifest dev dependencies and scripts** before importing or pasting to also include `devDependencies`, the Python `dev`, `test` and `lint` extras, Python tooling (`pytest`, `ruff`, `mypy`) and `script:dev`. The checkbox starts off and applies to imports in the current tab.

For `pyproject.toml`, use the PEP 621 `[project]` table with an optional quoted `name` and an optional `dependencies` array of single- or double-quoted strings. Arrays can span lines and include comments and trailing commas. The importer recognizes names such as `fastapi`, `redis` and `psycopg` regardless of case and skips extras, version constraints and markers. The dev option reads literal unquoted `dev`, `test` and `lint` arrays under `[project.optional-dependencies]` and ignores other optional-dependency keys. This subset excludes multiline strings, quoted keys, dynamic dependencies, Poetry tables and dependency groups.

For Docker Compose, the port mappings of each service are shown in the preview and saved in its notes. A `Dockerfile` adds one container with its exposed ports, and its base images set the project stack. Host addresses and ports set through variables are left out.

A `Procfile` (`process: command` lines) and a `supervisord.conf` (`[program:name]` sections with a `command`) add one service per process. Each process is classified from its name and command words as a web (`API`), worker or scheduler node, and its notes list `process:<category>` and a short `command:` summary with paths, flags, quotes and variables removed. Other options such as `directory`, `environment`, `numprocs` and `[include]` files are ignored.

For PaaS configs, the importer adds one service per declared app named after the project stack: **Vercel**, **Netlify**, **Fly.io**, **Render** or **Railway**. Concise metadata tags become runtime tags in the preview and in the service notes: `region:` for hosting regions, `runtime:` for the framework, builder or Node version, `build:` for the build command, `publish:` for the Netlify publish directory, `schedule:` for Render cron expressions, `url:` for the public host derived from the Fly app name or Render service name, and `crons:`/`redirects:` counts. Fly `internal_port` values become ports. `render.yaml` blueprints add one node per service and one database per declared database. Environment values, secrets, headers and redirect targets are never copied.

A GitHub Actions workflow (a YAML file with a `jobs` mapping) adds one service per deploy target, so the CI/CD project is linked to the clouds, registries and hosts it publishes to: Vercel, Netlify, Fly.io, AWS, Google Cloud, Azure, Cloudflare, DigitalOcean, GitHub Pages, Heroku, Railway, Supabase, Docker Hub, GHCR and SSH hosts. Only action names, registry domains and `run` commands are read; environment values, secrets, expressions and image tags are never copied, and a host supplied through a secret becomes a single **SSH host** node. Compose files keep their own routing because they declare `services` instead of `jobs`.

For Kubernetes manifests, multi-document YAML and `List` objects are read locally. `Deployment` and `StatefulSet` workloads, `Service` endpoints, `Ingress` routes and `PersistentVolumeClaim` claims become linked resources with ports, normalized image hints and kind tags. A workload and Service with the same name share a node, including database workloads, Ingress backends (including legacy `spec.backend`) link to their Service, Service selectors link to matching workload labels, and workload volume claims link to matching PVCs. Unsupported kinds are skipped; environment variables, annotations, TLS secret names and other configuration values are never copied. Files named `values.yaml` (including variants such as `values-prod.yaml`) and YAML with Helm values blocks are read as Helm values: common `image`, `service`, `ingress` and `persistence` settings (including nested `primary`/`master` blocks and per-component top-level blocks) become workload, ingress and PVC nodes with the same links. Disabled or explicit-null `service`, `ingress` and `persistence` blocks are skipped, and values are limited to these declarations.

From a Prisma `.prisma` file, a Drizzle schema (`.ts` or `.js`) or SQLAlchemy models (`.py`), the importer adds one database with its engine and lists the table or model names in the preview and in its notes. Columns and connection URLs are never copied. If the file does not say which engine it uses, the engine is set to **Other**.

The importer reads declarations locally and does not run Docker, Compose, Kubernetes, Helm or Terraform, resolve YAML aliases or includes, or save the source file, full image references, environment variables, provider settings, outputs, or instance attributes. Keep original state files private: they may contain credentials, and declaration names are visible in the preview and in workspace exports. Terraform imports a subset of common AWS, Google Cloud and Azure databases, caches, functions and services. Edges connect the project to its generated resources; imported Kubernetes and Helm selectors, ingress routes and volume claims also connect resources to each other. Other service-to-service dependencies and Terraform instance-level relationships are not imported.

### Localized Starter Workspace Templates

Open **Load Starter Template** (or **Workspace templates**) and select **Indie SaaS** (Next.js + Postgres + Vercel), **Self-Hosted Homelab**, **Multi-Env App** (linked staging and production resources), **Self-Hosted Docker Stack**, **IoT / Embedded Pipeline**, **SaaS with Payments** (Next.js + Supabase + Stripe), **LLM / RAG App**, **Portfolio + Edge Functions**, **Background Jobs**, **Microservices** (a gateway with four linked services), or **Freelance Client Handover** (app, domain and renewals to hand over). The list shows the number of resources, the monthly cost and the stack of each preset. **Add to workspace** adds a project with a next step and linked infrastructure in one click. Templates are available in English and Brazilian Portuguese and add records alongside your existing workspace data in IndexedDB. **Open as new workspace** starts with the template alone and asks for confirmation if the workspace already contains resources. The example costs are illustrative.

Your workspace starts empty. Use **Add project** to add your own data, **Load Starter Template** to add a curated starter stack, or **Load Demo Stack** to explore three sample projects and their linked resources. The starter selector appears when the workspace or canvas is empty. Loading the demo asks for confirmation if the workspace already contains resources. **Reset** clears the workspace, and it stays empty on reload.

<details>
<summary>Topology, renewals, and preferences</summary>

The **Topology Canvas** shows the connections between projects and their dependencies. Choose **Focus dependencies** and select a node (or select a node before toggling focus) to highlight its upstream and downstream dependencies without changing the layout. Click an empty area or press **Esc** to clear focus. The **Database Map** shows which projects depend on each instance. **Domains & Subscriptions** tracks recurring costs, renewal dates, browser reminders, and calendar exports.

Open a domain to record its **Registrar**, **Nameservers** (one per line or comma-separated), and **SSL expiry date**. All three are optional. StackAtlas stores these details in IndexedDB and never queries DNS or contacts the domain. Update the date after renewing the certificate.

SSL certificates appear in **Upcoming renewals** starting 30 days before expiry. **Domains & Subscriptions** lists the certificate and registration dates separately, including overdue dates. Each domain still counts once toward recurring costs. **Export all renewals (.ics)** includes all domain, SSL, and subscription dates from today onward, even when the list is filtered.

In the graph view, toggle **Minimap** next to **Fit to screen** to see all resources and the current viewport. Click a point on the map to center it or drag to pan without changing the zoom level. **Center selected** zooms to the selected node, and **Lock canvas** (press **L**) switches the canvas to read-only presentation mode so nodes cannot be dragged or rearranged while panning and zooming stay available.

In **Topology Canvas**, open **Export** and choose **Export SVG** for a vector image or **Export PNG** for a 2× or 3× raster image. Set the padding and optionally use a transparent background. Choose a Mermaid direction (`flowchart LR` or `graph TD`) and select **Copy Mermaid** to copy the whole graph as a fenced Mermaid diagram for a README; it includes resource names and links, grouped by kind. **Copy PlantUML** copies the same graph as an `@startuml` component diagram, with one `package` block per resource kind and labeled arrows for RFCs, ADRs, and Confluence pages. **Copy README snippet** copies that diagram with a table of the resources; GitHub draws it in the reader’s light or dark mode. Select **Copy DOT** or **Download DOT** to get the same graph as a plain-text Graphviz `digraph StackAtlas` file for diff-friendly review, VS Code previews, and docs pipelines. It leaves out costs, dates, URLs, notes, and custom connection labels. Check the names before you publish it. Under **Image theme**, choose light or dark for SVG and PNG, or keep the current theme. Exports include the whole graph, regardless of pan or zoom. Export runs offline and includes node labels, visible summaries, and links, not private notes. Very large graphs can still be exported as SVG. In a source resource’s editor, use **Connection labels** to name its outgoing links (for example, HTTP, gRPC, TCP, or SQL). Labels are optional and included in the canvas and all three diagram export formats; check them for private details before sharing.

Choose **Export HTML snapshot** to download a read-only file that opens directly in a browser, even offline. Clear **Fit view** to scroll the full-size diagram, or expand a project's links in the table. Review the resource names, diagram labels, monthly and annual costs before sharing. The file contains no workspace backup, notes, activity history or repository and endpoint URL fields.

Choose **Copy ADR draft** or **Download ADR (.md)** to turn the nodes in the canvas into an Architecture Decision Record draft for `docs/adr/`. It opens with Status and Date, then Context, Current Components, External Dependencies, Monthly Cost Summary, Open Risks, and empty Decision and Consequences sections to fill in. The draft is generated in the browser from the data you already saved; no account, key, network request or AI service is involved. It names resources, providers, costs, repositories and endpoints, so review it before you commit it.

With notification permission, StackAtlas sends a daily reminder while open for SSL expirations within 30 days and other renewals within 7 days. Use **Pause reminders** or **Resume reminders** under **Browser reminders**. The choice is saved in this browser without changing site permissions or calendar exports.

In **Domains & Subscriptions**, choose USD, BRL, EUR, or GBP under **Workspace currency**. Use that currency for all domain and subscription amounts. Changing it keeps the stored numbers and updates how costs and totals are displayed.

Choose a **Renewal window** of 30, 60, or 90 days. Expand the alert to inspect upcoming charges in date order, including today and the last day of the window. Each domain or plan appears once at its next saved renewal date, even if the 14-day table filter is on.

Set an optional **Monthly budget** and choose **Save** to compare it with the monthly equivalent of all recurring costs. The meter shows the amount remaining or over budget. **Remove budget** clears the cap. The cap stays in this browser's IndexedDB, follows the workspace currency without conversion, and stays out of exports and shared links. Merging a backup preserves the cap. Replacing the workspace clears it.

**Recurring costs by category** shows each category’s share of the workspace total, monthly equivalent, and annual cost. Each bill counts once, even if several resources share it. Hosting uses the same provider and plan name checks as the project summary. Other subscriptions linked to a database go under **Databases** and the rest under **SaaS & other**. **Filter Expiring Soon** only affects the renewal lists.

Open **Cost breakdown & what-if** to see every paid domain and subscription by annual cost, with the three most expensive marked. Clear a resource to preview the monthly and annual savings. Annual bills due in the next 30 days are listed separately, because they charge a whole year at once. The preview is never saved.

The interface and the examples are available in **English** and **Brazilian Portuguese**. Choose **Light**, **Matte**, **Obsidian Black**, or **System** to follow the operating system color scheme. StackAtlas remembers the language and theme locally.

![The StackAtlas topology canvas and linked resource inspector](docs/assets/preview-workflow.gif)

</details>

Use **Copy handoff note** on an Execution Queue card to copy its status, next step, blockers, and linked stack names as Markdown. The note stays on your clipboard until you share it. Review private project and resource names before pasting it elsewhere.
**Copy as GitHub Checklist** in the Execution Queue copies the projects in the current filter, in queue order, as a GitHub Flavored Markdown task list grouped by queue status. Each line carries the project name and its next step. Nothing is sent to GitHub until you paste it into an issue yourself.

In a saved project’s **Linked stack** inspector, copy a fenced Mermaid flowchart for a README or a plain-text ASCII tree. Both exports include only the project name and its linked domains, services, and databases. Check those names before sharing the result.

Press **N** to add a project, **/** to search, **1–4** to switch views, **L** to lock the canvas, and **?** for the shortcut guide. Single-key shortcuts pause while typing or in a dialog. Use the **Shortcuts** toolbar button to turn them off; **Cmd/Ctrl+K** still opens search.

## Local data and backups

Use **Export JSON** to back up project context, activity history, linked resources, and the workspace currency. **Import JSON** validates the backup before restoring it. The currency field is included for BRL, EUR, and GBP. USD uses the original version 1 format. Keep backups private when they contain infrastructure details.

**Copy shareable link** puts a copy of the workspace in the link itself, after the `#`, so it is not sent to a server. **Show QR code** draws the same link as a QR code to open on a phone or tablet, with a PNG download. Both work offline. Anyone with the link or the code can read the workspace. A large workspace makes a dense code that some cameras cannot read, and a very large one does not fit.

Before you import a plain or encrypted backup, review the project, node and link counts for each option. **Merge** keeps local-only resources and uses the entire backup record for matching IDs, including activity and links. It rejects conflicting resource types or a mix of currencies for recurring costs. **Replace** restores only the backup and clears reminder history. Cancel to leave your workspace unchanged.

**Compare snapshots** shows what changed between two JSON backups, or between a backup and the current workspace. Choose or drop a file under **Before** or **After**. Resources and connections are listed as added (green), removed (red) or modified (amber), with the old and new value of each field side by side. Resources are matched by ID. The files are read in your browser and nothing is saved. Encrypted backups cannot be compared.

Each browser origin holds its own workspace. Reuse the same localhost port, or export and import a backup to move between ports, the hosted app, or devices.

## GitHub Action

[StackAtlas Workspace Check](https://github.com/marketplace/actions/stackatlas-workspace-check) validates a workspace backup, warns about upcoming domain renewals and unlinked recurring costs, and writes a GitHub Step Summary.

Export a backup, name it `stackatlas-workspace.json`, and provide it in the runner's checkout. For backups with nameservers, SSL dates, or missing registrars, use the validator in this checkout. It also warns about SSL expiry using `--warn-days` (30 by default). The `@v0.8.0` example below supports earlier backups, including those in BRL, EUR, or GBP. Workflows pinned to `@v0.4.0` can validate USD exports. Workflows pinned to `@v0.2.0` support backups from that version.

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
      - uses: brunnojob/stackatlas@v0.8.0
        with:
          workspace: stackatlas-workspace.json
          warn-days: '30'
```

Run the same validator locally.

```sh
node bin/action.js --warn-days 30 stackatlas-workspace.json
```

For a schema-only check of a committed workspace file, without renewal warnings or a Step Summary, add a step that runs `npx stackatlas --validate stackatlas-workspace.json`.

## Development

```sh
npm ci
npm run dev
npm run build
npm pack --dry-run
```

To stress test the Topology Canvas, generate a synthetic workspace with 100 nodes and 140 links using only the Node standard library (no network, well under a second):

```sh
node scripts/gen-large-stack.js large-stack.json
```

Then load it with **Import JSON**. Run the script without an argument to print the same JSON to stdout.

The same relative production build serves GitHub Pages and the npm CLI. [Pages workflow](.github/workflows/pages.yml)
