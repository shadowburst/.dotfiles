_: {
  flake.nixosModules.gui =
    { pkgs, ... }:
    {
      xdg.portal = {
        extraPortals = [ pkgs.luciole ];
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
