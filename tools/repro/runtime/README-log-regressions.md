# Isolated print/software log regression suite

The current-checkout tests use synthetic log rows and fresh, marked temporary SQLite databases and Chromium profiles. They do not start the normal application main, contact real printers or servers, or use the application's installed/development database.

Windows with the project's existing dependencies and Node 24:

    npm run typecheck
    npm run build:renderer
    node tools/repro/runtime/log-regression-suite.js

Result files and screenshots are generated beneath the ignored `out/repro/` directory. The suite exits non-zero on a failed gate.

The full-date and 100,000-row history fixtures intentionally exchange the retention timer/trigger factory for a fixture-local initialization gate; this is solely to test historic pagination, time-range API, and large-table query correctness. Production has no runtime environment flag for disabling retention. The separate `log-retention-check.js`, `log-fixture-launch.js retention`, and `log-fixture-launch.js retained-print-layout` checks use the real active retention policy, including expired-row deletion, size/row limits, and real main IPC → preload → Vue. The renderer now has no date-range filter, but the backend timestamp and UTC/DST contract remains under test.

The print-render sanitizer check treats the former direct renderer replay event as forbidden and verifies both initial and queue-owned replay HTML via the current print event. The independent queue ownership test verifies task identity, once-only completion, late callbacks, and non-replayable outcomes with fake printer adapters. No real printing is performed.

Installer upgrade/startup smoke checks remain separate and should run only in the designated isolated release CI runner.

## Dependency-security and release gates

Use the repository lockfile with npm's project `install-links=true` setting. It materializes the explicitly named local `hiprint-tar8-compat` package; its only archive reader is the genuine npm alias `tar8: npm:tar@8.2.2`. The compatibility adapter maps the archived sqlite3 project's local sync extraction and node-gyp 12's checksum pipeline into the maintained tar8 APIs. It rejects unsupported path/option combinations; no custom archive parser, safety-option bypass, or upstream version impersonation is present. A deliberate vulnerable tar alias negative control, actual lock audit, native source compilation and the synthetic malicious/valid archive tests are required when changing this dependency.

Run with a supported Node 24 patch release and its current npm. The build pipeline must pass `npm audit --audit-level=high`; the auto-tag job performs the lock audit before creating a tag, and release/installer builds repeat the gate. The Windows artifact checks use a marked isolated profile and synthetic databases; the packaged-policy test never launches the packaged client. The separate offline updater test reads a real local NSIS file and synthesizes only the GitHub response/launcher. These tests do not replace hosted installer/upgrade smoke or real production acceptance.

    node tools/repro/runtime/run-electron-script.js --ensure-only
    node tools/repro/runtime/tar8-compat-security-check.js
    node tools/repro/runtime/electron-restore-security-check.js
    node tools/repro/runtime/jimp-capture-compat-check.js
    node tools/repro/runtime/log-fixture-launch.js packaged-log-policy out/win-unpacked/resources/app.asar
    node tools/repro/updater/github-candidate-release-fixture.js out/hiprint_win_x64-1.0.94.exe

Use the actual versioned NSIS filename for the last command. The Electron restore path permits extraction only of the official package-checksum-verified artifact and never overwrites an external distribution override. Build outputs are not committed. Mac/Linux full native install and packaged app tests require their respective dedicated runners.