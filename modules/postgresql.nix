_: {
  flake.nixosModules.nas =
    { pkgs, ... }:
    {
      services.postgresql = {
        package = pkgs.postgresql_17;
        enableTCPIP = false;
      };
    };
}
