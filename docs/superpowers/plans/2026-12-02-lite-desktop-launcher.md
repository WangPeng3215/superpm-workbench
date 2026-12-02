# Lite Windows Desktop Launcher Implementation Plan

> **For agentic workers:** Use subagent-driven-development for independent implementation and review. User has approved implementation; no further approval or Git write is required.

**Goal:** Give the SQLite personal edition a desktop shortcut and background tray lifecycle.

**Architecture:** An upgradeable `app/desktop/` contains a bundled Node lifecycle CLI and a Windows PowerShell WinForms tray. Stable package wrappers create shortcuts or launch the tray. Existing CLI and Full deployment remain compatible.

**Tech Stack:** Node.js ESM, existing shared data-root helpers, Windows PowerShell 5.1/WinForms, Vitest/esbuild.

## 1. Backend lifecycle CLI

Files: `scripts/install/desktop-runtime.mjs`, `packages/shared/tests/desktop-runtime.test.ts`.

- [x] Write real temporary-install tests and observe failures before implementing. Use `npx vitest run packages/shared/tests/desktop-runtime.test.ts`.
- [x] Implement JSON CLI `info`, `status`, `start`, `stop`. Output `{ok: true, running, home, configDir, url, pid, logPath, version, edition, displayName}`; errors `{ok:false,error}` with nonzero exit.
- [x] Resolve install root from `SUPERPM_INSTALL_ROOT` or `app/desktop/../..`; verify Lite manifest and install identity, current data-root availability and locks.
- [x] Serialize starts, redirect detached service output to a log, wait for matching health PID/product, reuse an existing healthy instance. Stop by token-authenticated local HTTP only.
- [x] Cover parallel starts, stale/wrong identity, failures, readiness and clean stop; confirm no token in JSON.

## 2. Windows tray and shortcuts

Files: `scripts/install/SuperPM-Desktop.ps1`, `scripts/install/Desktop.cmd`, `scripts/install/Create-Shortcut.cmd`, `packages/shared/tests/desktop-shell.test.ts`.

- [x] Write Windows integration tests with a temporary install and fake lifecycle executable, then observe expected failure.
- [x] Implement PowerShell parameters `-InstallRoot`, `-CreateShortcut`, `-EnableStartup`, `-DisableStartup`, `-NoBrowser`; generated shortcuts call OS PowerShell with `-STA -WindowStyle Hidden -File` and exact quoted paths.
- [x] Create one per-install current-user tray; use an interprocess notification to open the page on second launch. Start hidden child processes and keep the WinForms message loop responsive during lifecycle work.
- [x] Add status/open/restart/logs/startup/exit actions, health-before-browser, default-off startup and cleanup of icons/locks/timers. Errors remain visible and point to log files.
- [x] Test real shortcut contents and explicit startup enable/disable in isolated directories; validate PowerShell parser.

## 3. Packaging and user documentation

Files: `scripts/release/build-release.mjs`, `packages/shared/tests/release-products.test.ts`, `docs/install-update.md`, `docs/dual-edition.md`.

- [x] Add release regression tests demonstrating missing Lite desktop assets.
- [x] Bundle CLI and copy PowerShell under `app/desktop/` for Lite; include root Desktop/Create-Shortcut wrappers in full install. Both complete and incremental Lite packages contain the upgradeable assets.
- [x] Keep Full package and existing CLI behavior stable; update package README and installation instructions with daily use and development-instance distinction.

## 4. Verification and delivery

- [x] Independently review scope, lifecycle safety and quoting; fix material findings.
- [x] Run new suites, relevant updater/stop/product regression tests, typecheck and formatting checks.
- [x] Build and run Lite with a temporary data root; test actual packaged CLI start/reuse/stop and Windows tray where available.
- [x] Leave a concrete local launch artifact and report its exact path, tested behavior and limitations. Existing daily data stays in place; no automatic startup is enabled during delivery.

Validation evidence, delivery paths and the manual tray-inspection limit are recorded in `docs/reviews/2026-12-02-lite-desktop-launcher-validation.md`.

No commit, push, tag or Release is part of this task.
