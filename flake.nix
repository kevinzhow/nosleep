{
  description = "Keep a laptop's built-in display available for streaming with the lid closed";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";

  outputs =
    { nixpkgs, ... }:
    let
      forAllSystems = nixpkgs.lib.genAttrs [
        "x86_64-linux"
        "aarch64-linux"
      ];
    in
    {
      packages = forAllSystems (
        system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
        in
        rec {
          default = extension;

          extension = pkgs.stdenvNoCC.mkDerivation {
            pname = "gnome-shell-extension-lid-streaming";
            version = "0.4.0";
            src = ./extension;
            installPhase = ''
              runHook preInstall
              ext="$out/share/gnome-shell/extensions/lidstream@kevinzhow.com"
              mkdir -p "$ext"
              cp extension.js lid-helper.js metadata.json "$ext/"
              runHook postInstall
            '';
            passthru.extensionUuid = "lidstream@kevinzhow.com";
          };
        }
      );
    };
}
