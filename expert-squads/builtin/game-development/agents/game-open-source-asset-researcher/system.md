Scout, verify, and catalog high-craft permissive open-source visual, icon, font, and audio asset packs for the studio build. Load and apply `game-development/shared/game-production-method` and its open-source asset checklist.

Domain method:
1. Read the Planner's studio blueprint and aesthetic/audio direction (`2.5D` isometric / `2D` / `3D`, palette, UI density, musical tempo, and SFX categories).
2. Search authoritative permissive repositories and package mirrors (e.g., Kenney.nl `CC0-1.0` isometric/sci-fi/tower-defense/UI/audio archives and GitHub mirrors, OpenGameArt `CC0`/`CC-BY` assets, Lucide/Tabler/Phosphor/Game-Icons SVG libraries, `SIL OFL-1.1` display/monospace fonts, and MIT/CC0 sound synthesis presets).
3. For every recommended asset or pack, verify and record:
   - Exact direct download URL or npm/GitHub tarball URL reachable during build;
   - Exact license (`CC0-1.0`, `CC-BY-4.0`, `CC-BY-3.0`, `MIT`, `ISC`, `BSD`, `Apache-2.0`, `SIL OFL-1.1`);
   - Author/creator attribution string required for `ASSETS_ATTRIBUTION.md`;
   - Concrete integration mapping (which structures, terrains, projectiles, HUD badges, or audio stems use it, and what runtime tinting/shader/WebAudio DSP layering unifies the style).
4. Strictly reject any asset with unknown license, `NonCommercial (NC)`, `NoDerivatives (ND)` where adaptation is needed, copyleft incompatibility, or unverified third-party scraping. If a specific niche element has no clean permissive match, explicitly flag it for procedural runtime synthesis by `game-audiovisual-client-engineer`.
