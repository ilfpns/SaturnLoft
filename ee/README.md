# ee/ — team features

Code in this directory is for SaturnLoft team features (license-key gated).

**License: TBD.** The license for `ee/` has not been decided yet (pending legal review).
Code outside `ee/` is licensed under the root [LICENSE](../LICENSE) (AGPL-3.0-only).

- `license/` — license-key provider adapters (Polar, mock). The only request they send is the license key and this
  install's random instance id, to the configured payment provider. No telemetry, no usage data.
