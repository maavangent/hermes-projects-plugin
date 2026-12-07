# Hermes Projects Plugin

A project-centric overview and launcher plugin for the Hermes Desktop app.

## Overview

The **Hermes Projects Plugin** adds a dedicated Projects view to Hermes Desktop, allowing you to organize, browse, and jump directly into sessions grouped by project directories and Git repositories.

### Key Features
- **Project-first browsing**: The compact grid shows each project's latest session and activity. Open a card to see its workspace path, session count, and history.
- **Groups and pins**: Use a card's `⋯` menu to create a group or move the project to an existing one. Pin a group to move its section above the other groups. Individually pinned projects appear once in **Pinned**, above all groups. Removing a group does not delete its projects or chats.
- **Saved view**: Groups and pins are local to the app and separated by profile and connection. Going back from a project restores the overview's search and scroll position.
- **Direct session launch**: Create new chat sessions scoped immediately to a project's working directory (`cwd`).
- **Session history per project**: See recent sessions, timestamps, and quick previews tied directly to each project workspace.
- **Profile & route preservation**: Sessions open on the profile and connection that own the project.
- **Persistent sorting**: The selected project sort order is stored through the Desktop Plugin SDK and survives plugin reloads and restarts.
- **Live refresh**: Changes to projects or sessions refresh the current view without hiding cached cards. A two-minute fallback covers missed events.
- **Project creation**: Create projects in the native Hermes sidebar. The plugin organizes the existing projects without changing their folders.

The plugin deliberately remains standalone and does not use a Python backend, DOM inspection, or React internals. Git mutations, transcript directives, and composer actions are not part of the current release yet.

---

## Installation

### Option 1: Git Clone (Recommended)

Run the following command in your terminal to clone the plugin directly into your Hermes desktop plugins directory:

```bash
mkdir -p ~/.hermes/desktop-plugins
git clone https://github.com/maavangent/hermes-projects-plugin.git ~/.hermes/desktop-plugins/projects
```

The desktop plugin is shared across profiles. Install it in the app-level folder above, not under a named profile.

### Option 2: Symlink an Existing Clone

If you already cloned the repository elsewhere:

```bash
mkdir -p ~/.hermes/desktop-plugins
ln -s "/path/to/hermes-projects-plugin" ~/.hermes/desktop-plugins/projects
```

---

## How to Use

1. Open (or focus) the **Hermes Desktop app**.
2. If the plugin does not appear automatically in the sidebar:
   - Press `⌘K` (or `Ctrl+K` on Windows/Linux) to open the Command Palette.
   - Run **"Reload desktop plugins"**.
3. You can also verify that the plugin is enabled under **Settings → Plugins**.
4. Click **Projects** in the navigation bar to start organizing your workspaces.

## Development checks

```bash
node --check plugin.js
node --experimental-vm-modules --disable-warning=ExperimentalWarning --test plugin.test.mjs
```

---

## License

MIT
