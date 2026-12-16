# Provenance

`vision-toolkit` is an OpenCorvus native built-in Skill inspired by the open-source `dsh-vision-toolkit` / `agent-vision-toolkit` progressive visual engineering workflow (Massachusetts Institute of Technology (MIT) licensed; see `LICENSE`).

Sources reviewed on 2026-12-16:

- Open-source visual engineering skill concepts (`agent-vision-toolkit` / `dsh-vision-toolkit`).

This OpenCorvus built-in edition is authored from scratch for OpenCorvus's single-source visual stack, pairing `vision_inspect` (`builtin:vision-toolkit` on `ExtensionHost`: palette/contrast extraction, `0..1000` + pixel ruler grid overlay, and SSIM/pixelmatch region diffing) directly with OpenCorvus's native `read` (`imageRegion`) and Browser Use screenshot pipeline.
