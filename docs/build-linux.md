# Build memo on Linux

This guide builds the desktop app as a `.deb` package and an AppImage on Debian or Ubuntu.
These steps were not run on Linux. They follow Tauri 2's published prerequisites, and the same
commands run in `.github/workflows/linux.yml` on `ubuntu-latest`.

## Install the prerequisites

1. Install the system libraries:

   ```sh
   sudo apt-get update
   sudo apt-get install -y \
     libwebkit2gtk-4.1-dev build-essential curl wget file \
     libxdo-dev libssl-dev libayatana-appindicator3-dev librsvg2-dev patchelf
   ```

   Ubuntu 22.04 or later, or Debian 12 or later, has `libwebkit2gtk-4.1-dev`.

2. Install Rust with rustup:

   ```sh
   curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
   ```

3. Install Node.js 24 and pnpm 10. With Corepack:

   ```sh
   corepack enable
   ```

4. For the AppImage, make sure FUSE 2 is available (`sudo apt-get install -y libfuse2`, or
   `libfuse2t64` on Ubuntu 24.04), or set `APPIMAGE_EXTRACT_AND_RUN=1` before you build.

## Build

From the repository root:

```sh
pnpm install
pnpm tauri:build --bundles deb,appimage
```

`tauri build` runs `pnpm build:tauri` first. That writes `dist/index.html` with a meta
Content-Security-Policy that also allows Tauri's IPC protocol (`connect-src ipc: http://ipc.localhost`).

The packages are written to:

- `src-tauri/target/release/bundle/deb/memo_0.1.0_amd64.deb`
- `src-tauri/target/release/bundle/appimage/memo_0.1.0_amd64.AppImage`

## Run without packaging

```sh
pnpm tauri:dev
```

## What differs from macOS

- There is no menu bar. Cut, copy, paste and select all come from the sheet's own context menu
  and the keyboard.
- Fonts come from fontconfig's directories through `fontdb`. A family is offered only when the
  WebView can draw it by that name.
