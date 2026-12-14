_: {
  flake.nixosModules.gui =
    { pkgs, ... }:
    {
      xdg.portal.extraPortals = [ pkgs.luciole ];
    };

  flake.homeModules.gui =
    { ... }:
    {
      # Override the folder default without replacing the user's mimeapps.list.
      xdg.configFile."umbriel-mimeapps.list".text = ''
        [Default Applications]
        inode/directory=dev.noctalia.luciole.desktop;
      '';
    };
}
