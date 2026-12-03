# Changelog

## [1.3.0](https://github.com/axiomfab/pdf-reviewer/compare/v1.2.0...v1.3.0) (2026-12-03)


### Features

* migrate pdf-reviewer to native MCP App (.pdf file entrypoint) ([#7](https://github.com/axiomfab/pdf-reviewer/issues/7)) ([43dde2f](https://github.com/axiomfab/pdf-reviewer/commit/43dde2fc2f4fd4192030446b5558539015f6c5ca))


### Bug Fixes

* **a11y:** add worktree screen-reader labels, aria-pressed states, and listbox keyboard nav ([#5](https://github.com/axiomfab/pdf-reviewer/issues/5)) ([f194e39](https://github.com/axiomfab/pdf-reviewer/commit/f194e394755ef8f48862d575857a0aef4f1d0f5f))
* **ui:** prevent document picker pill from overlapping toolbar mode buttons ([#8](https://github.com/axiomfab/pdf-reviewer/issues/8)) ([e390a92](https://github.com/axiomfab/pdf-reviewer/commit/e390a92d6c291afd1081e6ab70cb38cf969b0f3c))
* **ui:** remove file dropdown and Apply Review to LaTeX button from MCP App toolbar ([#9](https://github.com/axiomfab/pdf-reviewer/issues/9)) ([0c939c0](https://github.com/axiomfab/pdf-reviewer/commit/0c939c0cd055e58c65336ad189c5eef2e707f9c0))

## [1.2.0](https://github.com/axiomfab/pdf-reviewer/compare/v1.1.0...v1.2.0) (2026-11-23)


### Features

* add automated release management via release-please-action ([#3](https://github.com/axiomfab/pdf-reviewer/issues/3)) ([cddf453](https://github.com/axiomfab/pdf-reviewer/commit/cddf4538d07c9c6ce29ca6a55253de1c1af45350))
* icon-only SVG toolbar and custom inline-badge git worktree picker ([85dbf0b](https://github.com/axiomfab/pdf-reviewer/commit/85dbf0b3fd077760a3ef405726959f8c5abadedd))
* support highlight, underline, and strikethrough CRUD in MCP and UI ([ac3186a](https://github.com/axiomfab/pdf-reviewer/commit/ac3186a70a4ed6f46b5988e4aaf046029bfdad35))
* support modifying annotation location and cross-page relocation ([#1](https://github.com/axiomfab/pdf-reviewer/issues/1)) ([60dad88](https://github.com/axiomfab/pdf-reviewer/commit/60dad881fd292fb0845ba004b24a5635e5664444))


### Bug Fixes

* isolate workspace PDFs, support git worktrees, and clean up public repo ([bd31490](https://github.com/axiomfab/pdf-reviewer/commit/bd31490204889b7f4514eb9c603878117a53f85c))
* lazy-load sidecar_sdk only when running inside sidecar host ([32624e0](https://github.com/axiomfab/pdf-reviewer/commit/32624e0999aa635e0aea12ff1ac52bf2fcbb2d38))
