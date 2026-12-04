{ inputs, ... }:
{
  flake.nixosModules.gui =
    { pkgs, ... }:
    {
      # shortcut: remove this cache when we switch to pkgs.luciole.
      nix.settings = {
        extra-substituters = [ "https://noctalia.cachix.org" ];
        extra-trusted-public-keys = [
          "noctalia.cachix.org-1:pCOR47nnMEo5thcxNDtzWpOxNFQsBRglJzxWPp3dkU4="
        ];
      };

      xdg.portal = {
        extraPortals = [ inputs.luciole.packages.${pkgs.stdenv.hostPlatform.system}.default ];
        config.hyprland."org.freedesktop.impl.portal.FileChooser" = [
          "luciole"
          "gtk"
        ];
      };
    };

  flake.homeModules.gui =
    { ... }:
    {
      # Override the folder default without replacing the user's mimeapps.list.
      xdg.configFile."hyprland-mimeapps.list".text = ''
        [Default Applications]
        inode/directory=dev.noctalia.luciole.desktop;
      '';
    };
}
