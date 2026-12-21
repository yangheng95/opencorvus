{
  lib,
  stdenv,
  callPackage,
  bun,
  cargo,
  rustc,
  rustPlatform,
  fetchurl,
  gitMinimal,
  sysctl,
  makeBinaryWrapper,
  ripgrep,
  installShellFiles,
  versionCheckHook,
  writableTmpDirAsHomeHook,
  node_modules ? callPackage ./node_modules.nix { }
}:
let
  platform = stdenv.hostPlatform;
  os = if platform.isLinux then "linux" else "darwin";
  arch = if platform.isAarch64 then "arm64" else "x64";
  lock = builtins.fromJSON (builtins.readFile ../packages/opencorvus/runtime/work-artifact-runtimes.lock.json);
  office = lib.findSingle (runtime: runtime.id == "officecli")
    (throw "Missing OfficeCLI runtime") (throw "Duplicate OfficeCLI runtime") lock.runtimes;
  asset = lib.findSingle (item: item.os == os && item.arch == arch && !(item ? abi))
    (throw "Missing OfficeCLI target") (throw "Duplicate OfficeCLI target") office.assets;
  officeBinary = fetchurl {
    url = "${office.source.repository}/releases/download/${office.source.tag}/${asset.name}";
    inherit (asset) sha256;
  };
  officeData = item: fetchurl {
    url = "${office.source.repository}/raw/${office.source.commit}/${item.source_file}";
    inherit (item) sha256;
  };
in
stdenv.mkDerivation (finalAttrs: {
  pname = "opencorvus";
  inherit (node_modules) version src;
  inherit node_modules;

  cargoRoot = "packages/opencorvus/native/project-index";
  cargoDeps = rustPlatform.importCargoLock {
    lockFile = ../packages/opencorvus/native/project-index/Cargo.lock;
  };

  nativeBuildInputs = [
    bun
    cargo
    rustc
    rustPlatform.cargoSetupHook
    gitMinimal
    ripgrep
    installShellFiles
    makeBinaryWrapper
    writableTmpDirAsHomeHook
  ];

  configurePhase = ''
    runHook preConfigure

    # The flake source contains the tracked authoring files without Git metadata.
    # Reconstruct the generator's input inventory inside the build sandbox only.
    git init --quiet
    git ls-files --others -z -- expert-squads packages/opencorvus/src/expert-squad/builtin \
      | git update-index --add -z --stdin

    cp -R ${finalAttrs.node_modules}/. .

    # Seed build-runtime-binaries.ts from the pinned sources before the offline build.
    cache=".scratch/package-runtime/cache/build-runtime/officecli-v${office.version}"
    mkdir -p "$cache"
    cp ${officeBinary} "$cache/${asset.name}"
    ${lib.concatMapStringsSep "\n" (item: ''
      cp ${officeData item} "$cache/OfficeCLI-${item.source_file}"
    '') office.source.data_assets}

    runHook postConfigure
  '';

  # installedRustTools resolves explicit absolute paths on hosts without rustup.
  env.CARGO = "${cargo}/bin/cargo";
  env.RUSTC = "${rustc}/bin/rustc";
  env.CARGO_NET_OFFLINE = "true";
  env.OPENCORVUS_VERSION = finalAttrs.version;
  env.OPENCORVUS_CHANNEL = "local";

  buildPhase = ''
    runHook preBuild

    bun ./packages/sdk/js/node_modules/typescript/bin/tsc -p packages/sdk/js/tsconfig.json
    cd ./packages/opencorvus
    bun --bun ./script/build.ts --single --skip-install
    bun --bun ./script/schema.ts schema.json

    runHook postBuild
  '';

  installPhase = ''
    runHook preInstall

    # Keep the launcher, its external modules, workers, tools and manifests
    # together. The CLI locates them relative to process.execPath.
    runtime="$out/libexec/opencorvus"
    mkdir -p "$out/bin" "$runtime"
    cp -a dist/opencorvus-${os}-${arch}/. "$runtime/"
    install -Dm644 schema.json "$out/share/opencorvus/schema.json"

    bun -e '
      import { accessSync, constants } from "node:fs"
      import { join } from "node:path"
      import { artifactEmbeddedExecutableRelativePaths } from "./script/build-artifact.ts"
      for (const file of artifactEmbeddedExecutableRelativePaths()) {
        accessSync(join(process.argv.at(-1), file), constants.X_OK)
      }
    ' "$runtime"

    makeBinaryWrapper "$runtime/opencorvus" "$out/bin/opencorvus" \
      --prefix PATH : "${lib.makeBinPath ([ ripgrep ] ++ lib.optional platform.isDarwin sysctl)}"

    runHook postInstall
  '';

  # Preserve the Bun executable payload and the integrity-checked OfficeCLI bytes.
  dontStrip = true;
  dontPatchELF = true;

  postInstall = lib.optionalString (stdenv.buildPlatform.canExecute stdenv.hostPlatform) ''
    # trick yargs into also generating zsh completions
    installShellCompletion --cmd opencorvus \
      --bash <($out/bin/opencorvus completion) \
      --zsh <(SHELL=/bin/zsh $out/bin/opencorvus completion)
  '';

  nativeInstallCheckInputs = [
    versionCheckHook
    writableTmpDirAsHomeHook
  ];
  doInstallCheck = true;
  versionCheckKeepEnvironment = [ "HOME" ];
  versionCheckProgramArg = "--version";

  passthru = {
    jsonschema = "${placeholder "out"}/share/opencorvus/schema.json";
  };

  meta = {
    description = "The open source coding agent";
    homepage = "https://opencorvus.com";
    license = lib.licenses.mit;
    mainProgram = "opencorvus";
    inherit (node_modules.meta) platforms;
  };
})
