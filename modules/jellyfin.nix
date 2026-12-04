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
        hardwareDecodingCodecs.h264 = true;
      };
    };

    systemd.services.jellyfin.serviceConfig.BindReadOnlyPaths = [
      "/home/pbaudry/Videos/Movies:/run/jellyfin-media/Movies"
      "/home/pbaudry/Videos/Shows:/run/jellyfin-media/Shows"
    ];
    users.users.jellyfin.extraGroups = [
      "media"
      "render"
      "video"
    ];
    networking.firewall.interfaces.tailscale0.allowedTCPPorts = [ 8096 ];
  };
}
