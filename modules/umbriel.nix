_: {
  flake.nixosModules.gui = {
    programs.umbriel.enable = true;
    services.displayManager.noctalia-greeter.settings.session.default = "Umbriel";
  };

  flake.homeModules.gui =
    {
      config,
      lib,
      osConfig,
      pkgs,
      ...
    }:
    let
      zephyrus = osConfig.networking.hostName == "zephyrus";
      dotfiles = "${config.home.homeDirectory}/.dotfiles/config/umbriel";
      colors = config.catppuccin.palette.colors;
    in
    {
      xdg.configFile."umbriel/config.toml".source =
        config.lib.file.mkOutOfStoreSymlink "${dotfiles}/config.toml";
      xdg.configFile."umbriel/theme.toml".text = ''
        [colors.border]
        focused = "${colors.${config.catppuccin.accent}.hex}"
      '';
      xdg.configFile."umbriel/outputs.toml" = lib.mkIf zephyrus {
        source = config.lib.file.mkOutOfStoreSymlink "${dotfiles}/zephyrus-outputs.toml";
      };

      systemd.user.services.umbriel-auto-maximize = {
        Unit = {
          Description = "Maximize lone Umbriel windows";
          After = [ "umbriel.service" ];
          PartOf = [ "umbriel-session.target" ];
        };
        Service = {
          ExecStart = ''${lib.getExe pkgs.bash} "${dotfiles}/auto-maximize.sh"'';
          Environment = "PATH=${lib.makeBinPath [ pkgs.umbriel pkgs.jq ]}";
          Restart = "on-failure";
          RestartSec = 1;
        };
        Install.WantedBy = [ "umbriel-session.target" ];
      };

      home.packages = [
        (pkgs.writeShellApplication {
          name = "umbriel-workspace-app";
          runtimeInputs = [
            pkgs.umbriel
            pkgs.jq
          ];
          text = builtins.readFile ../config/umbriel/workspace-app.sh;
        })
      ];
    };
}
