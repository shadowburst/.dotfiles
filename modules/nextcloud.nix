_: {
  flake.nixosModules.nas =
    { pkgs, ... }:
    let
      tailnetHost = "nas.tailb8a368.ts.net";
    in
    {
      services.nextcloud = {
        enable = true;
        package = pkgs.nextcloud35;
        hostName = "nas";
        home = "/srv/nextcloud";
        database.createLocally = true;
        configureRedis = true;
        maxUploadSize = "16G";
        config = {
          dbtype = "pgsql";
        };
        settings = {
          trusted_domains = [ tailnetHost ];
          trusted_proxies = [ "127.0.0.1" ];
          "overwrite.cli.url" = "https://${tailnetHost}";
          default_phone_region = "FR";
          maintenance_window_start = 3;
        };
      };

      services.nginx.virtualHosts.nas = {
        serverAliases = [ tailnetHost ];
        extraConfig = "absolute_redirect off;";
      };

      networking.firewall.interfaces.tailscale0.allowedTCPPorts = [ 80 ];
    };
}
