# Third-party notices

SaturnLoft (formerly Oh-my-Agents) is licensed under AGPL-3.0-only (see `LICENSE`). It includes or depends on the third-party components below, each under its own license.

## Bundled assets

| Component | Version | License | Source | Location |
|---|---|---|---|---|
| Lucide icons — 16 SVG paths only (play, bell, triangle-alert, moon, split, check, languages, book-open, settings, search, git-commit, arrow-up, arrow-down, key-round, minimize-2, maximize-2) in the web app | lucide.dev (paths copied 2026-12) | ISC (portions MIT, from Feather) | https://github.com/lucide-icons/lucide | `apps/web/src/universe/icons.tsx` (license text: `apps/web/src/universe/LICENSE-lucide.txt`) |
| Silkscreen font (regular, woff2 subsets) | @fontsource/silkscreen 6.0.0 | SIL Open Font License 1.1 | https://github.com/googlefonts/silkscreen | `apps/web/src/assets/fonts/` (license text: `OFL.txt` in the same folder) |
| Space Grotesk font (variable 300–700, Latin subset, woff2) — landing site | 2.000 | SIL Open Font License 1.1 | https://github.com/floriankarsten/space-grotesk | `site/src/fonts/SpaceGrotesk-var.woff2` (license text: `site/src/fonts/OFL-SpaceGrotesk.txt`) |
| JetBrains Mono font (variable 400–700, Latin subset, woff2) — landing site and web app | 2.211 | SIL Open Font License 1.1 | https://github.com/JetBrains/JetBrainsMono | `site/src/fonts/JetBrainsMono-var.woff2` and `apps/web/src/assets/fonts/JetBrainsMono-var.woff2` (license text: `OFL-JetBrainsMono.txt` in each folder) |
| Pretendard font (variable, weight axis limited to 400–700, subset to the Hangul used on the Korean landing page, woff2), shipped renamed as "OMA Sans KR" — landing site | 1.3.9 | SIL Open Font License 1.1 | https://github.com/orioncactus/pretendard | `site/src/fonts/OMASansKR-var.woff2` (license text: `site/src/fonts/OFL-Pretendard.txt`; rebuild script: `site/tools/subset-ko-font.py`) |

Copyright 2001 The Silkscreen Project Authors. The font files are unmodified.
Lucide: Copyright (c) Lucide Contributors 2022; portions Copyright (c) 2013-2023 Cole Bemis (Feather, MIT). The sixteen icon paths are unmodified.
Copyright 2020 The Space Grotesk Project Authors. Copyright 2020 The JetBrains Mono Project Authors. The Space Grotesk and JetBrains Mono files (landing site; JetBrains Mono also in the web app) are Latin subsets of the originals; their font names are unchanged, as the OFL permits (no Reserved Font Names are declared).
Copyright (c) 2021, Kil Hyung-jin, with Reserved Font Name Pretendard. The landing-site Hangul file is a modified (subset, weight-limited) version of Pretendard, so per OFL 1.1 §3 it does not use the Reserved Font Name and is named "OMA Sans KR".

## Trademarks

Claude Code, Codex, herdr and Ollama are named in the app and on the landing site only to indicate compatibility; the trademarks belong to their owners. No third-party logos are included — all icons and glyphs are original, except the sixteen Lucide icons listed above (ISC). SaturnLoft is an independent project and is not affiliated with or endorsed by them.

## Runtime npm dependencies

Production dependencies of `apps/web`, `packages/server` and `packages/shared`, including transitive ones. Generated with `pnpm licenses list --prod -r`; regenerate when dependencies change.

Summary: MIT (76), ISC (16), BSD-3-Clause (6).

