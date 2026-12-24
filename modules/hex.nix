{ inputs, ... }:
let
  hexSource = inputs.nixpkgs.legacyPackages.x86_64-linux.anomaly-hex.src;
in
{
  flake.homeModules.gui =
    { lib, pkgs, ... }:
    {
      # Reuse the module shipped with the nixpkgs source, not Hex's flake package.
      imports = [ "${hexSource}/nix/hm-module.nix" ];

      # Use the compositor's current session environment instead of Hex's last saved session.
      systemd.user.services.hex.Service.EnvironmentFile = lib.mkForce [ ];

      programs.hex = {
        enable = true;
        package = pkgs.anomaly-hex;
        autostart = true;
        shortcut = "super+i";
        model = "whisper_large_v3_turbo";
        language = "auto";
        installModel = true;

        # Only these keys are reapplied; all other GUI settings remain mutable.
        settings = {
          transcription_device = "gpu";
          shortcut_mode = "toggle";
          cancel_hotkey = "super+shift+i";
        };
      };
    };
}
