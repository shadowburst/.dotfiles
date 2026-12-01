_: {
  flake.nixosModules.nas = {
    services.jellyfin = {
      enable = true;
      dataDir = "/srv/jellyfin";
      openFirewall = false;
      hardwareAcceleration = {
        enable = true;
        type = "vaapi";
        device = "/dev/dri/renderD128";
      };
      transcoding = {
        enableHardwareEncoding = true;
        # H.264 is the safe baseline until the exact AMD GPU is known.
        hardwareDecodingCodecs.h264 = true;
      };
    };

    systemd.services.jellyfin.serviceConfig.ReadOnlyPaths = [ "/srv/media" ];
    users.users.jellyfin.extraGroups = [
      "media"
      "render"
      "video"
    ];
    networking.firewall.interfaces.tailscale0.allowedTCPPorts = [ 8096 ];
  };

  flake.nixosModules.zephyrus = {
    services.jellyfin = {
      enable = true;
      hardwareAcceleration = {
        enable = true;
        type = "vaapi";
        device = "/dev/dri/by-path/pci-0000:65:00.0-render";
      };
      transcoding = {
        enableHardwareEncoding = true;
        hardwareDecodingCodecs = {
          h264 = true;
          hevc = true;
          hevc10bit = true;
          av1 = true;
        };
      };
    };

    users.users.jellyfin.extraGroups = [ "render" ];
    systemd.services.jellyfin.serviceConfig.BindReadOnlyPaths = [
      "/home/pbaudry/Videos/Movies:/run/jellyfin-media/Movies"
      "/home/pbaudry/Videos/Shows:/run/jellyfin-media/Shows"
    ];
    networking.firewall = {
      interfaces.tailscale0.allowedTCPPorts = [ 8096 ];
      extraCommands = ''
        iptables -w -A nixos-fw -i wlp3s0 -s 192.168.1.0/24 -p tcp --dport 8096 -j nixos-fw-accept
      '';
    };
  };
}
