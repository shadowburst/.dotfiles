_: {
  flake.nixosModules.gui =
    { ... }:
    {
      programs.gnome-disks.enable = true;
      programs.seahorse.enable = true;
      services.dbus.implementation = "broker";
    };

  flake.homeModules.gui =
    { pkgs, ... }:
    {
      home.packages = with pkgs; [
        devtoolbox
        discord
        ente-auth
        gimp3
        gnome-calculator
        impression
        papers
        pavucontrol
        pdfarranger
        proton-vpn
        simple-scan
        socat
        video-downloader
        wl-clipboard
      ];

      home.sessionPath = [ "$HOME/.local/bin" ];
      home.sessionVariables.NIXOS_OZONE_WL = "1";
      home.sessionVariables.TERMINAL = "kitty";

      home.pointerCursor.enable = true;
    };
}
