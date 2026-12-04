{
  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixos-unstable";

    home-manager.url = "github:nix-community/home-manager";
    home-manager.inputs.nixpkgs.follows = "nixpkgs";

    nixos-hardware.url = "github:NixOS/nixos-hardware/master";

    stylix.url = "github:nix-community/stylix";
    stylix.inputs.nixpkgs.follows = "nixpkgs";

    catppuccin.url = "github:catppuccin/nix";

    nix-index-database.url = "github:nix-community/nix-index-database";
    nix-index-database.inputs.nixpkgs.follows = "nixpkgs";

    flake-parts.url = "github:hercules-ci/flake-parts";
    import-tree.url = "github:vic/import-tree";

    monique.url = "github:ToRvaLDz/monique";
    monique.inputs.nixpkgs.follows = "nixpkgs";

    lerd.url = "github:lerd-env/lerd-nixos";
    lerd.inputs.nixpkgs.follows = "nixpkgs";

    # shortcut: use the upstream build until our nixpkgs pin ships luciole.
    luciole.url = "github:noctalia-dev/luciole/v1.0.0";
  };

  outputs =
    inputs:
    inputs.flake-parts.lib.mkFlake { inherit inputs; } (
      inputs.import-tree [
        ./hosts
        ./modules
        ./pkgs/default.nix
      ]
    );
}
