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