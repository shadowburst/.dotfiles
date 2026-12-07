{ inputs, ... }:
{
  flake.nixosModules.lenovo-p14s =
    {
      pkgs,
      ...
    }:
    {
      imports = [
        inputs.nixos-hardware.nixosModules.lenovo-thinkpad-p14s-amd-gen6
      ];

      boot = {
        kernelPackages = pkgs.linuxPackages_latest;

        loader = {
          grub = {
            enable = true;
            devices = [ "nodev" ];
            efiSupport = true;
            useOSProber = true;
            configurationLimit = 5;
          };
          efi.canTouchEfiVariables = true;
          timeout = 1;
        };
      };

      console.keyMap = "fr";

      hardware.bluetooth.enable = true;
      hardware.graphics = {
        enable = true;
        enable32Bit = true;
      };

      networking.hostName = "lenovo-p14s";

      # Public mkcert root CA that `lerd install` made on this machine (never the key).
      # Each machine has its own CA, so this file is per host.
      security.pki.certificateFiles = [ ./lerd-rootCA.pem ];
    };
}
