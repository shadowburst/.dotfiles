{ inputs, ... }:
let
  paletteModule =
    { config, lib, ... }:
    {
      options.catppuccin.palette = lib.mkOption {
        type = lib.types.attrs;
        readOnly = true;
        default =
          (builtins.fromJSON (builtins.readFile "${config.catppuccin.sources.palette}/palette.json"))
          .${config.catppuccin.flavor};
      };
    };
in
{
  flake.nixosModules.core =
    { ... }:
    {
      imports = [
        inputs.catppuccin.nixosModules.catppuccin
        paletteModule
      ];

      catppuccin = {
        enable = true;
        autoEnable = false;
        flavor = "mocha";
        accent = "lavender";

        cache.enable = true;
        tty.enable = true;
      };
    };

  flake.nixosModules.gui = {
    catppuccin = {
      grub.enable = true;
      plymouth.enable = true;
    };

    boot.plymouth.enable = true;
  };

  flake.homeModules.core =
    { ... }:
    {
      imports = [
        inputs.catppuccin.homeModules.catppuccin
        paletteModule
      ];

      catppuccin = {
        enable = true;
        autoEnable = false;
        flavor = "mocha";
        accent = "lavender";

        bat.enable = true;
        btop.enable = true;
        cava.enable = true;
        delta.enable = true;
        fzf.enable = true;
        gh-dash.enable = true;
        lazygit.enable = true;
        nushell.enable = true;
        opencode.enable = true;
        starship.enable = true;
        television.enable = true;
        yazi.enable = true;
        zsh-syntax-highlighting.enable = true;
      };
    };

  flake.homeModules.gui.catppuccin = {
    cursors.enable = true;
    cursors.accent = "dark";
    ghostty.enable = true;
    hyprland.enable = true;
    kitty.enable = true;
    mpv.enable = true;
  };
}
