# ee/ — team features

Code in this directory is for SaturnLoft team features (license-key gated).

**License:** code in `ee/` is licensed under the **Elastic License 2.0** (SPDX `Elastic-2.0`) — see
[`LICENSE.txt`](LICENSE.txt). Everything outside `ee/` is licensed under the root [LICENSE](../LICENSE) (AGPL-3.0-only).

- `license/` — license-key provider adapters (Polar, mock). The only request they send is the license key and this
  install's random instance id, to the configured payment provider. No telemetry, no usage data.