| Package | Version | License | Homepage |
|---|---|---|---|
| @fastify/ajv-compiler | 4.0.9 | MIT | https://github.com/fastify/ajv-compiler#readme |
| @fastify/deepmerge | 3.2.4 | MIT | https://github.com/fastify/deepmerge#readme |
| @fastify/error | 4.3.0 | MIT | https://github.com/fastify/fastify-error#readme |
| @fastify/fast-json-stringify-compiler | 5.2.0 | MIT | https://github.com/fastify/fast-json-stringify-compiler#readme |
| @fastify/forwarded | 3.1.2 | MIT | https://github.com/fastify/forwarded#readme |
| @fastify/merge-json-schemas | 0.2.2 | MIT | https://github.com/fastify/merge-json-schemas#readme |
| @fastify/proxy-addr | 5.1.3 | MIT | https://github.com/fastify/proxy-addr#readme |
| @fastify/websocket | 11.3.8 | MIT | https://github.com/fastify/fastify-websocket#readme |
| @pinojs/redact | 0.4.0 | MIT | https://github.com/pinojs/redact#readme |
| @types/d3-color | 3.1.3 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-color |
| @types/d3-drag | 3.0.7 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-drag |
| @types/d3-interpolate | 3.0.4 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-interpolate |
| @types/d3-selection | 3.0.14 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-selection |
| @types/d3-transition | 3.0.9 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-transition |
| @types/d3-zoom | 3.0.9 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/d3-zoom |
| @types/earcut | 3.0.0 | MIT | https://github.com/DefinitelyTyped/DefinitelyTyped/tree/master/types/earcut |
| @webgpu/types | 0.1.74 | BSD-3-Clause | https://github.com/gpuweb/types |
| @xmldom/xmldom | 0.8.15 | MIT | https://github.com/xmldom/xmldom |
| @xyflow/react | 13.1.0 | MIT | https://reactflow.dev |
| @xyflow/system | 1.0.2 | MIT | https://github.com/xyflow/xyflow#readme |
| abstract-logging | 2.0.1 | MIT | https://github.com/jsumners/abstract-logging#readme |
| ajv | 8.20.0 | MIT | https://ajv.js.org |
| ajv-formats | 3.0.1 | MIT | https://github.com/ajv-validator/ajv-formats#readme |
| atomic-sleep | 1.0.0 | MIT | https://github.com/davidmarkclements/atomic-sleep#readme |
| avvio | 9.3.1 | MIT | https://github.com/fastify/avvio#readme |
| chokidar | 6.0.1 | MIT | https://github.com/paulmillr/chokidar |
| classcat | 5.0.5 | MIT | https://github.com/jorgebucaran/classcat#readme |
| colord | 2.14.1 | MIT | https://github.com/omgovich/colord#readme |
| cookie | 2.0.2 | MIT | https://github.com/jshttp/cookie#readme |
| d3-color | 3.1.1 | ISC | https://d3js.org/d3-color/ |
| d3-dispatch | 3.0.2 | ISC | https://d3js.org/d3-dispatch/ |
| d3-drag | 3.0.1 | ISC | https://d3js.org/d3-drag/ |
| d3-ease | 3.0.2 | BSD-3-Clause | https://d3js.org/d3-ease/ |
| d3-interpolate | 3.0.2 | ISC | https://d3js.org/d3-interpolate/ |
| d3-selection | 3.0.1 | ISC | https://d3js.org/d3-selection/ |
| d3-timer | 3.0.2 | ISC | https://d3js.org/d3-timer/ |
| d3-transition | 3.0.2 | ISC | https://d3js.org/d3-transition/ |
| d3-zoom | 3.0.1 | ISC | https://d3js.org/d3-zoom/ |
| dequal | 2.0.3 | MIT | https://github.com/lukeed/dequal#readme |
| duplexify | 4.1.3 | MIT | https://github.com/mafintosh/duplexify |
| earcut | 3.3.0 | ISC | https://github.com/mapbox/earcut#readme |
| end-of-stream | 1.4.5 | MIT | https://github.com/mafintosh/end-of-stream |
| eventemitter3 | 5.0.4 | MIT | https://github.com/primus/eventemitter3#readme |
| fast-decode-uri-component | 1.0.1 | MIT | https://github.com/delvedor/fast-decode-uri-component#readme |
| fast-deep-equal | 3.1.3 | MIT | https://github.com/epoberezkin/fast-deep-equal#readme |
| fast-json-stringify | 7.4.2 | MIT | https://github.com/fastify/fast-json-stringify#readme |
| fast-querystring | 1.1.2 | MIT | https://github.com/anonrig/fast-querystring#readme |
| fast-uri | 3.1.9, 4.2.4 | BSD-3-Clause | https://github.com/fastify/fast-uri |
| fastify | 5.12.10 | MIT | https://fastify.dev/ |
| fastify-plugin | 6.0.1 | MIT | https://github.com/fastify/fastify-plugin#readme |
| fastq | 1.20.5 | ISC | https://github.com/mcollina/fastq#readme |
| find-my-way | 9.11.0 | MIT | https://github.com/delvedor/find-my-way#readme |
| gifuct-js | 2.1.2 | MIT | https://github.com/matt-way/gifuct-js |
| inherits | 2.0.4 | ISC | https://github.com/isaacs/inherits#readme |
| ipaddr.js | 2.5.0 | MIT | https://github.com/whitequark/ipaddr.js#readme |
| ismobilejs | 1.1.1 | MIT | https://github.com/kaimallea/isMobile |
| js-binary-schema-parser | 2.0.3 | MIT | https://github.com/matt-way/jsBinarySchemaParser |
| json-schema-ref-resolver | 3.0.1 | MIT | https://github.com/fastify/json-schema-ref-resolver#readme |
| json-schema-traverse | 1.0.0 | MIT | https://github.com/epoberezkin/json-schema-traverse#readme |
| light-my-request | 6.8.4 | BSD-3-Clause | https://github.com/fastify/light-my-request#readme |
| on-exit-leak-free | 2.1.2 | MIT | https://github.com/mcollina/on-exit-or-gc#readme |
| once | 1.4.0 | ISC | https://github.com/isaacs/once#readme |
| parse-svg-path | 0.2.0 | MIT | https://github.com/jkroso/parse-svg-path#readme |
| pino | 10.4.0 | MIT | https://getpino.io |
| pino-abstract-transport | 3.0.0 | MIT | https://github.com/pinojs/pino-abstract-transport#readme |
| pino-std-serializers | 7.1.0 | MIT | https://github.com/pinojs/pino-std-serializers#readme |
| pixi.js | 8.24.0 | MIT | http://pixijs.com/ |
| process-warning | 5.1.1 | MIT | https://github.com/fastify/fastify-warning#readme |
| quick-format-unescaped | 4.0.4 | MIT | https://github.com/davidmarkclements/quick-format#readme |
| react | 19.3.1 | MIT | https://react.dev/ |
| react-compiler-runtime | 1.0.0 | MIT | https://github.com/facebook/react#readme |
| react-dom | 19.3.1 | MIT | https://react.dev/ |
| readable-stream | 3.6.2 | MIT | https://github.com/nodejs/readable-stream#readme |
| readdirp | 5.1.1 | MIT | https://github.com/paulmillr/readdirp |
| real-require | 1.0.0 | MIT | https://github.com/pinojs/real-require |
| require-from-string | 2.0.2 | MIT | https://github.com/floatdrop/require-from-string#readme |
| ret | 0.5.1 | MIT | https://github.com/fent/ret.js#readme |
| reusify | 1.1.0 | MIT | https://github.com/mcollina/reusify#readme |
| rfdc | 1.4.1 | MIT | https://github.com/davidmarkclements/rfdc#readme |
| safe-buffer | 5.2.1 | MIT | https://github.com/feross/safe-buffer |
| safe-regex2 | 5.1.2 | MIT | https://github.com/fastify/safe-regex2 |
| safe-stable-stringify | 2.5.0 | MIT | https://github.com/BridgeAR/safe-stable-stringify#readme |
| scheduler | 0.28.0 | MIT | https://react.dev/ |
| secure-json-parse | 4.1.1 | BSD-3-Clause | https://github.com/fastify/secure-json-parse#readme |
| semver | 7.8.6 | ISC | https://github.com/npm/node-semver#readme |
| set-cookie-parser | 4.1.1 | MIT | https://github.com/nfriedly/set-cookie-parser |
| sonic-boom | 4.2.1 | MIT | https://github.com/pinojs/sonic-boom#readme |
| split2 | 4.2.0 | ISC | https://github.com/mcollina/split2#readme |
| stream-shift | 1.0.3 | MIT | https://github.com/mafintosh/stream-shift |
| string_decoder | 1.4.0 | MIT | https://github.com/nodejs/string_decoder |
| thread-stream | 4.2.1 | MIT | https://github.com/mcollina/thread-stream#readme |
| tiny-lru | 11.4.7 | BSD-3-Clause | https://github.com/avoidwork/tiny-lru |
| toad-cache | 3.7.4 | MIT | https://github.com/kibertoad/toad-cache |
| util-deprecate | 1.0.2 | MIT | https://github.com/TooTallNate/util-deprecate |
| wrappy | 1.0.2 | ISC | https://github.com/npm/wrappy |
| ws | 8.23.4 | MIT | https://github.com/websockets/ws |
| yaml | 2.9.1 | ISC | https://eemeli.org/yaml/ |
| zustand | 5.1.1 | MIT | https://github.com/pmndrs/zustand |

Each package's full license text is included in its distribution (`node_modules/<package>/LICENSE`).

## Development tooling

Build, test and run tooling (TypeScript, Vite, `@vitejs/plugin-react`, tsx, Vitest, Playwright, concurrently and their dependencies) is installed as dev dependencies and is not part of the shipped code; see `pnpm licenses list -r` for those licenses.
