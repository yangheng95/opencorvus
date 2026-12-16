# Permissive Open-Source Asset Curation & Game-Feel Reference Checklist

## 1. High-Reliability Permissive Open-Source Asset Sources

| Asset Category | Recommended Permissive Sources | Permitted Licenses | Mandatory Normalization & Attribution |
| --- | --- | --- | --- |
| **Isometric Tiles, Buildings & Sci-Fi Sprites** | Kenney.nl (`CC0-1.0` Isometric/Tower Defense/Space packs via GitHub mirrors or direct archives), OpenGameArt (`CC0` / `CC-BY-4.0` filtered) | `CC0-1.0`, `CC-BY-4.0`, `MIT` | Vendor PNG/SVG locally under `assets/sprites/`; unify anchor/pivot coordinates and isometric grid ratio (`2:1` diamond); log in `ASSETS_ATTRIBUTION.md`. |
| ** Crisp HUD & Chromatic Ability Icons** | Game-Icons.net (`CC-BY-3.0`), Lucide (`ISC`), Tabler Icons (`MIT`), Phosphor Icons (`MIT`) | `ISC`, `MIT`, `CC-BY-3.0/4.0` | Inline or bundle SVGs locally (`assets/icons/`); pair every color-coded element with distinct geometric silhouettes for colorblind readability. |
| **Typography (`zh-CN` / `en-US` Numerals & Headers)** | Local system Chinese/UI stack + optional vendored `SIL OFL-1.1` monospace/display WOFF2 fonts (e.g., JetBrains Mono, Orbitron, Rajdhani, Chakra Petch) | `SIL OFL-1.1`, `Apache-2.0` | Never hotlink Google Fonts CDN at runtime; either bundle `.woff2` locally with `OFL.txt` or pair clean local sans-serif/monospace fallbacks. |
| **SFX Samples, Foley & Ambient Stems** | Kenney Audio (`CC0-1.0` Sci-Fi / UI / Impact Audio), OpenGameArt (`CC0`), jsfxr / sfxr MIT parameter presets | `CC0-1.0`, `MIT`, `CC-BY-4.0` | Decode locally bundled `.ogg`/`.wav` buffers into WebAudio `AudioBuffer` and layer with real-time pitch variation (`±4%` detune), `BiquadFilterNode`, and procedural synthesis so repeated hits never sound robotic. |

## 2. WebAudio Gain-Staging & Anti-Clipping Contract

1. Route every audio source (whether decoded open-source `AudioBufferSourceNode` or procedural `OscillatorNode` / noise buffer) through per-channel gain buses (`musicBus`, `sfxBus`, `uiBus`) into a master `DynamicsCompressorNode` (`threshold: -6 dB`, `knee: 12 dB`, `ratio: 12`, `attack: 0.002 s`, `release: 0.15 s`) followed by a master `AnalyserNode`.
2. Enforce concurrent voice pooling (max `24` simultaneous SFX voices, with per-effect `35–60 ms` cooldown coalescing) so heavy 2,000-unit battles remain punchy and crystal-clear with `peak <= 0.995` and `clippingCount === 0`.

## 3. 2.5D Isometric Depth-Sorting & Tactile Control Checklist

1. **Deterministic Painter's Key**: Sort ground tiles first, then ground decals/belts/underpasses, then elevated structures & mobile units keyed by `(gridX + gridY) * 10000 + elevation * 100 + subLayer`, then additive optical laser beams & airborne projectiles, then world-space health/heat bars & floating combat callouts, and finally screen-space HUD.
2. **Pre-Action Clarity**: Show dashed live raycast / bounce / mixed-color trajectories and power/heat delta badges *before* the user confirms structure placement or rotation.
3. **Zero-Stall Heavy Scenes**: Use flat typed arrays (`Float32Array` / `Int32Array` Structure of Arrays) and fixed-cell spatial hash grids for 2,000+ unit collision, turret targeting, and dynamic ray-hitbox occlusion so headless `step(1)` stays `<= 4.0 ms` P99 and full `1440×900` visible rendering stays `<= 16.67 ms` P99.
